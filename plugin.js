// Channels DVR: maps Gracenote station IDs from a local Channels DVR install to playlist
// channels, through the DVR's guide stations API.

const STATIONS_PATH = '/dvr/guide/stations';
const PAGE_SIZE = 1000;

export function runAction(action, payload, ctx) {
    switch (action) {
        case 'health_check':
            return healthCheck(ctx);
        case 'sync_station_ids':
            return syncFromAction(payload, ctx);
        default:
            return ctx.failure(`Unsupported action [${action}].`);
    }
}

export function runHook(hook, payload, ctx) {
    if (hook !== 'playlist.synced') {
        return ctx.success(`Hook [${hook}] not handled by Channels DVR.`);
    }

    const playlistId = Number.parseInt(payload.playlist_id ?? 0, 10) || 0;
    if (playlistId === 0) {
        return ctx.failure('Missing playlist_id in hook payload.');
    }

    const configured = ctx.settings.default_playlist_id;
    const watched = (Array.isArray(configured) ? configured : [configured])
        .filter((id) => id !== null && id !== undefined && id !== '')
        .map((id) => Number.parseInt(id, 10));

    if (watched.length === 0) {
        return ctx.success('No default playlist(s) configured - skipping automatic station ID sync.');
    }
    if (!watched.includes(playlistId)) {
        return ctx.success(`Playlist #${playlistId} is not in the configured defaults - skipping.`);
    }

    return processPlaylist(playlistId, ctx);
}

function healthCheck(ctx) {
    const baseUrl = buildBaseUrl(ctx.settings);
    if (baseUrl === '') {
        return ctx.failure('DVR host is not configured. Set the DVR Host setting.');
    }

    const url = baseUrl + STATIONS_PATH;
    ctx.info(`Checking Channels DVR at ${url}...`);

    try {
        const response = ctx.http.get(url, { timeout: 10 });
        if (!response.ok) {
            return ctx.failure(`DVR returned HTTP ${response.status} from ${url}.`);
        }
        const stations = parseStations(response.json());
        return ctx.success('Channels DVR is reachable.', { url, station_count: stations.length });
    } catch (error) {
        return ctx.failure(`Could not reach Channels DVR: ${error.message}`);
    }
}

function syncFromAction(payload, ctx) {
    const playlistId = Number.parseInt(payload.playlist_id ?? 0, 10) || 0;
    if (playlistId === 0) {
        return ctx.failure('Missing playlist_id in action payload.');
    }
    return processPlaylist(playlistId, ctx);
}

function processPlaylist(playlistId, ctx) {
    const settings = ctx.settings;
    const baseUrl = buildBaseUrl(settings);
    const overwriteExisting = Boolean(settings.overwrite_existing ?? false);
    const skipVod = Boolean(settings.skip_vod ?? true);
    const dryRun = ctx.dryRun;

    if (baseUrl === '') {
        return ctx.failure('DVR host is not configured. Set the DVR Host setting.');
    }

    const url = baseUrl + STATIONS_PATH;
    ctx.info(`Fetching stations from ${url}...`);

    let response;
    try {
        response = ctx.http.get(url, { timeout: 30 });
    } catch (error) {
        return ctx.failure(`Failed to connect to Channels DVR: ${error.message}`);
    }
    if (!response.ok) {
        return ctx.failure(`Channels DVR returned HTTP ${response.status} from ${url}.`);
    }

    let raw;
    try {
        raw = response.json();
    } catch {
        raw = null;
    }
    const stations = parseStations(raw);
    if (stations.length === 0) {
        return ctx.success('No stations returned from Channels DVR - nothing to map.');
    }
    ctx.info(`Loaded ${stations.length} station(s) from Channels DVR.`);

    const lookup = buildLookup(stations);

    const filter = { playlist_id: playlistId, enabled: true, limit: PAGE_SIZE };
    if (skipVod) {
        filter.is_vod = false;
    }
    if (!overwriteExisting) {
        filter.missing = 'station_id';
    }

    // Read every matching channel first, as the PHP plugin did, so the total is known
    const channels = [];
    for (let afterId = 0; ; ) {
        const page = ctx.channels.list({ ...filter, after_id: afterId });
        channels.push(...page);
        if (page.length < PAGE_SIZE) {
            break;
        }
        afterId = page[page.length - 1].id;
    }

    const total = channels.length;
    if (total === 0) {
        return ctx.success('No channels require station ID mapping.', { matched: 0, unmatched: 0, total: 0 });
    }

    ctx.info(`Processing ${total} channel(s) for playlist #${playlistId}${dryRun ? ' [dry run]' : ''}.`);

    let matched = 0;
    let unmatched = 0;
    let pending = [];
    const flush = () => {
        if (pending.length > 0 && !dryRun) {
            ctx.channels.updateMany(pending);
        }
        pending = [];
    };

    channels.forEach((channel, index) => {
        const displayName = String(channel.title_custom ?? channel.title ?? channel.name_custom ?? channel.name ?? '').trim();
        const stationId = displayName === '' ? null : resolveStationId(displayName, lookup);

        if (stationId !== null) {
            matched++;
            ctx.info(`Matched: "${displayName}" -> station_id=${stationId}`);
            pending.push({ id: channel.id, station_id: stationId });
        } else {
            unmatched++;
        }

        if ((index + 1) % 50 === 0) {
            flush();
            ctx.heartbeat(Math.floor(((index + 1) / total) * 100));
        }
    });
    flush();

    return ctx.success(`${matched} of ${total} channel(s) matched${dryRun ? ' (dry run - no changes written)' : ''}.`, {
        matched,
        unmatched,
        total,
        dry_run: dryRun,
    });
}

/**
 * The base URL from the settings (no trailing slash, port appended). Any port already in the
 * host is dropped so the Port setting always wins.
 */
function buildBaseUrl(settings) {
    let host = String(settings.dvr_host ?? '').trim();
    if (host === '') {
        return '';
    }
    if (!host.startsWith('http://') && !host.startsWith('https://')) {
        host = `http://${host}`;
    }

    const [scheme, rest] = host.split('://', 2);
    const authority = rest.split(/[/?#]/, 1)[0].replace(/^[^@]*@/, '');
    const hostname = authority.startsWith('[') ? authority.slice(0, authority.indexOf(']') + 1) : authority.split(':', 1)[0];
    if (hostname === '' || hostname === '[]') {
        return '';
    }

    const port = Number.parseInt(settings.dvr_port ?? 8089, 10) || 0;
    return `${scheme.toLowerCase()}://${hostname}:${port}`;
}

/**
 * The guide stations response, a map of providers to stations keyed by station ID, as a flat
 * list of `{ station_id, name, callsign }`.
 */
function parseStations(raw) {
    if (raw === null || typeof raw !== 'object') {
        return [];
    }

    const stations = [];
    for (const providerStations of Object.values(raw)) {
        if (providerStations === null || typeof providerStations !== 'object') {
            continue;
        }
        for (const [stationKey, station] of Object.entries(providerStations)) {
            if (station === null || typeof station !== 'object') {
                continue;
            }
            const id = String(station.stationId ?? station.StationID ?? station.station_id ?? stationKey ?? '');
            const name = String(station.name ?? station.Name ?? '');
            const callsign = String(station.callSign ?? station.CallSign ?? station.callsign ?? '');
            if (id === '') {
                continue;
            }
            stations.push({ station_id: id, name, callsign });
        }
    }
    return stations;
}

/** Normalized label to station ID; call signs first, so they win over names. */
function buildLookup(stations) {
    const lookup = new Map();
    for (const station of stations) {
        for (const label of [station.callsign, station.name]) {
            const key = normalize(label);
            if (key !== '' && !lookup.has(key)) {
                lookup.set(key, station.station_id);
            }
        }
    }
    return lookup;
}

/** An exact normalized match, else one after stripping a quality suffix ("ESPN HD"). */
function resolveStationId(displayName, lookup) {
    const key = normalize(displayName);
    if (lookup.has(key)) {
        return lookup.get(key);
    }

    const stripped = displayName.replace(/\s+(HD|SD|FHD|UHD|4K|\d+p)$/i, '');
    if (stripped !== displayName) {
        const strippedKey = normalize(stripped);
        if (lookup.has(strippedKey)) {
            return lookup.get(strippedKey);
        }
    }
    return null;
}

/** Lowercase letters and digits only. */
function normalize(value) {
    return String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
}

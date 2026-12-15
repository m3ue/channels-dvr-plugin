# Channels DVR Plugin

An official plugin for [m3u-editor](https://github.com/m3ue/m3u-editor) that maps Gracenote station IDs from a local [Channels DVR](https://getchannels.com/) install to your playlist channels via the DVR's `/dvr/guide/stations` API.

## Features

- Fetches all guide stations from your Channels DVR server in a single request
- Matches channels by call sign first, then by station name, for reliable resolution
- Strips common quality suffixes (`HD`, `SD`, `FHD`, `UHD`, `4K`) before retrying unmatched channels
- Normalised, punctuation-insensitive matching (case-insensitive, strips non-alphanumeric)
- Supports multi-provider DVR setups (stations from all providers are indexed)
- Dry-run support on all actions

## Requirements

- m3u-editor with plugin support enabled
- A running Channels DVR server accessible from the m3u-editor host
- `network_egress` permission

## Installation

Requires M3U Editor 1.0 or newer: this plugin is JavaScript (plugin API 2). Open **Plugins**, find Channels DVR in the list and choose **Install**. M3U Editor downloads the newest release built for its plugin API, checks its SHA-256 and trusts it as an official plugin; then enable it.

Updates show on the plugin's page when a newer release is out. For M3U Editor 0.14 and older, use the `v1.x` releases (PHP).

## Settings

| Setting | Default | Description |
|---|---|---|
| `dvr_host` | - | IP or hostname of your Channels DVR server (without port), e.g. `192.168.1.100` or `my-dvr.local`. |
| `dvr_port` | `8089` | Channels DVR web UI port. |
| `default_playlist_id` | - | Playlists to sync station IDs automatically after each playlist sync. |
| `overwrite_existing` | `false` | Overwrite channels that already have a station ID. |
| `skip_vod` | `true` | Skip VOD channels. |

## Actions

| Action | Description |
|---|---|
| `health_check` | Connects to Channels DVR and reports the number of stations found. Dry-run safe. |
| `sync_station_ids` | Syncs station IDs for a selected playlist. |

## Hook

Subscribes to `playlist.synced`. When a playlist sync completes, the plugin automatically syncs station IDs for any playlists configured in `default_playlist_id`.

## How Matching Works

The plugin fetches all stations from `/dvr/guide/stations`, builds a normalised lookup (call sign to station ID, then name to station ID), and walks each enabled channel in the playlist. Matching is attempted in order:

1. Exact normalised match on the channel display name
2. Strip trailing quality suffix (`HD`, `FHD`, `UHD`, `4K`, `1080p`, etc.) and retry

## License

MIT

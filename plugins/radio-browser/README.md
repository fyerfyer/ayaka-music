# @ayaka-music-pipe/plugin-radio-browser

A compact, dependency-free example plugin for the [`@ayaka-music-pipe/plugin-sdk`](../../packages/plugin-sdk). It searches the public [Radio Browser](https://api.radio-browser.info) directory and plays station stream URLs directly.

It demonstrates:

- `definePlugin()` with a manifest, `supportedSearchType`, `alternativeSource`, `configSchema` and `health()`;
- request timeouts and `AbortSignal` propagation;
- pure mapping from upstream JSON to `MusicItem` with fixture tests;
- separate named and default exports.

## Capabilities

| Capability | Behaviour |
| --- | --- |
| `search` | `type: 'music'` only. Empty queries return an empty page without a request. |
| `getMediaSource` | Uses `extra.urlResolved`; falls back to `/json/stations/byuuid/:id`. |
| `getSourceUrl` | Station homepage (refetched when missing). |
| `health` | Calls `/json/stats` and reports station count + latency. |

No lyrics, playlists, containers or subscriptions.

> This package is an SDK example. Add `@ayaka-music-pipe/plugin-radio-browser` to `plugins.packages` (and install it) to enable it; no server source edit is needed.

## Configuration

```yaml
sources:
  radio-browser:
    base_url: https://de1.api.radio-browser.info
    timeout_ms: 10000
```

`base_url` must be `http`/`https`. `timeout_ms` is clamped to 1000–60000 when validated (values outside the range are rejected).

## Mapping notes

- `id` = `stationuuid`
- `title` = station `name`
- `artist` = country, then the first three tags, then `Radio Browser`
- `cover` = `favicon` when it is an http(s) URL
- `extra.urlResolved` = `url_resolved` (preferred) or `url`
- `extra.homepage`, `extra.tags`, `extra.country`, `extra.codec`, `extra.bitrate`
- `playable` is false when the station has no stream URL

Radio Browser sometimes returns `.m3u`/`.pls` URLs in `url`; `url_resolved` usually points at the actual stream. mpv handles HLS `.m3u8` streams directly.

## Tests

```bash
pnpm --filter @ayaka-music-pipe/plugin-radio-browser test
```

All tests use fixtures; no network access is required.

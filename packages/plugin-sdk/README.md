# @ayaka-music-pipe/plugin-sdk

Protocol types, [zod](https://zod.dev) schemas, definition-time validation and a small testing toolkit for **Ayaka Music Pipe** source plugins.

- **License:** MIT (the host application is AGPL-3.0-only)
- **Runtime:** Node.js 22.12+
- **Module format:** ESM
- **Package version:** 0.1.0 · **Protocol version:** 1

The SDK has no runtime dependency other than `zod`. The `./testing` subpath additionally uses `node:test` and `node:assert`; it is never imported by the root entry point.

```bash
pnpm add @ayaka-music-pipe/plugin-sdk
```

## Minimal plugin

```ts
import {
  definePlugin,
  type MediaSource,
  type MusicItem,
  type SearchPageResult,
} from '@ayaka-music-pipe/plugin-sdk';

export const plugin = definePlugin({
  manifest: {
    platform: 'example-radio',
    version: '0.1.0',
    displayName: 'Example Radio',
    description: 'Demo search + direct stream plugin',
    supportedSearchType: ['music'],
    configSchema: [
      {
        key: 'base_url',
        label: 'API base URL',
        type: 'string',
        default: 'https://api.example.com',
      },
    ],
  },

  configure(config) {
    const base = config.base_url;
    if (base !== undefined && typeof base !== 'string') {
      throw new Error('sources.example-radio.base_url must be a string');
    }
  },

  async search(query, page): Promise<SearchPageResult> {
    const url = new URL('https://api.example.com/search');
    url.searchParams.set('q', query);
    url.searchParams.set('page', String(page));
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Example API HTTP ${response.status}`);
    const rows = (await response.json()) as Array<{ id: string; name: string; stream: string }>;
    const data: MusicItem[] = rows.map((row) => ({
      platform: 'example-radio',
      id: row.id,
      title: row.name,
      artist: 'Example Radio',
      type: 'music',
      extra: { streamUrl: row.stream },
    }));
    return { isEnd: rows.length === 0, data };
  },

  async getMediaSource(item): Promise<MediaSource | null> {
    const url = item.extra?.streamUrl;
    return typeof url === 'string' ? { url } : null;
  },
});

export default plugin;
```

`definePlugin()` fills `manifest.apiVersion` with the current protocol version and runs the same validation as the host, so mistakes fail in your test suite instead of at runtime.

## Package entry points

| Import | Contents |
| --- | --- |
| `@ayaka-music-pipe/plugin-sdk` | Types, capability constants, zod schemas, validation helpers, `definePlugin()` |
| `@ayaka-music-pipe/plugin-sdk/testing` | Mock items, contract assertions, `node:test` helper |

## Manifest

| Field | Required | Description |
| --- | --- | --- |
| `apiVersion` | no | Protocol version, currently `"1"`. Filled automatically by `definePlugin()` / `validatePlugin()`. |
| `platform` | yes | Unique plugin id. Also becomes `MusicItem.platform`. Use lowercase kebab-case. |
| `version` | yes | Your plugin version (semver recommended). |
| `displayName` | no | Human-readable name shown in the UI. |
| `author` | no | Author or organisation. |
| `description` | no | One-line description. |
| `supportedSearchType` | no | Search types your `search()` understands: `music`, `album`, `artist`, `podcast`. |
| `alternativeSource` | no | `{ role: 'music' \| 'podcast' \| 'video' \| 'generic', priority: number }`. Used when finding a playable replacement for an unavailable item. |
| `lyricsSource` | no | `{ priority: number }`. Marks the plugin as a cross-source lyrics provider; requires `getLyric()`. |
| `subscriptionTarget` | no | `{ kind: 'podcast_channel' \| 'artist' \| 'up' \| 'rss', label?: string }`. Requires `getLatestItems()`. |
| `configSchema` | no | Declarative fields for host UIs. Validation is still done by your `configure()`. |

## Capabilities

All capabilities are optional. The host only calls methods you implement.

| Capability | Signature | Purpose |
| --- | --- | --- |
| `search` | `(query, page, type, context?) => Promise<SearchPageResult>` | Search music items and/or containers. |
| `getMediaSource` | `(item, quality?) => Promise<MediaSource \| null>` | Resolve a playable stream. |
| `getLyric` | `(item) => Promise<LyricResult \| null>` | Return original / translated / romanised lyrics. |
| `getTrackDetail` | `(item) => Promise<MusicItem \| null>` | Fill in cover/album/duration for a known id. |
| `getArtistWorks` | `(artist, page, type?) => Promise<PageResult<MusicItem>>` | Page through a container's works. |
| `getAllWorks` | `(artist, context?) => Promise<MusicItem[]>` | Fetch every work for "play all". |
| `searchArtistWorks` | `(artist, query, page, context?) => Promise<PageResult<MusicItem>>` | Search inside a container. |
| `getLatestItems` | `(target, limit, context?) => Promise<PageResult<MusicItem>>` | Poll a subscription target. |
| `listSubscriptionTargets` | `() => Promise<SubscriptionTargetDetail[]>` | List the account's existing subscriptions. |
| `resolveSubscriptionTarget` | `(urlOrId) => Promise<SubscriptionTargetDetail \| null>` | Parse a channel URL or id. |
| `importPlaylist` | `(url) => Promise<MusicItem[]>` | Import an external playlist. |
| `resolveUrl` | `(url) => Promise<MusicItem[] \| null>` | Resolve a single track URL. |
| `getSourceUrl` | `(item) => string \| Promise<string>` | Return the source page URL so the downloader can use yt-dlp. |
| `health` | `(context?) => Promise<PluginHealth>` | Lightweight connectivity/config check. |

The authoritative list is exported as `PLUGIN_CAPABILITIES`.

### Search context

`PluginSearchContext` gives you a request-scoped `AbortSignal` plus optional hints (`sort`, `publishedAfter`, `publishedBefore`, `episodesOnly`). Always pass `context.signal` to `fetch` (combine with your own timeout using `AbortSignal.any`). Hints may be ignored; the host enforces a deadline anyway.

### Item identity

`(platform, id)` is the global primary key. Keep both stable. `extra` is a plugin-private JSON object — the host never interprets its fields.

### Playability

Set `playable: false` when an item is known to be unavailable (VIP-only, removed, region-locked). Missing means "assume playable". The host may look for an `alternativeSource` replacement.

## Lifecycle

1. **Load** — the host imports your file and calls `validatePlugin()` on the exported object. ESM default exports and CJS `module.exports` are both accepted.
2. **Configure** — `configure(config)` receives YAML `sources.<platform>` (an empty object when absent). Throw on invalid config; the host records the error and skips your plugin without crashing.
3. **Register** — the plugin appears in the capabilities list. A user plugin with the same `platform` overrides a bundled plugin.
4. **Call** — every host call is wrapped with a timeout and an `AbortSignal`. Results and errors are isolated per plugin.
5. **Health** — optional `health()` for host diagnostics; it is listed in `PLUGIN_CAPABILITIES` and must not throw for an unreachable service.

Plugins run **in-process** with full Node.js permissions. Only install plugins you trust.

## Error handling

- Throw `Error` with a user-readable message for upstream failures. The host maps plugin errors to an HTTP 502 `UPSTREAM_ERROR`.
- Do not throw for "no result": return `{ isEnd: true, data: [] }`.
- Return `null` from `getMediaSource`/`getLyric` when there is nothing to return; the host reports it as unavailable.
- Honour `context.signal`: abort your requests and stop work promptly.
- Never log secrets (cookies, API keys).

## Configuration

The host passes the plugin's YAML section as a plain object. Keep configuration module-private and validate it eagerly:

```ts
let baseUrl = 'https://api.example.com';

function configure(config: PluginConfig): void {
  const value = config.base_url;
  if (value === undefined) return;
  if (typeof value !== 'string') {
    throw new Error('sources.example-radio.base_url must be a string');
  }
  baseUrl = value.replace(/\/+$/, '');
}
```

`configSchema` is only a UI hint. Unknown keys are allowed so plugins can evolve without breaking older hosts; validate what you consume.

## Validation helpers

```ts
import {
  musicItemSchema,
  validateMusicItem,
  validateArtistItem,
  validatePluginManifest,
  formatSchemaError,
} from '@ayaka-music-pipe/plugin-sdk';

const item = validateMusicItem(raw); // throws "Invalid MusicItem: id: ..."
const parsed = musicItemSchema.safeParse(raw);
if (!parsed.success) console.error(formatSchemaError(parsed.error));
```

## Testing

The testing entry point provides:

- `createMockMusicItem(overrides?)`
- `createMockArtist(overrides?)`
- `createMockPage(data, isEnd?)`
- `assertPluginContract(plugin)` — validation + metadata consistency
- `pluginContractIssues(plugin)` — returns an array instead of throwing
- `assertSearchPageResult(page)` — validates `isEnd`/`data` and item shapes
- `runPluginContractTests(plugin, options?)` — registers `node:test` cases

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockMusicItem, runPluginContractTests } from '@ayaka-music-pipe/plugin-sdk/testing';
import { plugin } from './index.js';

runPluginContractTests(plugin, {
  // Network-free by default. Enable only in a network test job:
  smokeSearch: process.env.LIVE_TESTS ? { query: 'jazz' } : undefined,
});

test('mapping keeps the stream URL', async () => {
  const source = await plugin.getMediaSource(createMockMusicItem({
    platform: 'example-radio',
    extra: { streamUrl: 'https://example.com/live.mp3' },
  }));
  assert.equal(source?.url, 'https://example.com/live.mp3');
});
```

Run tests with `tsx --test "src/**/*.test.ts"` (Node's built-in runner; no extra test framework).

## Publishing

1. Build: `pnpm build` (emits `dist/` with declarations).
2. Check `files` only includes `dist`, `README.md` and `LICENSE`.
3. Publish a scoped package with `publishConfig.access: "public"`.
4. Prefer provenance: `npm publish --provenance --access public` from CI.
5. Keep the protocol `apiVersion` in sync with the SDK you depend on.

The SDK is published as `@ayaka-music-pipe/plugin-sdk`.

## License

MIT. The host application and bundled plugins are released under AGPL-3.0-only; linking against the SDK does not change your plugin's license.

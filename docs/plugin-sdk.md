# Plugin SDK

The public SDK lives in [`packages/plugin-sdk`](../packages/plugin-sdk) under the MIT license; the host application is AGPL-3.0-only. It is published as `@ayaka-music-pipe/plugin-sdk`.

```bash
pnpm add @ayaka-music-pipe/plugin-sdk
```

- Node.js 22.12+, ESM
- Protocol version `1` (`manifest.apiVersion`)
- Runtime dependency: `zod`
- Testing subpath: `@ayaka-music-pipe/plugin-sdk/testing`

## Entry points

| Import | Contents |
| --- | --- |
| `@ayaka-music-pipe/plugin-sdk` | types, `PLUGIN_CAPABILITIES`, zod schemas, `validatePlugin`, `definePlugin`, schema helpers |
| `@ayaka-music-pipe/plugin-sdk/testing` | mock items/artists/pages, contract checks, `node:test` runner |

The testing entry point is not re-exported from the root, so browser bundles never include `node:test`/`node:assert`.

## Plugin object

```ts
import { definePlugin } from '@ayaka-music-pipe/plugin-sdk';

export const plugin = definePlugin({
  manifest: {
    platform: 'example-radio',
    version: '0.1.0',
    displayName: 'Example Radio',
    supportedSearchType: ['music'],
  },
  configure(config) {
    // validate YAML sources.example-radio
  },
  async search(query, page, type, context) {
    // use context.signal
    return { isEnd: true, data: [] };
  },
  async getMediaSource(item) {
    return { url: 'https://example.com/live.mp3' };
  },
});

export default plugin;
```

`definePlugin()` validates immediately, fills `manifest.apiVersion`, and returns the same object type, so methods stay contextually typed. The host accepts both a named/default ESM object and a CJS `module.exports = plugin` object.

## Manifest

| Field | Required | Notes |
| --- | --- | --- |
| `apiVersion` | no | Filled with `"1"` by `definePlugin()`/`validatePlugin()`. The host accepts the current major only. |
| `platform` | yes | Unique id and `MusicItem.platform`. Lowercase kebab-case recommended. |
| `version` | yes | Plugin implementation version. |
| `displayName` | no | UI label. |
| `author` | no | Attribution. |
| `description` | no | One line. |
| `supportedSearchType` | no | `music`, `album`, `artist`, `podcast`; the host only fans out matching types. |
| `alternativeSource` | no | `{ role: 'music'\|'podcast'\|'video'\|'generic', priority }`; used for playable replacement ranking. |
| `lyricsSource` | no | `{ priority }`; requires `getLyric()`. |
| `subscriptionTarget` | no | `{ kind: 'podcast_channel'\|'artist'\|'up'\|'rss', label? }`; requires `getLatestItems()`. |
| `configSchema` | no | UI hints only; validate in `configure()`. |

## Capabilities

| Capability | Contract |
| --- | --- |
| `search(query, page, type, context?)` | Return a page. `page` is 1-based in practice; plugins should clamp. |
| `getMediaSource(item, quality?)` | Return a stream URL and optional headers; `null` means unavailable. |
| `getLyric(item)` | Return `{ lrc, tlyric, romalrc }`; omit missing tracks. |
| `getTrackDetail(item)` | Fill cover/album/duration for an exact id. |
| `getArtistWorks(artist, page, type?)` | Page through a container. |
| `getAllWorks(artist, context?)` | Fetch every work ("play all"). Implement caching/throttling yourself. |
| `searchArtistWorks(artist, query, page, context?)` | Search inside a container. |
| `getLatestItems(target, limit, context?)` | Newest-first subscription polling. |
| `listSubscriptionTargets()` | Account's existing subscriptions. |
| `resolveSubscriptionTarget(urlOrId)` | Parse a channel link/id, `null` if unknown. |
| `importPlaylist(url)` | Import all tracks from a playlist URL. |
| `resolveUrl(url)` | Resolve one track URL. |
| `getSourceUrl(item)` | Source page URL for yt-dlp downloads; without it the host downloads `getMediaSource()` directly. |
| `health(context?)` | `{ ok, message?, latencyMs?, details? }`; for host diagnostics. Must not throw for an unreachable service — return `ok:false`. |

`PLUGIN_CAPABILITIES` is the authoritative list. A plugin must implement at least one capability.

## Data model

```ts
interface MusicItem {
  platform: string;
  id: string;            // stable within platform
  title: string;
  artist: string;        // "" allowed when unknown
  album?: string;
  cover?: string;
  duration?: number;     // seconds
  publishedAt?: number;  // Unix seconds
  type?: 'music' | 'podcast';
  qualities?: ('low' | 'standard' | 'high' | 'super')[];
  playable?: boolean;    // false = known unavailable
  artistId?: string;
  extra?: Record<string, unknown>; // plugin-private
}
```

`ArtistItem` is the container type (artist/channel/uploader/feed) and includes `aliases`, `categories`, `ownerName`, `kind`, `lastPublishedAt`, `fans`, `worksCount`. `PageResult<T>` is `{ isEnd, data, total?, pageSize? }`.

`(platform, id)` is the global key. Do not derive ids from mutable fields such as titles. Use `extra` for stream URLs, platform ids and other private state.

## Configuration and lifecycle

1. Load the module and call `validatePlugin()` for user plugins. Bundled plugins are trusted and injected by the server entry point.
2. Call `plugin.configure(config)` with YAML `sources.<platform>` (empty object when missing). Throw to reject the plugin; the host records a load error and skips it.
3. Register the plugin and route capabilities.
4. Call methods with a timeout and request `AbortSignal`.
5. `health()` may be called by diagnostics; it should be cheap and must not load models or start sidecars.

Plugins run in-process with full Node.js permissions. Install only trusted code. Configuration is read once at registration; changing `sources.*` requires a server restart.

### Request cancellation

```ts
async search(query, page, type, context) {
  const timeout = AbortSignal.timeout(10_000);
  const signal = context?.signal
    ? AbortSignal.any([context.signal, timeout])
    : timeout;
  const response = await fetch(url, { signal });
  // ...
}
```

The host also races against its own deadline, but a cooperative plugin frees sockets and upstream quota sooner.

## Errors and results

- **No results**: `{ isEnd: true, data: [] }`, never an exception.
- **Unavailable media/lyrics**: return `null` or throw with a readable message.
- **Upstream failure**: throw `Error` with status/context. The host maps it to a 502 `UPSTREAM_ERROR` and keeps other sources working.
- **Cancellation**: let `AbortError` propagate; the host distinguishes timeout, cancellation and plugin errors.
- **Secrets**: never log cookies/API keys and never put them in `extra` (it can be sent to the browser).
- **Playability**: mark VIP/region-locked/removed items `playable: false`; do not return trial streams as if they were full tracks.

## Validation helpers

```ts
import {
  musicItemSchema,
  artistItemSchema,
  pluginManifestSchema,
  validateMusicItem,
  validateArtistItem,
  validatePluginManifest,
  validatePluginHealth,
  formatSchemaError,
} from '@ayaka-music-pipe/plugin-sdk';
```

`validate*` throws a one-line error with field paths; the `*Schema` exports are zod schemas for `safeParse`. `pluginManifestSchema` applies the default `apiVersion`.

## Testing

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMockArtist,
  createMockMusicItem,
  runPluginContractTests,
} from '@ayaka-music-pipe/plugin-sdk/testing';
import { plugin } from '../src/index.js';

runPluginContractTests(plugin);

test('maps upstream rows', () => {
  const item = createMockMusicItem({ platform: 'example-radio' });
  assert.equal(item.platform, 'example-radio');
});
```

`runPluginContractTests` checks the manifest, API version, capability metadata (e.g. `subscriptionTarget` without `getLatestItems`) and can run optional live smoke checks (`smokeSearch`, `smokeHealth`). Network probes are opt-in.

Useful assertions: `assertPluginContract`, `pluginContractIssues`, `assertSearchPageResult`. Run tests with `tsx --test "src/**/*.test.ts"` or any runner that supports `node:test`.

## Repository integration

To bundle a new plugin in this repository:

1. Create `plugins/<name>` as a workspace package depending on `@ayaka-music-pipe/plugin-sdk` (`workspace:*`) and Node built-ins only.
2. Add `tsconfig.json` (paths to SDK source) and `tsconfig.build.json` (empty paths, declaration output).
3. Add the package name to `plugins.packages` in `config/ayaka.yaml` (or drop a user plugin into `config/plugins/`); no server source edit is needed.
4. Add a package test script and run `pnpm typecheck && pnpm test`.

`plugins/radio-browser` is a complete small example of search, stream resolution, config, health and fixture tests.

## Publishing

- `pnpm build` emits `dist/` plus declarations.
- `files` must include `dist`, `README.md`, `LICENSE`.
- Set `publishConfig.access: "public"` for a scoped package and publish with provenance from CI (`npm publish --provenance --access public`).
- The SDK's own release workflow is manual; normal CI does not publish.

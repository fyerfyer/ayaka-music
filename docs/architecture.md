# Architecture

This document describes the current implementation. It intentionally avoids roadmap language: if a module is mentioned here, it exists in the repository.

## Process topology

```mermaid
flowchart TB
  subgraph Browser
    SPA["React SPA<br/>web/src"]
  end

  subgraph "Node.js process (127.0.0.1:8741)"
    API["Fastify HTTP + WebSocket<br/>server/src/api"]
    CORE["Core services<br/>server/src/core"]
    HOST["Plugin host + plugins<br/>core/plugin-host + plugins/*"]
    DB[("SQLite<br/>data/ayaka.db")]
    MEM["In-memory caches<br/>sources / lyrics / judge"]
  end

  MPV["mpv<br/>JSON IPC socket"]
  REDIS[("Redis<br/>BullMQ, optional")]
  LLM["OpenAI-compatible LLM<br/>(optional)"]
  UPSTREAM["Source platforms<br/>public APIs"]
  DISK["data/ + ~/Music/ayaka<br/>downloads, covers, logs"]

  SPA <-->|REST + /ws| API
  API --> CORE
  CORE --> HOST
  CORE --> DB
  CORE --> MEM
  CORE --> REDIS
  CORE -->|loadfile / properties| MPV
  MPV -->|file-loaded, time-pos, eof| CORE
  HOST --> UPSTREAM
  CORE --> LLM
  CORE --> DISK
```

The backend is the only stateful component. Browser tabs receive snapshots and events over `/ws`; they never own the queue, downloads or lyric state. `mpv` is kept as a single-file player: the queue lives in Node and each track is loaded with `loadfile ... replace`.

## Workspace layout

| Path | Responsibility |
| --- | --- |
| `packages/plugin-sdk` | Protocol types, zod schemas, validation, testing helpers (MIT) |
| `packages/agent-kit` | Framework-agnostic tool primitives (executor, result cache, paging/concurrency/text helpers), approval, context and skills (MIT) |
| `plugins/rss` | Bundled RSS/Atom podcast plugin |
| `plugins/radio-browser` | Bundled public internet-radio example plugin |
| `plugins/*` | Optional third-party plugins installed as workspace/npm packages |
| `server` | Fastify API, plugin host, playback, library, lyrics, agent, downloads |
| `web` | React SPA |
| `deploy` | optional container definitions, waylyrics build patches, desktop installer |
| `config` | Runtime configuration template and user overrides |
| `data` | Git-ignored SQLite, logs, caches, models, sockets |

Build order is `plugin-sdk → agent-kit → plugins → web → server`; the server statically serves `web/dist`.

## HTTP and WebSocket surface

REST routes are grouped under `server/src/api/routes/`:

| Domain | Prefix | Examples |
| --- | --- | --- |
| catalog | `/api` | search, artist works, import, resolve, plugins, settings |
| playback | `/api` | player, queue, play-collection, play-library, play-channel |
| library | `/api` | playlists, history, feedback, local library, artists |
| downloads | `/api` | download, batch, cancel, list |
| lyrics | `/api` | lyrics, candidates, select, rematch, offset, align, translate |
| agent | `/api/agent` | threads, chat stream, abort, runs/trace |
| system | `/api` | health, cache |

Errors use `{ "error": { "code", "message" } }`. Upstream plugin failures map to HTTP 502 `UPSTREAM_ERROR`.

`server/src/api/ws.ts` broadcasts events from the in-process event bus: `player`, `queue`, `download`, `library`, `lyrics`, `lyrics-batch`, `local-scan`, `agent` and `agent-run-finished`.

## Plugin host

```mermaid
sequenceDiagram
  participant Entry as server entry
  participant Manager as PluginManager
  participant Plugin as plugin
  participant Search as SearchService

  Entry->>Manager: load() from plugins.packages + config/plugins
  Manager->>Plugin: configure(sources.<platform>)
  Note over Manager: validation errors become loadErrors
  Search->>Manager: searchSource(platform, ...)
  Manager->>Plugin: search(query, page, type, {signal})
  Plugin-->>Manager: SearchPageResult
  Manager-->>Search: {status, result, ms} | {status:'error'|'timeout'}
```

Key guarantees:

- Every plugin call goes through `callPluginWithTimeout`, which races the call against a deadline and an external `AbortSignal`.
- A failing plugin is isolated; search fan-out records the source error and keeps results from other sources.
- Plugin-specific normalisation lives in the plugin. Core only routes, aggregates, filters and ranks.
- Plugins are loaded from `plugins.packages` (npm package specifiers, dynamic `import()`) and from `config/plugins/*.js|mjs|cjs`; a user plugin with the same `platform` replaces the package version. All modules are validated with `validatePlugin()`.

## Search pipeline

`server/src/core/search/pipeline/index.ts` runs a fixed sequence:

```text
fan-out (PluginManager + per-source cache + singleflight)
  → normalize
  → hard filter (spoken-word / song version)
  → profile ranking (web / agent / alternative / lyrics / podcast)
  → version judge (optional, LLM)
  → dedupe / work identity
  → noise judge (optional, LLM)
  → diversity + per-source quota
  → select + aggregate cache
```

- Profiles control which ranking/filter stages apply; podcast browsing uses raw upstream order and container mode.
- Per-source caches and singleflight avoid duplicate upstream calls; the aggregate cache is keyed by query/page/filters.
- LLM judges run with budgets and fail open.
- Search has an overall deadline (default 8 s); unfinished sources are reported as timed out instead of blocking the response.
- Results identify items by `(platform, id)` and keep original platform order only where explicitly requested (e.g. podcast containers).

## Playback

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> loading: playItem / playQueueUid / playCollection
  loading --> playing: file-loaded
  loading --> idle: resolution/load failure (rollback snapshot)
  playing --> paused: pause
  paused --> playing: unpause
  playing --> loading: next track / play now
  playing --> idle: queue empty + stop
  playing --> loading: end-file (nextAuto)
  playing --> playing: end-file (repeat-one)
```

- `core/queue.ts` is pure queue logic: repeat-all, repeat-one, shuffle (one full pass per round), history-aware next/previous, snapshot/restore and a read-only `peekNext()`.
- `core/playback/service.ts` orchestrates two-phase loading: `beginTrack()` updates UI state immediately, then source resolution, then `loadResolved(url, headers)`. Failed loads restore the previous queue/player snapshot; only manual track changes keep the old stream playing.
- `core/player/` is the mpv adapter: JSON IPC over a Unix socket, event handling, request headers set **before** `loadfile`, position throttled to 500 ms.
- Resolved stream URLs are cached in memory (default 10 minutes) and the next queue item is prefetched near the end of a track. Failed resolutions remove the cache entry before retrying.
- Automatic playback stops after three consecutive failures to prevent loops.
- Volume, queue, mode, shuffle state and current track persist in SQLite (`player_state`); after a restart playback is paused and position is not restored.

## Library and storage

SQLite uses on-disk migrations (`server/migrations/NNNN_name.up.sql` with a paired down file). Migrations run in a transaction and record `user_version`.

Main data groups:

- tracks, playlists, playlist items, play history, feedback
- downloads and local file index (`local_files`)
- lyrics, lyric match cache/feedback, alignment metadata, offset
- subscriptions, sources, update feed
- agent threads/messages, runs/steps
- player state

Local music is indexed in place: scanning reads tags/covers with `music-metadata`, stores metadata and never moves files. Downloaded files are indexed separately and shared with playback/lyrics when the same path exists.

## Lyrics

```mermaid
flowchart LR
  REQ["GET /api/lyrics"] --> CACHE{"SQLite lyric?"}
  CACHE -->|hit| OUT["return three tracks"]
  CACHE -->|miss| SIDE["sidecar .lrc?"]
  SIDE --> DIRECT["plugin getLyric (direct)"]
  DIRECT --> ID["LLM/tags identity plan"]
  ID --> EXT["LrcApi + LRCLIB + cross-source"]
  EXT --> ENGINE["dedupe + candidate window + LLM ranking"]
  ENGINE --> WRITE["write SQLite + WS 'lyrics'"]
  WRITE --> OUT
```

- REST requests return `{ loading: true }` immediately on a cold cache and push the result later over WebSocket.
- The plugin's direct lyrics are preferred. When absent, an identity plan is extracted and external providers are queried in parallel.
- Candidate ranking is done by one LLM pass over a bounded candidate window; rule scores are retained for hard filtering, display and fallback.
- AI translation writes the `tlyric` track and marks `ai_translated`.
- Optional Whisper alignment aligns plain lyrics to audio and remaps all three tracks; a failed remap never nulls an existing translation/romanisation track.
- Desktop lyrics are a separate subscriber: playback/lyrics events are pushed to waylyrics over D-Bus.

## Agent

- Runtime: Vercel AI SDK `ToolLoopAgent` with `stopWhen: stepCountIs(maxSteps)`; `core/agent/loop/` owns turn-state classification and the forced summary turn when the step budget ends on tool calls.
- Messages use the AI SDK `UIMessage` format and are persisted in SQLite; runs that end without final text are recorded as `incomplete` rather than `completed`.
- Context management uses an automatic working budget (model window minus max(15%, 16k), falling back to 128k; explicit `agent.context.budget_tokens` override) and a provider-window hard ceiling (85%): stage 1 compresses old tool results via `summarize` and trims old reasoning with AI SDK 7.1 compaction helpers; stage 2 drops older exchanges with an extractive summary. Compaction runs before a turn (previous final `last_input_tokens`), inside the loop via `prepareStep` using the previous step's real `inputTokens`, and before the forced summary; rewrites are validated with `validateModelMessages`, savings below 20% are skipped to protect prefix caches, and hysteresis avoids per-step churn.
- Tools are declarative `ToolSpec`s wrapped by a single executor (timeout, cache, schema validation, approval, trace, model-output caps and summaries). Generic reusable helpers live in `packages/agent-kit` (`ToolResultCache<T>`, `slicePage`, `mapWithConcurrency`, `createKeyedSerializer`, `sliceTextSafe`), while concrete `web_search`/`web_fetch` tools, providers and app config keys stay in the server. Read-only tools set explicit `cacheTtlMs` and share a cross-run `ToolResultCache` keyed by canonical input JSON; thrown errors, timeouts, aborts and outputs with a top-level `error` are not cached (retry re-executes), `cacheIf` lets batch tools skip caching partial failures, paging args stay distinct, mutating tools never cache and clear the outer result cache on success (internal page pools expire by TTL). `web_search` (5 results/page over a cached deduped pool of 20 keyed by query/time range/topic/required `objective`; provider selectable between Tavily and TinyFish, where TinyFish maps `objective` to `purpose`, `timeRange` to `recency_minutes`, `topic: news` to `domain_type: news`, and pages from 0) and `search_music` (10 results/page by default with per-query `limit` 1–10 over cached upstream pages of 30; `limit` is not part of the pool key) are paged for the model and UI; `web_search_batch` / `search_music_batch` share those pools and run 1–10 queries with bounded concurrency and per-query error isolation. `web_fetch` reads an http/https result URL into readable text/tables with URL safety (public IP/DNS, redirect hops), timeout/size limits, 10m cache and a 48KB model cap; it is provider-based (`local` default, `auto` local→TinyFish fallback only after local safety passes, `tinyfish` with API key), accepts `maxChars` 500–6000 (default 4000) and `focus` for deterministic paragraph/heading-section/table-row selection in document order (up to 12000 source chars fetched when focusing); search results expose their URLs so the model can fetch full pages instead of re-querying snippets.
- Write tools are exposed as native AI SDK approvals; the frontend responds and automatically continues the run.
- Run traces record status, model, prompt/toolset hashes, token usage, cache-read/reasoning tokens, context budget/window source, tool output bytes, compaction events, step/tool latency and errors.
- Skills are Markdown workflow documents loaded on demand; the system prompt lists names/descriptions only and carries global pagination/search-stop rules (explicit company/series/anime song requests default to complete-catalog lookup, target a playable full version, stop when found, continue only when missing/short/unplayable without a hard retry cap, avoid duplicate queries, and stop near-synonym retries after clear missing/unplayable evidence); Skills and tool descriptions add exact-verification `limit=3` guidance; search finds an authoritative page then `web_fetch` reads its full text/table.

## Downloads

`core/downloader` uses a BullMQ queue (in-process fallback) and projects status into SQLite. A download resolves the source page URL (`getSourceUrl`) for `yt-dlp`, or falls back to a direct HTTP download from `getMediaSource`. Post-processing with `ffmpeg` writes tags/cover; completed tracks get `.lrc` and `.translation.lrc` sidecars when lyrics are available. Cancellation marks the job so a killed process cannot be resurrected by the automatic retry.

## Caching and maintenance

- In-process TTL caches: search sources/results, judge decisions, resolved streams, lyric ranking.
- SQLite: lyrics, plans, library state.
- Disk: covers, knowledge provider JSON, Whisper stems/segments, MPRIS covers, logs.
- `core/maintenance/` prunes expired cache entries at startup (after 10 s) and daily.

Redis is a **queue**, not a cache: request-scoped search results and lyrics are never stored there. `/api/health` checks Redis with a real `PING`; when Redis is down the app keeps working with in-process queues.

## Deployment

- Development: `pnpm dev` (tsx watch) with the Vite dev server for the frontend.
- Production: `pnpm build && pnpm start`; the backend serves the SPA.
- Desktop: user-level systemd unit from `deploy/desktop/`, MPRIS inside the server process, Chrome `--app` window, optional waylyrics service.
- Network exposure: loopback only, no authentication. This is a deliberate single-user design.

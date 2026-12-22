# Agent extension

The AI assistant is an optional layer on top of search, playback and library services. It uses Vercel AI SDK's `ToolLoopAgent` with an OpenAI-compatible chat endpoint. No hosted account is required; any compatible endpoint works (DeepSeek, Kimi, llama.cpp, Ollama's OpenAI API, …).

## Enable

```yaml
ai:
  base_url: https://api.deepseek.com
  api_key: ${OPENAI_API_KEY}
  model: deepseek-flash

agent:
  max_steps: 50
  require_approval: true
```

The key is read from YAML or an interpolated environment variable. There is no separate agent model setting unless you add one; the gateway uses `ai.*`. `agent.context.*` optionally overrides the working token budget (0 = auto: window minus max(15%, 16k); 128k fallback if the window is unknown) and the hard context window ceiling (auto-detected from provider `/models` when 0).

## Request lifecycle

```mermaid
sequenceDiagram
  participant UI as Web UI
  participant API as /api/agent/chat
  participant Svc as AgentService
  participant SDK as ToolLoopAgent
  participant Tools as ToolExecutor
  participant DB as SQLite

  UI->>API: UIMessage + thread id
  API->>Svc: validate + build context
  Svc->>DB: upsert user message
  Svc->>SDK: stream(model messages, tools)
  SDK->>Tools: tool call
  Tools->>Tools: timeout + schema validation + approval policy
  Tools-->>SDK: JSON output
  SDK-->>API: UI message stream
  API-->>UI: streamed parts
  Svc->>DB: persist final assistant message
  Svc-->>UI: WS run-finished
```

- Messages are AI SDK `UIMessage` parts and are persisted as `{ id, parent_id, format, content }`.
- The server persists the final assistant message before broadcasting `run-finished`; the client may also upsert idempotently.
- `GET /api/agent/threads/:id/messages` returns history plus `activeRun`, which lets a refreshed tab resume a resumable stream.
- `POST /api/agent/chat/abort` cancels the active run. A new message aborts the previous run for that thread.
- `core/agent/loop/` owns one turn's state machine. If a run reaches `max_steps` while the model is still calling tools (`finishReason=tool-calls`), the server appends one `toolChoice: 'none'` summary turn regardless of earlier progress text. If that summary still has no text (or fails), or a normal `stop` has no final-step text, the run is recorded as `incomplete` with a reason instead of `completed`.

## Tools

Tools are declared as `ToolSpec` objects in `server/src/core/agent/tools/`. `registry.ts` wires dependencies; `executor.ts` wraps every spec with timeout, read-tool caching, zod output validation, error normalisation, approval policy and run-trace callbacks. The runtime-independent contract and reusable tool helpers live in [`packages/agent-kit`](../packages/agent-kit) (MIT): `ToolRunner`, generic `ToolResultCache<T>`, `slicePage`, `mapWithConcurrency`, `createKeyedSerializer`, `sliceTextSafe`/`truncateUtf8`, approval, context budgeting, prompt and skills. The server only adapts the contract to AI SDK `tool()` and keeps application-specific tools (including `web_search`/`web_fetch` providers, config keys and prompts) in `server/src/core/agent/`.

A `ToolSpec` declares `mutates` (side effects) separately from `approval`(`never`, `always`, or a predicate). This prevents a write tool from bypassing approval by setting a flag.

Current tool families:

| Family | Tools |
| --- | --- |
| Search / discovery | `search_music` (paged 10/page by default; `limit` 1–10 per query), `search_music_batch` (1–10 queries, shared pool, concurrency 2, per-query `limit`), `search_artists`, `get_artist_works`, `import_url`, `collect_tracks`, `find_playable_alternative` |
| Metadata / exploration | `analyze_track`, `external_search`, `listenbrainz_similar`, `web_search` (required `objective`; paged 5/page over cached pool of 20), `web_search_batch` (shared top-level `objective`, 1–10 queries, concurrency 2), `web_fetch` (read http/https page text/table, safe URL guard, local/auto/tinyfish provider, optional `focus` and `maxChars` 500–6000 default 4000) |
| Personal library | `library`, `taste_profile`, `subscriptions`, `discover_subscriptions`, `present_subscription_candidates` |
| Presentation | `present_recommendations`, `request_clarification` |
| Skills | `load_skill` |
| Write actions | `create_playlist`, `add_to_playlist`, `enqueue`, `play_next`, `play_now`, `download_tracks`, `manage_subscription` |

`analyze_track` uses an optional Essentia/Discogs-EffNet Python sidecar that is not included in this public build; without it the tool falls back to metadata-only analysis.

Write tools are only registered when the write dependency is available. With `agent.require_approval: true` they surface as AI SDK tool approvals; the user can approve or deny, and the frontend automatically sends the follow-up turn.

### Adding a tool

1. Create `server/src/core/agent/tools/my-tool.ts` exporting a factory that returns a `ToolSpec` (or use `createTool` from `@ayaka-music-pipe/agent-kit`).
2. Declare `id`, `description`, `inputSchema`, `outputSchema`, `execute`, `mutates`, optional `approval`, `timeoutMs`, `cacheTtlMs`, `cacheIf`, `summarize`, `maxOutputBytes` and `toModelOutput`.
3. Register it in `registry.ts` with its dependencies, or inject a provider via `AgentServiceServices.tools`. Do not call services directly from the model loop.
4. Add tests for the pure logic (the executor and HTTP layer are exercised with `curl`).

Tool descriptions are the contract for the model: what it does, parameters, output shape, failure semantics, whether it writes, and when not to use it. Do not duplicate the same routing rules in the system prompt.

### Structured output

`present_recommendations` renders a playable card; `request_clarification` renders option buttons; `present_subscription_candidates` renders subscription candidates. Their `toModelOutput` returns only an acknowledgement so the model does not repeat the whole payload. Items shown in cards must come from real tool results and keep `platform`/`id` unchanged.

## Context budgeting

Context management is cache-aware and feedback-driven using provider-reported input tokens (no character-count estimates):

- **Working budget** (`agent.context.budget_tokens`; 0 = automatic: model window minus max(15%, 16k), falling back to 128k when the window is unknown) is the per-call working set. **Hard window** (`agent.context.window_tokens`, or provider `/models` when 0) is only a safety ceiling (85%); the provider window never inflates the working budget. Prompt-prefix caches make frequent rewrites expensive (a compaction invalidates the cached prefix), so automatic mode follows the model window (reserving 15%/16k), falls back to 128k when the window is unknown, and explicit budgets are never inflated by the window; rewrites that save less than 20% of serialized history are skipped.
- Read-only tools get explicit TTL result caches shared across runs (`ToolResultCache`, canonical JSON input keys). Successful identical calls are reused; failed/timed-out/aborted calls and outputs with a top-level `error` are not cached (retry re-executes); an optional `cacheIf(output)` predicate lets batch tools skip caching partial-failure results while still reusing successful sub-query pools. Paging inputs include page/cursor so different pages stay distinct; mutating tools are never cached (even if a TTL is set) and clear the outer `ToolResultCache` on success (per-tool page pools expire by their own TTL); card/clarification tools are not cached. Near-synonym queries are distinct inputs and are governed by intent routing and stop rules instead of fuzzy caching.
- Trigger at 75% of the working budget. Stage 1 (`prepareStep`) compresses old tool results via `toModelOutput` summaries and removes old reasoning while keeping the last 2 tool exchanges intact. Stage 2 (> working budget or hard limit) drops older exchanges with `splitMessages` and adds an extractive summary while keeping the current user message.
- Compaction runs before a turn (previous run's final `last_input_tokens`), inside the loop via `prepareStep` using the previous step's actual `inputTokens`, and before the forced summary turn. Rewrites are validated with `validateModelMessages`; invalid rewrites keep the original messages and record an error compaction step.
- Hysteresis prevents sliding-window rewrites that would invalidate the provider prefix cache every step.
- Tool outputs are trimmed at the source (`toModelOutput` + per-tool `maxOutputBytes`). `web_search` is paged (5 results/page over a cached pool of up to 20, deduped by URL; later pages reuse the pool without calling the provider again; the pool key includes the required `objective` as well as query/time range/topic). `search_music` is paged at 10 results/page by default over cached upstream pages (30/page) with cross-page dedupe; each query accepts `limit` 1–10 (exact title/artist verification can pass `limit=3`), `limit` is not part of the upstream pool key so the same query reuses its pool across limits. `web_search_batch` and `search_music_batch` accept 1–10 independent queries, run them with bounded concurrency (2) preserving order, isolate per-query errors, and share the same page/pool caches and engines as their single-query counterparts.
- `web_search` returns compact page text to the model with each result's URL (title/date/snippet; the first result keeps up to 300 chars so list/table pages can be read, the rest use short snippets). `page` only slices search results and never expands page body; when a full list/table/article is needed, pass the result URL to `web_fetch` (HTML→readable text/table via linkedom + Readability, default 4000 chars/max 6000, `focus` ≤200 chars deterministically selects matching paragraphs/Markdown heading sections/table rows in document order and fetches up to 12000 source chars first, with fallback to truncated body when nothing matches). `web_fetch` is provider-based: `local` (default; http/https only, private/localhost/DNS-private and redirect-to-private URLs rejected, response size/timeout/redirect limits), `tinyfish` (TinyFish Fetch API `POST https://api.fetch.tinyfish.ai` with `X-API-Key`, `urls: [url]`, `format: 'markdown'`, `per_url_timeout_ms`), or `auto` (local first; fall back to TinyFish only on local failure/empty body when a key is configured; local safety rejections never reach TinyFish; no key behaves like local). 48KB model cap, 10m cache; errors not cached. `search_music` returns compact lines for the current page and `hasMore`/`nextPage`; batch tools return grouped compact sections with per-query errors/pagination and dedicated UI cards.

## Skills and prompt

- Built-in skills: `assets/skills/<name>/SKILL.md` (workflow and domain knowledge); optional `references/` and `scripts/` live beside `SKILL.md`.
- Directory scanning stays flat: each direct child directory of `assets/skills/` is one skill. Logical hierarchy uses frontmatter `parent` (one level: root + direct children).
- Current roots: `catalog-search` (child `vip-alternative`), `similar-music`, `discovery`, `music-domains` (children `jpop`, `girl-band`, `anime`, `galgame`, `vocaloid-covers`, `love-live`), `playlist-builder`, `podcast-subscription`.
- `discovery` is the slim open-ended recommendation playbook; `similar-music` handles seed-similarity; `music-domains` carries domain sources and the complete-catalog rule (enumerate works from an authoritative list: one `web_search` to find the source, then `web_fetch` its URL for the full table; look up remaining/unknown metadata with `web_search_batch`/`web_fetch`, verify each work with `search_music_batch`, never use `collect_tracks` for exhaustive catalogs).
- Search-stop and pagination rules live in the system prompt, Skills and tool descriptions: requests explicitly naming a company/series/franchise/anime and asking for its songs/theme songs default to the complete-catalog workflow; only explicit “a few / representative” or broad-genre requests use discovery sampling. The target is a playable full version (full-length vocal theme/OP/ED/insert song; exclude previews, short/TV-size, instrumentals/karaoke/clips); Skills and tool descriptions also tell the model to pass `search_music`/`search_music_batch` `limit=3` for exact title/artist verification to reduce unrelated results. Stop immediately once a qualifying version is found (no extra paging or cross-source retries), and only continue with more targeted queries/pages/platforms when the result is missing, mismatched, unplayable or short-only — there is no hard retry cap, but do not resubmit identical queries and stop near-synonym query retries once a track has clear missing/unplayable evidence (mark it or offer an alternative instead). Keep authoritative work checklists, do not mix in memory or sister-brand works, use `web_fetch` when a page's full table/body is needed instead of rephrasing searches, batch unresolved works, and mark unresolved items as unverified/short-only/MV/unplayable with the closest real result instead of fabricating entries.
- User skills: `config/skills/`; a skill with the same name overrides a built-in. `agent.skills.dirs` controls search order.
- Frontmatter contains name/description/parent; the prompt lists only names/descriptions and the model calls `load_skill` for the body. `load_skill` also lists children/references/scripts.
- Intent routing: explicit company/series/franchise/anime song requests (e.g. “recommend songs by this company”) default to the complete-catalog workflow; only explicit “a few / representative / just a few” or broad genre recommendations stay in discovery sampling (3–8 representative songs).
- System prompt: `assets/prompts/system.md` with `{{date}}`, `{{plugins}}`, `{{skills}}`, `{{tools}}`, `{{tasteProfile}}`, `{{preferences}}` placeholders. `prompts.ts` only reads and renders; it contains no tool routing table or fixed tool-call budget.

Domain facts (favourite artists, scenes, vocal ranges) belong in Markdown taste files, not in code. The public repository ships synthetic examples; keep personal profiles in `config/` and out of commits.

## Run trace and evaluation

- `agent_runs` / `agent_steps` store status (`running` / `waiting_approval` / `completed` / `incomplete` / `aborted` / `failed`), model, prompt version, toolset hash, token usage, cache-read/reasoning tokens, context budget/window source, tool output/model-output bytes, compaction events, step/tool latency and errors.
- `GET /api/agent/threads/:id/trace` returns all runs in a thread with derived model/tool/compaction counts; `GET /api/agent/runs/:runId/trace` returns one run.
- The UI exposes a session-level trace drawer split into model calls, tool calls and compaction events, with cumulative input/peak input/output, cache hit ratio and compaction details.

Offline evaluation:

```bash
pnpm eval        # golden schemas + taste Markdown, no network
pnpm eval:live   # real plugins/providers
```

Golden cases and thresholds live under `server/src/core/agent/eval/`. Search hit rate, playable rate, source diversity and alternative coverage are the tracked metrics; live evaluation writes `data/eval/last-run.json`.

## Privacy and safety

- The configured LLM receives user messages, tool results (track titles, metadata, snippets) and, for translation, lyric lines. Do not enable it if that data flow is unacceptable.
- `external_search` queries public metadata providers (AnisongDB, AniList, MAL, LLWiki, MusicBrainz, ListenBrainz, UtaiteDB); `web_search` uses the configured web search provider (Tavily by default, or TinyFish; TinyFish sends the model-written `objective` unchanged as `purpose`, maps `timeRange` to `recency_minutes` and `topic: news` to `domain_type: news`, and paginates results with zero-based `page`). `web_fetch` defaults to local extraction; `provider: auto` sends the URL to TinyFish (`POST https://api.fetch.tinyfish.ai`) only after local safety checks pass and local fetching fails or returns empty content (no key = local only); `provider: tinyfish` always uses TinyFish and requires `agent.webfetch.api_key`; it still rejects invalid/non-http(s), credential, localhost and literal private/reserved URLs with a static (no-DNS) check before sending anything. Static local/private/credential rejects never fall back; `auto` local DNS failures may fall back to TinyFish, while hostnames that resolve to non-public addresses locally are rejected by local safety without fallback.
- Audio analysis is local; only track files are read, nothing is uploaded.
- Downloads/queue/playlist writes always operate on real `platform`/`id` values and respect approval settings.
- Never put secrets in tool outputs or prompts; trace rows are stored locally but visible in the UI.

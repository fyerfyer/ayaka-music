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

The key is read from YAML or an interpolated environment variable. There is no separate agent model setting unless you add one; the gateway uses `ai.*`. `agent.context.*` optionally overrides token budgeting (defaults are automatic).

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

Tools are declared as `ToolSpec` objects in `server/src/core/agent/tools/`. `registry.ts` wires dependencies; `executor.ts` wraps every spec with timeout, read-tool caching, zod output validation, error normalisation, approval policy and run-trace callbacks. The runtime-independent contract lives in [`packages/agent-kit`](../packages/agent-kit) (MIT); the server only adapts it to AI SDK `tool()`.

A `ToolSpec` declares `mutates` (side effects) separately from `approval`(`never`, `always`, or a predicate). This prevents a write tool from bypassing approval by setting a flag.

Current tool families:

| Family | Tools |
| --- | --- |
| Search / discovery | `search_music`, `search_artists`, `get_artist_works`, `import_url`, `collect_tracks`, `find_playable_alternative` |
| Metadata / exploration | `analyze_track`, `external_search`, `listenbrainz_similar`, `web_search` |
| Personal library | `library`, `taste_profile`, `subscriptions`, `discover_subscriptions`, `present_subscription_candidates` |
| Presentation | `present_recommendations`, `request_clarification` |
| Skills | `load_skill` |
| Write actions | `create_playlist`, `add_to_playlist`, `enqueue`, `play_next`, `play_now`, `download_tracks`, `manage_subscription` |

`analyze_track` uses an optional Essentia/Discogs-EffNet Python sidecar that is not included in this public build; without it the tool falls back to metadata-only analysis.

Write tools are only registered when the write dependency is available. With `agent.require_approval: true` they surface as AI SDK tool approvals; the user can approve or deny, and the frontend automatically sends the follow-up turn.

### Adding a tool

1. Create `server/src/core/agent/tools/my-tool.ts` exporting a factory that returns a `ToolSpec` (or use `createTool` from `@ayaka-music-pipe/agent-kit`).
2. Declare `id`, `description`, `inputSchema`, `outputSchema`, `execute`, `mutates`, optional `approval`, `timeoutMs`, `maxOutputBytes` and `toModelOutput`.
3. Register it in `registry.ts` with its dependencies, or inject a provider via `AgentServiceServices.tools`. Do not call services directly from the model loop.
4. Add tests for the pure logic (the executor and HTTP layer are exercised with `curl`).

Tool descriptions are the contract for the model: what it does, parameters, output shape, failure semantics, whether it writes, and when not to use it. Do not duplicate the same routing rules in the system prompt.

### Structured output

`present_recommendations` renders a playable card; `request_clarification` renders option buttons; `present_subscription_candidates` renders subscription candidates. Their `toModelOutput` returns only an acknowledgement so the model does not repeat the whole payload. Items shown in cards must come from real tool results and keep `platform`/`id` unchanged.

## Context budgeting

`server/src/core/agent/context/builder.ts` uses the **final request's** provider-reported input tokens (`agent_runs.last_input_tokens`) as the budget source, not the cumulative usage of all steps (no character-count estimates):

- > 75%: collapse old tool results and old assistant text.
- > 100%: drop the oldest turns and add an extractive constraints summary.
- No usage yet: message-count fallback.
- Budget priority: `agent.context.budget_tokens` > `window_tokens × 75%` > provider `/models` metadata × 75% > default 24,000.
- The last message is never compacted.

The resulting model messages are also passed through the SDK's `pruneMessages` micro-compaction.

## Skills and prompt

- Built-in skills: `assets/skills/<name>/SKILL.md` (workflow and domain knowledge); optional `references/` and `scripts/` live beside `SKILL.md`.
- Directory scanning stays flat: each direct child directory of `assets/skills/` is one skill. Logical hierarchy uses frontmatter `parent` (one level: root + direct children).
- Current roots: `catalog-search` (child `vip-alternative`), `similar-music`, `discovery`, `music-domains` (children `jpop`, `girl-band`, `anime`, `galgame`, `vocaloid-covers`, `love-live`), `playlist-builder`, `podcast-subscription`.
- `discovery` is the slim open-ended recommendation playbook; `similar-music` handles seed-similarity; `music-domains` carries domain sources and the complete-catalog rule (enumerate works, verify each work with `search_music`, never use `collect_tracks` for exhaustive catalogs).
- User skills: `config/skills/`; a skill with the same name overrides a built-in. `agent.skills.dirs` controls search order.
- Frontmatter contains name/description/parent; the prompt lists only names/descriptions and the model calls `load_skill` for the body. `load_skill` also lists children/references/scripts.
- System prompt: `assets/prompts/system.md` with `{{date}}`, `{{plugins}}`, `{{skills}}`, `{{tools}}`, `{{tasteProfile}}`, `{{preferences}}` placeholders. `prompts.ts` only reads and renders; it contains no tool routing table or fixed tool-call budget.

Domain facts (favourite artists, scenes, vocal ranges) belong in Markdown taste files, not in code. The public repository ships synthetic examples; keep personal profiles in `config/` and out of commits.

## Run trace and evaluation

- `agent_runs` / `agent_steps` store status (`running` / `waiting_approval` / `completed` / `incomplete` / `aborted` / `failed`), model, prompt version, toolset hash, token usage, step/tool latency and errors.
- `GET /api/agent/threads/:id/trace` returns all runs in a thread; `GET /api/agent/runs/:runId/trace` returns one run.
- The UI exposes a session-level trace drawer.

Offline evaluation:

```bash
pnpm eval        # golden schemas + taste Markdown, no network
pnpm eval:live   # real plugins/providers
```

Golden cases and thresholds live under `server/src/core/agent/eval/`. Search hit rate, playable rate, source diversity and alternative coverage are the tracked metrics; live evaluation writes `data/eval/last-run.json`.

## Privacy and safety

- The configured LLM receives user messages, tool results (track titles, metadata, snippets) and, for translation, lyric lines. Do not enable it if that data flow is unacceptable.
- `external_search` queries public metadata providers (AnisongDB, AniList, MAL, LLWiki, MusicBrainz, ListenBrainz, UtaiteDB); `web_search` uses Tavily when configured.
- Audio analysis is local; only track files are read, nothing is uploaded.
- Downloads/queue/playlist writes always operate on real `platform`/`id` values and respect approval settings.
- Never put secrets in tool outputs or prompts; trace rows are stored locally but visible in the UI.

# Configuration

Runtime configuration is a single YAML document: **`config/ayaka.yaml`** (git-ignored, mode `0600`). It may contain API keys and cookies. [`config/ayaka.example.yaml`](../config/ayaka.example.yaml) is the fully annotated template.

The settings page writes this file; editing it by hand is supported and often necessary for plugin-private sections.

## Rules

- Effective config = built-in defaults + sparse YAML overrides. Every key is optional.
- The settings page writes only changed fields, preserves comments, re-reads the file before saving and removes an override when the value equals the default.
- Settings-page saves apply immediately. Manual YAML edits require a restart.
- Secret fields are never returned by the API; `GET /api/settings` reports only whether a secret is configured and which env var it uses.
- `sources.*` is intentionally not shown in the settings UI (secrets/cookies).
- Do not create a second config source: there is no per-key env override and no SQLite settings table.

## Environment interpolation

Environment variables are used **only inside YAML values**:

| Syntax | Behaviour |
| --- | --- |
| `${VAR}` | empty string when unset |
| `${VAR:-default}` | default when unset or empty |
| `${VAR-default}` | default when unset |
| `${VAR:?message}` | error when unset or empty |
| `${VAR?message}` | error when unset |
| `$$` | literal `$` |

The repository root `.env` is loaded with `node --env-file-if-exists` for interpolation. Startup-only variables:

| Variable | Purpose |
| --- | --- |
| `AYAKA_CONFIG` | alternative config file path |
| `AYAKA_LOG_PRETTY` | `0` disables the TTY pretty logger |
| `AYAKA_MIGRATIONS_DIR` | alternative SQL migration directory |

## Paths

| Path | Default | Contents |
| --- | --- | --- |
| config dir | `config/` | `ayaka.yaml`, `plugins/`, `skills/`, `taste/` |
| data dir | `data/` | SQLite, logs, cache, models, mpv socket |
| downloads | `~/Music/ayaka` | downloaded audio and `.lrc` sidecars |

Relative paths resolve against the config file's directory. For example, `data_dir: ../data` in `config/ayaka.yaml` means the repository's `data/`. Back up `config/` and `data/` to preserve the installation.

## Top-level sections

### `app`

```yaml
app:
  host: 127.0.0.1
  port: 8741
  log_level: info
  data_dir: ../data
  config_dir: .
```

Keep `host` on loopback. The server has no authentication and should not be exposed publicly. Logs go to stdout and `data/logs/ayaka-YYYY-MM-DD.log`(7-day retention).

### `plugins`

```yaml
plugins:
  dir: plugins            # relative to config_dir
  packages:               # npm package specifiers or file URLs, dynamic import()
    - "@ayaka-music-pipe/plugin-rss"
    - "@ayaka-music-pipe/plugin-radio-browser"
  timeout_ms: 15000
  search_cache_ttl_ms: 300000
```

`plugins.packages` is the primary plugin list; each package must export a validated plugin object. `plugins.dir` additionally loads user plugins (`*.js|mjs|cjs`) and a same-platform user plugin overrides a package version. Plugin calls are capped by `timeout_ms`; source search results are cached per query for `search_cache_ttl_ms` (0 disables it).

### `redis` and `tasks`

```yaml
redis:
  url: redis://127.0.0.1:6379
tasks:
  queue:
    enabled: true
    prefix: ayaka
    start_timeout_ms: 2000
    search_concurrency: 4
    lyrics_concurrency: 1
```

BullMQ is used for cross-request queues (search fan-out, alignment, downloads). If Redis is unavailable the server falls back to in-process queues. Redis is not used as a cache. `prefix` separates multiple instances sharing one Redis.

### `search`

```yaml
search:
  deadline_ms: 8000
  max_share: 0.6
  default_limit: 30
  filter_versions: true
  result_cache_ttl_ms: 120000
  judge:
    mode: "off"             # off | budget | sync; no default endpoint is shipped
    max_items: 16
    budget_ms: 4000
    web_budget_ms: 1500
    podcast: false
    api_key: ${AYAKA_JEV_API_KEY}
    base_url: ""            # optional OpenAI-compatible judge endpoint
    model: ""
    timeout_ms: 20000
  version_filter:
    mode: "off"
    max_items: 12
    budget_ms: 2500
    web_budget_ms: 1200
```

- `deadline_ms` is the total fan-out budget; late sources are marked timeout.
- `max_share` caps one source's share of the head results (web/agent).
- `filter_versions` hides instrumentals/karaoke/tutorials unless the query asks for them.
- Judges are optional LLM classifiers for spoken-word and song-version noise. They fail open. `api_key` can be empty to rely on rules only.

Podcast browsing uses a different profile and raw upstream order; see `server/src/core/search/pipeline/`.

### `subscriptions`

```yaml
subscriptions:
  enabled: true
  poll_interval_min: 30
  bootstrap_limit: 20
  fetch_limit: 50
  retention_days: 180
  request_gap_ms: 1200
  discovery:
    max_queries: 8
    max_aliases: 8
    max_keywords: 4
    max_tags: 2
    max_previews: 5
    request_gap_ms: 800
    deadline_ms: 25000
    alias_lookup: true
    max_provider_aliases: 2
    max_episode_searches: 2
    episode_limit: 20
    llm:
      enabled: true
      base_url: ""         # empty = reuse ai.base_url
      api_key: ""          # empty = reuse ai.api_key
      model: ""            # empty = reuse ai.model
      planner_timeout_ms: 8000
      ranker_timeout_ms: 15000
      max_candidates: 12
      cache_ttl_ms: 600000
```

The first poll records a watermark and marks existing items read; only later items become unread. Discovery calls external metadata providers and optionally an LLM for listwise ranking; failures fall back to deterministic scores.

### `agent` and `ai`

```yaml
agent:
  max_steps: 50       # 1–50; reaching the cap forces a text summary, empty result is recorded as incomplete
  require_approval: true
  context:
    budget_tokens: 0      # 0 = automatic (window minus max(15%, 16k); falls back to 128k if window unknown; compacts above 75% only when a rewrite saves at least 20%)
    window_tokens: 0      # 0 = detect from provider /models; hard ceiling only (85%), never inflates working budget
  skills:
    dirs: [../assets/skills, skills]
  preferences:
    vocaloid_cover_only: true
  taste:
    dirs: [../assets/taste, taste]
    exploration_ratio: 0.25
    max_per_artist: 2
    feedback_enabled: true
  knowledge:
    external: true
    timeout_ms: 6000
    cache_ttl_hours: 168
  websearch:
    provider: tavily            # tavily | tinyfish
    api_key: ${AYAKA_WEBSEARCH_API_KEY}  # TinyFish: ${TINYFISH_API_KEY}
  webfetch:
    provider: local             # local | auto | tinyfish
    api_key: ${TINYFISH_API_KEY}

ai:
  base_url: https://api.deepseek.com
  api_key: ${OPENAI_API_KEY}
  model: deepseek-flash
```

`ai.*` powers lyrics identity extraction, translation, judges and the agent. Use a low-latency OpenAI-compatible endpoint; slow relays cause lyric and agent timeouts. `agent.websearch` is optional and only used by tools that need web results. `agent.websearch.provider` accepts `tavily` (default) or `tinyfish`; the key is read from `agent.websearch.api_key` (use `${AYAKA_WEBSEARCH_API_KEY}` or `${TINYFISH_API_KEY}` interpolation from `.env`). TinyFish maps the model-written `objective` unchanged to `purpose`, `timeRange` to `recency_minutes` (day/week/month/year), `topic: news` to `domain_type: news`, and paginates with zero-based `page`. Changes saved in the settings page take effect on the next call/run; manual edits to `config/ayaka.yaml` require restarting the service.

`agent.webfetch` configures `web_fetch`. `provider: local` (default) uses the local URL safety checks and linkedom/Readability extraction; `auto` tries local first and falls back to TinyFish only when local fails (including local DNS lookup failure) or returns whitespace-only content; invalid/non-http(s)/credential/localhost/literal-private URLs are statically rejected before anything is sent, and hostnames that resolve to non-public addresses locally are rejected by local safety without fallback; without a key it behaves like `local`. `tinyfish` requires `agent.webfetch.api_key` (use `${TINYFISH_API_KEY}` interpolation) and still runs the static URL check before sending. `auto`/`tinyfish` do not send localhost/private literal/credential/invalid URLs to TinyFish. The key is sent as `X-API-Key` to `POST https://api.fetch.tinyfish.ai` with `urls: [url]`, `format: 'markdown'` and `per_url_timeout_ms`. `web_fetch` accepts `maxChars` 500–6000 (default 4000) and `focus` (≤200 chars; deterministic token matching keeps matching paragraphs, Markdown heading sections and table rows in document order, falling back to truncated body text when nothing matches); with `focus`, up to 12000 characters of source are fetched before filtering. Changes saved in the settings page take effect on the next call/run; manual edits to `config/ayaka.yaml` require restarting the service.

### `downloads`, `local`, `playback`, `tools`

```yaml
downloads:
  dir: ~/Music/ayaka
  template: "{platform}/{artist}/{title}"
  concurrency: 2
  format: mp3
  quality: 320K

local:
  dirs: []                # indexed in place; not copied
  lyrics_batch:
    concurrency: 2

playback:
  prefetch_next: true
  cache_ttl_ms: 600000
  mpv_path: mpv
  mpv_ao: null            # "null" for machines without an audio device
  mpv_socket: null        # null = data_dir/mpv.sock

tools:
  yt_dlp: yt-dlp
  ffmpeg: ffmpeg
```

`downloads.template` is sanitised per component; do not use absolute paths. `local.dirs` supports multiple directories. `playback.cache_ttl_ms` must stay below signed-URL lifetimes (platform CDN URLs typically expire in ~20 minutes). `playback.prefetch_next` can be disabled on sources with aggressive rate limits.

### `desktop_lyrics`

```yaml
desktop_lyrics:
  enabled: false
  mode: bilingual          # bilingual | original | translation
  base_theme: default-dark
  font_size: 32
  secondary_font_size: 0   # 0 = 0.7 × main size
  heartbeat_ms: 30000
```

The server writes a font-size overlay into the waylyrics theme directory and pushes lyric lines over D-Bus. It does not replace waylyrics' native colours. Requires `deploy/waylyrics/install.sh` and the `ayaka-waylyrics.service`.

### `lyrics`

```yaml
lyrics:
  match:
    identity: llm          # llm | tags
    llm_timeout_ms: 20000
    negative_ttl_hours: 24
    max_candidates: 12
    budget_ms: 8000
    llm_rank_budget_ms: 8000
  translate:
    mode: fast             # fast | quality
    model: ""              # empty = ai.model
    temperature: 0.3
    max_lines_per_request: 50
    concurrency: 2
  lrcapi:
    enabled: true
    base_url: http://127.0.0.1:28883
    auth: ${AYAKA_LRCAPI_AUTH:-}
    timeout_ms: 6000
  lrclib:
    enabled: true
    base_url: https://lrclib.net
    timeout_ms: 10000
  cover:
    enrich: true
  align:
    enabled: false
    model: medium          # tiny | base | small | medium | large-v3 | ...
    device: auto           # auto | cpu | cuda
    compute_type: int8
    language: auto
    beam_size: 1
    separate: auto         # off | auto | always
    demucs_model: htdemucs
    vad: false
    python: ${AYAKA_WHISPER_PYTHON}
```

- `identity: tags` disables the LLM identity plan and trusts clean metadata/tags.
- `translate.mode: fast` disables model thinking and splits into chunks; `quality` keeps thinking enabled but is much slower.
- `lrcapi` is optional; when absent it is skipped.
- `align` requires the Python sidecar dependencies (`server/whisper/requirements-whisper.txt`). `device: auto` prefers CUDA and falls back to CPU int8.

### `audio`

The optional Essentia/Discogs-EffNet audio-profiling sidecar is **not included** in this public build. `analyze_track` degrades to metadata-only when the script is absent. Whisper lyric alignment under `server/whisper/` is included separately and uses MIT-licensed Python packages.

### `sources`

Plugin-private configuration:

```yaml
sources:
  rss:
    allow_private_hosts: false
  radio-browser:
    base_url: https://de1.api.radio-browser.info
    timeout_ms: 10000
```

Each plugin validates its own section in `configure()`. Invalid config makes the host skip that plugin and record a load error; it does not stop the server. Values may use YAML anchors. Changes require a restart.

## Settings page

The settings page is generated from `server/settings.yaml` (groups → sections → fields). Flat keys are YAML dot paths (`downloads.dir`, `lyrics.translate.mode`). The catalog only describes presentation and options; runtime validation remains with zod and each plugin.

- Submitting an empty string removes the YAML override (it does not set `""`).
- Only dirty fields are submitted, so untouched secrets are preserved.
- A configured secret shows a "configured" badge; values are never echoed.
- `sources` is hidden; edit YAML for cookies/API base URLs.

## Docker

`docker-compose.yml` defines:

| Service | Bind | Optional |
| --- | --- | --- |
| `redis` | `127.0.0.1:6379` | yes (falls back to in-process queues) |
| `lrcapi` | `127.0.0.1:28883` | yes (extra lyric source) |

Start only what you need:

```bash
docker compose up -d redis lrcapi
```

All published ports are loopback-only.

## Reload semantics

| Change | Action |
| --- | --- |
| settings page | immediate |
| `config/ayaka.yaml` manual edit | restart |
| `sources.*` | restart |
| Markdown skills/taste files | re-read per agent turn |
| `local.dirs` | restart, then run a manual scan |

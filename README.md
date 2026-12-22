# Ayaka Music Pipe

English | [简体中文](README.zh-CN.md)

A local-first music aggregator for **Linux**: one search box across pluggable sources, an mpv-backed player, playlists, downloads, synchronized lyrics and an optional AI assistant.

The backend is a Fastify service that serves a React single-page app and talks to `mpv` over JSON IPC. Everything runs on your machine and listens on `127.0.0.1` only. It is designed as a personal, self-hosted tool, not a service to expose to the internet.

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)
![Platform: Linux](https://img.shields.io/badge/platform-Linux-blue)

> **Platform:** Linux only. Tested on Ubuntu 22.04 (X11; Wayland mostly works). It uses `mpv`, MPRIS, systemd user services and optionally Waylyrics; macOS and Windows are not supported.

## Features

- **Multi-source search** — fan-out to enabled plugins with per-source deadlines, deduplication, version filtering and optional LLM judges.
- **Playback** — mpv engine with repeat-all / repeat-one / shuffle, next-track prefetch, source-address caching, failure rollback and a broken-track breaker.
- **Library** — playlists, history, likes, a local music index (files stay where they are) and a download manager built on `yt-dlp` + `ffmpeg`.
- **Lyrics** — original / translation / romanisation tracks, cross-source matching, AI translation, manual offset, optional Whisper alignment and an AMLL-powered lyric panel.
- **AI assistant** — optional OpenAI-compatible chat agent (Vercel AI SDK `ToolLoopAgent`) with music search, library, subscription and playlist tools, Markdown skills, approval for write actions and a run-trace viewer.
- **Subscriptions** — poll artist/channel/RSS updates and play the newest music in one click.
- **Desktop integration** — MPRIS media controls, GNOME media card, systemd user service, `ayaka-music` CLI and a Chrome `--app` window.
- **Plugin SDK** — typed protocol, zod schemas, definition-time validation, contract helpers and a public MIT package under [`packages/plugin-sdk`](packages/plugin-sdk).

## Architecture at a glance

```mermaid
flowchart LR
  UI["React SPA<br/>web/"] -->|REST + WebSocket| API["Fastify server<br/>server/"]
  API --> HOST["Plugin host"]
  HOST --> RSS["RSS plugin"]
  HOST --> RADIO["Radio Browser plugin"]
  HOST -.-> EXT["optional third-party plugins"]
  API --> QUEUE["Playback queue<br/>PlaybackService"]
  QUEUE --> MPV["mpv<br/>JSON IPC"]
  API --> DB[("SQLite<br/>library / lyrics / agent")]
  API --> DL["Downloader<br/>yt-dlp + ffmpeg"]
  API --> LLM["OpenAI-compatible LLM<br/>(optional)"]
  API --> TASKS["BullMQ / in-process<br/>task queues"]
```

The server owns all state. The browser is a thin client: playback, queue, downloads, lyrics and agent events are pushed over `/ws`, so multiple tabs stay in sync. Every plugin call is wrapped with a timeout and an `AbortSignal`; one broken source cannot take down the rest.

More detail: [docs/architecture.md](docs/architecture.md).

## Requirements

| Requirement | Version | Needed for |
| --- | --- | --- |
| Linux | X11 or Wayland | desktop integration / MPRIS |
| Node.js | **22.12+** | server, web build, tests |
| pnpm | **10.x** | workspace install/scripts |
| mpv | 0.34+ | playback |
| yt-dlp | recent | downloading video/audio sources |
| ffmpeg | 4.x+ | download post-processing, audio previews |
| Docker + Compose | optional | Redis task queues, LrcApi lyrics container |
| Python 3.10+ | optional | Whisper lyric alignment |

A desktop session is required for MPRIS/desktop lyrics, but the web app and API work headlessly. Without an audio device, set `playback.mpv_ao: "null"`.

## Quick start

```bash
git clone https://github.com/fyerfyer/ayaka-music.git
cd ayaka-music

pnpm install

# optional: Redis task queues + LrcApi lyrics container
docker compose up -d redis lrcapi

pnpm dev            # http://127.0.0.1:8741
```

Production build and desktop service:

```bash
pnpm build
pnpm start

# or install a user-level systemd service + desktop entry
bash deploy/desktop/install.sh
ayaka-music status
ayaka-music open
```

## Configuration

- Runtime YAML: `config/ayaka.yaml` (git-ignored, mode `0600`).
- Full template: `config/ayaka.example.yaml`.
- Data: `data/` (SQLite, logs, caches, mpv socket).
- Downloads: `~/Music/ayaka` by default.
- Settings UI writes the same YAML; manual edits require a restart.

See [docs/configuration.md](docs/configuration.md).

## Plugins

The public build ships two working plugins:

- `plugins/rss` — RSS/Atom podcast subscriptions and direct audio enclosures.
- `plugins/radio-browser` — public internet radio via radio-browser.info.

Plugins are loaded from `plugins.packages` in `config/ayaka.yaml`:

```yaml
plugins:
  packages:
    - "@ayaka-music-pipe/plugin-rss"
    - "@ayaka-music-pipe/plugin-radio-browser"
```

Additional plugins can be installed as npm packages and added to the same list, or dropped into `config/plugins/`. The public repository does not bundle integrations for services whose terms are ambiguous; see [Legal](#legal).

The SDK is published as [`@ayaka-music-pipe/plugin-sdk`](https://www.npmjs.com/package/@ayaka-music-pipe/plugin-sdk) (MIT):

```bash
pnpm add @ayaka-music-pipe/plugin-sdk
```

```ts
import { definePlugin } from '@ayaka-music-pipe/plugin-sdk';

export default definePlugin({
  manifest: { platform: 'example', version: '0.1.0', supportedSearchType: ['music'] },
  async search() {
    return { isEnd: true, data: [] };
  },
});
```

Read [docs/plugin-sdk.md](docs/plugin-sdk.md).

## Agent extension

The assistant is optional and requires an OpenAI-compatible endpoint (`ai.base_url`, `ai.api_key`, `ai.model`). Tools are registered in `server/src/core/agent/tools/registry.ts`; multi-step behaviour and domain knowledge live in Markdown skills under `assets/skills/<name>/SKILL.md` (override with `config/skills/`). The system prompt is `assets/prompts/system.md`.

The framework-agnostic tool/approval/context/skill primitives live in [`packages/agent-kit`](packages/agent-kit) (MIT) and are published as [`@ayaka-music-pipe/agent-kit`](https://www.npmjs.com/package/@ayaka-music-pipe/agent-kit). This includes `ToolSpec`/`ToolRunner`, generic result caches, paging/concurrency helpers and text truncation utilities. The server adapts them to AI SDK `ToolLoopAgent`; custom runtimes can reuse them without depending on `ai`.

Write actions ask for approval by default (`agent.require_approval`). Tool calls, token usage and timings are stored in SQLite and visible in the run-trace drawer. See [docs/agent-extension.md](docs/agent-extension.md).

## Security and privacy

- The server binds to loopback only. It has no authentication; do not expose it to a LAN or the internet.
- Plugins are ordinary JavaScript with full server privileges. Install only plugins you trust.
- LLM, web search and external metadata providers receive the queries/metadata needed for the feature you enable. Keep keys in `config/ayaka.yaml` or `.env`; do not commit them.
- Local SQLite, downloads, lyrics and logs stay on your disk.

## Legal

This project is not affiliated with any music platform. It uses public endpoints and does not bypass DRM or paid access. You are responsible for complying with each platform's terms and copyright law, and for downloading only content you are allowed to keep. Third-party plugins are your responsibility.

## Third-party components

The public build uses these open-source components and public services. Each keeps its own license; this section is attribution, not a change of license.

| Component | License | Role |
| --- | --- | --- |
| [Apple Music-like Lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics) | AGPL-3.0-only | lyric panel (`@applemusic-like-lyrics/core` / `react`) |
| [PixiJS](https://pixijs.com/) | MIT | rendering used by AMLL |
| [mpv](https://mpv.io/) | GPL-2.0+ / LGPL-2.1+ (build-dependent) | playback engine |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense | downloads and page resolution |
| [FFmpeg](https://ffmpeg.org/) | LGPL-2.1+ / GPL-2.0+ (build-dependent) | download post-processing and audio |
| [Fastify](https://fastify.dev/) | MIT | HTTP server |
| [React](https://react.dev/), [Mantine](https://mantine.dev/), [TanStack Query](https://tanstack.com/query), [TanStack Virtual](https://tanstack.com/virtual), [zustand](https://zustand-demo.pmnd.rs/), [Tabler Icons](https://tabler.io/icons) | MIT | web UI |
| [Vercel AI SDK](https://sdk.vercel.ai/) | Apache-2.0 | LLM gateway and agent runtime |
| [assistant-ui](https://www.assistant-ui.com/), [react-markdown](https://github.com/remarkjs/react-markdown), [remark-gfm](https://github.com/remarkjs/remark-gfm) | MIT | Agent chat UI and Markdown |
| [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | MIT | local SQLite |
| [BullMQ](https://bullmq.io/), [ioredis](https://github.com/redis/ioredis) | MIT | optional Redis task queues |
| [zod](https://zod.dev/) | MIT | runtime validation |
| [pino](https://getpino.io/) | MIT | logging |
| [yaml](https://eemeli.org/yaml/) | ISC | config read/write |
| [music-metadata](https://github.com/Borewit/music-metadata) | MIT | local audio tags |
| [opencc-js](https://github.com/nk2028/opencc-js) | MIT / Apache-2.0 | Chinese variant folding |
| [@jellybrick/mpris-service](https://github.com/jellybrick/mpris-service), [@jellybrick/dbus-next](https://github.com/jellybrick/dbus-next) | MIT | MPRIS and D-Bus |
| [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) | MIT | RSS/Atom parsing |
| [Radio Browser](https://www.radio-browser.info/) | public API | internet radio plugin |
| [LRCLIB](https://lrclib.net/), [LrcApi](https://github.com/HisAtri/LrcApi) | public API / GPL-3.0 (optional container) | lyrics fallback |
| [waylyrics](https://github.com/waylyrics/waylyrics), [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [lyric-align](https://pypi.org/project/lyric-align/) | MIT | optional desktop lyrics and alignment |
| [MusicFree](https://github.com/maotoumao/MusicFree) | AGPL-3.0 / GPL-3.0 | plugin protocol naming inspiration; no MusicFree code is redistributed |

The optional Essentia / Discogs-EffNet audio-profile sidecar is **not included** in this public build (Essentia is AGPL-3.0; the model is CC BY-NC-SA 4.0). The optional Redis and LrcApi containers are separate processes with their own licenses.

## License

**AGPL-3.0-only** — see [LICENSE](LICENSE). The plugin SDK and agent kit are MIT; using them does not change the host application's AGPL terms.

## Credits

Built with [mpv](https://mpv.io/), [Fastify](https://fastify.dev/), [React](https://react.dev/), [Mantine](https://mantine.dev/), [Vercel AI SDK](https://sdk.vercel.ai/), [assistant-ui](https://www.assistant-ui.com/), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/) and [waylyrics](https://github.com/waylyrics/waylyrics). The plugin protocol naming is inspired by [MusicFree](https://github.com/maotoumao/MusicFree).

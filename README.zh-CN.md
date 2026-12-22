# Ayaka Music Pipe

[English](README.md) | 简体中文

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)
![Platform: Linux](https://img.shields.io/badge/platform-Linux-blue)

Ayaka Music Pipe 是一个**面向 Linux** 的本地优先音乐聚合工具：统一搜索多个音源、mpv 播放、歌单/历史/本地曲库、下载、三轨歌词与 AI 补翻/对齐，以及可选的 AI 助手。

后端是 Fastify 服务，托管 React 单页应用，并通过 JSON IPC 控制 `mpv`。所有数据都在本机，服务只监听 `127.0.0.1`，无账号、无遥测，设计为个人自托管工具，不要暴露到公网。

> **平台：仅 Linux**。在 Ubuntu 22.04（X11；Wayland 基本可用）上测试；依赖 `mpv`、MPRIS、systemd 用户服务，可选 Waylyrics。不支持 macOS / Windows。

## 功能

- **多源搜索**：按插件扇出，单源超时、去重、版本过滤、可选 LLM 裁判。
- **播放**：mpv 引擎，列表循环/单曲循环/随机、下一首预取、播放地址缓存、失败回滚与坏歌熔断。
- **曲库**：歌单、历史、喜欢/不喜欢、本地音乐索引（文件原地保留）、基于 `yt-dlp` + `ffmpeg` 的下载管理。
- **歌词**：原文/译文/罗马音三轨、跨源匹配、AI 补翻、手动偏移、可选 Whisper 对齐，以及 AMLL 歌词面板。
- **AI 助手**：可选 OpenAI 兼容端点（Vercel AI SDK `ToolLoopAgent`），支持找歌、个人库、订阅、歌单等工具，Markdown Skills，写操作审批和运行 trace。
- **订阅**：轮询歌手/频道/RSS 更新，一键播放最新内容。
- **桌面集成**：MPRIS 媒体卡/媒体键、systemd 用户服务、`ayaka-music` CLI、Chrome `--app` 窗口。
- **插件 SDK**：类型、zod schema、定义期校验、契约测试辅助，MIT 协议见 [`packages/plugin-sdk`](packages/plugin-sdk)。

## 架构概览

```mermaid
flowchart LR
  UI["React SPA<br/>web/"] -->|REST + WebSocket| API["Fastify server<br/>server/"]
  API --> HOST["插件宿主"]
  HOST --> RSS["RSS 插件"]
  HOST --> RADIO["Radio Browser 插件"]
  HOST -.-> EXT["可选第三方插件"]
  API --> QUEUE["播放队列<br/>PlaybackService"]
  QUEUE --> MPV["mpv<br/>JSON IPC"]
  API --> DB[("SQLite<br/>曲库 / 歌词 / Agent")]
  API --> DL["下载器<br/>yt-dlp + ffmpeg"]
  API --> LLM["OpenAI 兼容 LLM<br/>（可选）"]
  API --> TASKS["BullMQ / 进程内<br/>任务队列"]
```

服务端持有全部状态；浏览器只是瘦客户端。播放、队列、下载、歌词和 Agent 事件通过 `/ws` 推送，多标签页保持同步。所有插件调用都有超时和 `AbortSignal` 隔离，单个插件故障不会拖垮整体。更多细节见 [docs/architecture.md](docs/architecture.md)。

## 环境要求

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| Linux | X11 / Wayland | 桌面集成 / MPRIS |
| Node.js | **22.12+** | 后端、前端构建、测试 |
| pnpm | **10.x** | workspace 安装/脚本 |
| mpv | 0.34+ | 播放 |
| yt-dlp | 较新版本 | 下载视频/音频源 |
| ffmpeg | 4.x+ | 下载后处理、音频预览 |
| Docker + Compose | 可选 | Redis 任务队列、LrcApi 歌词容器 |
| Python 3.10+ | 可选 | Whisper 歌词对齐 |

MPRIS/桌面歌词需要桌面会话；Web/API 可以无头运行。没有音频设备时把 `playback.mpv_ao` 设为 `"null"`。

## 快速开始

```bash
git clone https://github.com/fyerfyer/ayaka-music.git
cd ayaka-music

pnpm install

# 可选：Redis 任务队列 + LrcApi 歌词容器
docker compose up -d redis lrcapi

pnpm dev            # http://127.0.0.1:8741
```

生产运行 / 桌面服务：

```bash
pnpm build
pnpm start

# 或安装用户级 systemd 服务 + 桌面入口
bash deploy/desktop/install.sh
ayaka-music status
ayaka-music open
```

## 配置

- 运行时 YAML：`config/ayaka.yaml`（git-ignored，权限 `0600`）。
- 完整模板：`config/ayaka.example.yaml`。
- 数据：`data/`（SQLite、日志、缓存、mpv socket）。
- 下载目录：默认 `~/Music/ayaka`。
- 设置页直接写同一份 YAML；手工修改需重启。

详见 [docs/configuration.md](docs/configuration.md)。

## 插件

公开版自带两个可用插件：

- `plugins/rss`：RSS/Atom 播客订阅与音频 enclosure 直链。
- `plugins/radio-browser`：通过 radio-browser.info 播放公开网络电台。

插件在 `config/ayaka.yaml` 的 `plugins.packages` 中启用：

```yaml
plugins:
  packages:
    - "@ayaka-music-pipe/plugin-rss"
    - "@ayaka-music-pipe/plugin-radio-browser"
```

其它插件可安装为 npm 包后加入同一列表，或放到 `config/plugins/`。公开仓库不捆绑条款不明确的第三方音源；见下方「法律与免责声明」。

插件 SDK 已发布为 [`@ayaka-music-pipe/plugin-sdk`](https://www.npmjs.com/package/@ayaka-music-pipe/plugin-sdk)（MIT）：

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

详见 [docs/plugin-sdk.md](docs/plugin-sdk.md)。

## Agent 扩展

AI 助手可选，需要 OpenAI 兼容端点（`ai.base_url` / `ai.api_key` / `ai.model`）。工具在 `server/src/core/agent/tools/registry.ts` 注册；多步流程与领域知识放在 `assets/skills/<name>/SKILL.md` 的 Markdown Skills（可用 `config/skills/` 覆盖）；system prompt 在 `assets/prompts/system.md`。

框架无关的 ToolSpec / 执行器 / 结果缓存 / 分页与并发辅助件 / 文本截断 / 审批 / 上下文 / Skills 基础设施在 [`packages/agent-kit`](packages/agent-kit)（MIT），已发布为 [`@ayaka-music-pipe/agent-kit`](https://www.npmjs.com/package/@ayaka-music-pipe/agent-kit)。服务端把它适配到 AI SDK `ToolLoopAgent`，自定义 runtime 也可以复用这些能力，不依赖 `ai`。

写操作默认需要审批（`agent.require_approval`）。工具调用、token 用量和耗时落 SQLite，可在运行 trace 抽屉查看。详见 [docs/agent-extension.md](docs/agent-extension.md)。

## 安全与隐私

- 服务只绑回环地址，无鉴权；不要把端口暴露到局域网或公网。
- 插件是拥有完整服务端权限的 JavaScript；只安装可信插件。
- LLM、网页搜索和外部元数据服务会收到对应功能所需的查询/元数据；密钥只放 `config/ayaka.yaml` 或 `.env`，不要提交。
- SQLite、下载、歌词和日志都留在本机。

## 法律与免责声明

本项目与任何音乐平台无关联，只使用公开接口，不绕过 DRM 或付费访问。你需要自行遵守各平台服务条款与版权法，只下载你有权保留的内容。第三方插件由使用者自行负责。

## 第三方组件

公开构建使用以下开源组件和公开服务，各自遵循其许可证。这里只做声明，不改变本项目 AGPL-3.0-only 的许可。

| 组件 | 许可证 | 用途 |
| --- | --- | --- |
| [Apple Music-like Lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics) | AGPL-3.0-only | 歌词面板（`@applemusic-like-lyrics/core` / `react`） |
| [PixiJS](https://pixijs.com/) | MIT | AMLL 使用的渲染库 |
| [mpv](https://mpv.io/) | GPL-2.0+ / LGPL-2.1+（取决于构建） | 播放引擎 |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense | 下载与页面解析 |
| [FFmpeg](https://ffmpeg.org/) | LGPL-2.1+ / GPL-2.0+（取决于构建） | 下载后处理与音频 |
| [Fastify](https://fastify.dev/) | MIT | HTTP 服务 |
| [React](https://react.dev/)、[Mantine](https://mantine.dev/)、[TanStack Query](https://tanstack.com/query)、[TanStack Virtual](https://tanstack.com/virtual)、[zustand](https://zustand-demo.pmnd.rs/)、[Tabler Icons](https://tabler.io/icons) | MIT | Web UI |
| [Vercel AI SDK](https://sdk.vercel.ai/) | Apache-2.0 | LLM 网关与 Agent runtime |
| [assistant-ui](https://www.assistant-ui.com/)、[react-markdown](https://github.com/remarkjs/react-markdown)、[remark-gfm](https://github.com/remarkjs/remark-gfm) | MIT | Agent 聊天 UI 与 Markdown |
| [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | MIT | 本地 SQLite |
| [BullMQ](https://bullmq.io/)、[ioredis](https://github.com/redis/ioredis) | MIT | 可选 Redis 任务队列 |
| [zod](https://zod.dev/) | MIT | 运行时校验 |
| [pino](https://getpino.io/) | MIT | 日志 |
| [yaml](https://eemeli.org/yaml/) | ISC | 配置读写 |
| [music-metadata](https://github.com/Borewit/music-metadata) | MIT | 本地音频标签 |
| [opencc-js](https://github.com/nk2028/opencc-js) | MIT / Apache-2.0 | 繁简/异体字折叠 |
| [@jellybrick/mpris-service](https://github.com/jellybrick/mpris-service)、[@jellybrick/dbus-next](https://github.com/jellybrick/dbus-next) | MIT | MPRIS 与 D-Bus |
| [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) | MIT | RSS/Atom 解析 |
| [Radio Browser](https://www.radio-browser.info/) | 公开 API | 网络电台插件 |
| [LRCLIB](https://lrclib.net/)、[LrcApi](https://github.com/HisAtri/LrcApi) | 公开 API / GPL-3.0（可选容器） | 歌词兜底 |
| [waylyrics](https://github.com/waylyrics/waylyrics)、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)、[lyric-align](https://pypi.org/project/lyric-align/) | MIT | 可选桌面歌词与对齐 |
| [MusicFree](https://github.com/maotoumao/MusicFree) | AGPL-3.0 / GPL-3.0 | 插件协议命名参考；不重分发 MusicFree 代码 |

可选的 Essentia / Discogs-EffNet 音频画像侧车**不包含在公开构建中**（Essentia 为 AGPL-3.0，模型为 CC BY-NC-SA 4.0）。可选的 Redis、LrcApi 容器是独立进程，遵循各自镜像的许可证。

## 许可证

**AGPL-3.0-only**，见 [LICENSE](LICENSE)。插件 SDK 与 agent-kit 为 MIT；使用它们不会改变宿主应用的 AGPL 条款。

## 致谢

基于 [mpv](https://mpv.io/)、[Fastify](https://fastify.dev/)、[React](https://react.dev/)、[Mantine](https://mantine.dev/)、[Vercel AI SDK](https://sdk.vercel.ai/)、[assistant-ui](https://www.assistant-ui.com/)、[yt-dlp](https://github.com/yt-dlp/yt-dlp)、[FFmpeg](https://ffmpeg.org/) 和 [waylyrics](https://github.com/waylyrics/waylyrics)。插件协议命名参考 [MusicFree](https://github.com/maotoumao/MusicFree)。

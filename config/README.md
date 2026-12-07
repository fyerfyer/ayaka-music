# 配置

`config/ayaka.yaml` 是本机唯一运行时配置源（已 gitignore，可写真实密钥）；`config/ayaka.example.yaml` 是完整参考模板。设置页显示哪些字段、怎么分组/控件/选项由 `server/settings.yaml` 描述（flat key = YAML 点路径），它不参与运行时校验。

## 规则

- 运行时有效配置 = 代码内置默认值 + `ayaka.yaml` 稀疏覆盖。
- 服务无鉴权，`app.host` 只接受 `127.0.0.1` / `::1` / `localhost`；`0.0.0.0` 会被配置校验拒绝。
- 所有键都可省略；设置页保存时只写改过的键，值等于默认值时删除覆盖。
- 手工修改 `ayaka.yaml` 后需重启；设置页保存即时生效。
- 设置页保存前会重读文件，只改目标路径，不会覆盖你手改的其他内容。
- 文件权限固定为 `0600`（可能含 API key / cookie）。

## 环境变量插值

环境变量只用于值内插值，不再逐项覆盖配置：

```yaml
ai:
  api_key: ${OPENAI_API_KEY}
```

支持：

| 语法 | 行为 |
|---|---|
| `${VAR}` | 未设置时为空串 |
| `${VAR:-default}` | 未设置或为空串时用 `default` |
| `${VAR-default}` | 仅未设置时用 `default` |
| `${VAR:?message}` | 未设置或为空串时报错 |
| `${VAR?message}` | 未设置时报错 |
| `$$` | 转义为字面量 `$` |

`default/message` 内不支持嵌套 `${}`。`AYAKA_CONFIG`、`AYAKA_LOG_PRETTY`、`AYAKA_MIGRATIONS_DIR` 仍是启动/开发变量，不参与配置覆盖。

## 路径默认

本项目默认把运行时文件留在仓库目录内，备份/迁移直接复制仓库即可：

| 路径 | 默认值 | 内容 |
|---|---|---|
| 配置目录 | `config/` | `ayaka.yaml`、`plugins/`、`skills/`、`taste/`（个人品味档案） |
| 数据目录 | `data/` | SQLite、日志、缓存、模型、mpv socket |
| 下载目录 | `~/Music/ayaka` | 下载的音频文件（保持用户音乐目录，不跟随仓库） |

`data_dir` / `config_dir` / `plugins.dir` 都可用相对路径覆盖；相对路径按 `config/ayaka.yaml` 所在目录解析。`data/` 已加入 `.gitignore`。

## 首次启动

- `config/ayaka.yaml` 不存在时只生成注释头；所有键省略即用代码默认值。
- 不导入旧 `.env` / SQLite settings。需要环境变量密钥时，从 `ayaka.example.yaml` 复制对应 `${VAR}` 占位，或在设置页直接填字面量。
- migration v8 已删除遗留 `settings` 表；运行时配置只来自 YAML。

## 插件

- `plugins.packages`：npm 包名或 `file://` URL，启动时按顺序动态 import；支持 `export default`、命名插件导出与 CJS `module.exports`。单个包失败只记 `loadErrors`，不会中断启动。
- `plugins.dir`：用户插件目录（默认 `config/plugins`），支持 `.mjs` / `.cjs`；`.js` 按仓库/目录的 package 类型解析，CJS 建议用 `.cjs`。同名平台后加载的覆盖先加载的。
- 插件私有配置写在 `sources.<platform>`，字段由插件 `manifest.configSchema` 或插件 README 决定；修改后需重启。
- 公开模板只列 `@ayaka-music-pipe/plugin-rss` 与 `@ayaka-music-pipe/plugin-radio-browser`；需要其它音源时把对应包名加入 `plugins.packages` 并安装。

## 搜索

- `search.filter_versions`（默认 true）：隐藏伴奏/纯音乐/器乐改编/卡拉OK/教学/鼓谱；查询里明确写「伴奏 / 纯音乐 / 钢琴版 / 翻唱 / Live」时自动放行对应版本。
- `search.judge`：听书/广播剧等 spoken-word 语义裁判（可选，默认 `off`）；`mode: off|budget|sync`，`base_url` 留空时不调用外部裁判。
- `search.version_filter`：规则层没识别出来的版本噪音，再用 Jev 判一轮；只判 Top `max_items`，`budget_ms` 到点返回已完成块，失败/超时放过。
- 两个裁判共用 `search.judge.api_key/base_url/model`；未配置 key 或 `base_url` 时自动回退纯规则。

## 发现与品味档案

- `agent.taste.dirs`：内置模板 `../assets/taste` + 个人 `config/taste`；同名 `profile.md` / `artists.md` / `scenes.md` / `voices.md` 覆盖。个人名单只放 `config/taste`，修改后每轮自动重读，不需要重启。
- `agent.taste.exploration_ratio`：发现型推荐的探索位比例（0–1，默认 0.25）。
- `agent.taste.max_per_artist`：同一批推荐单艺人最多几首（默认 2）。
- `agent.taste.feedback_enabled`：记录 play/complete/skip 与显式点赞/踩（`POST /api/feedback`）；数据只进本地 SQLite。
- 发现流程由 `discovery` Skill + `collect_tracks` 工具驱动；旧的 `recommend.*` 配置与 `core/recommend` 已删除。
- `subscriptions.*`：订阅轮询开关/间隔、首次 bootstrap 条数、单次拉取上限、保留天数；`subscriptions.discovery.*` 控制发现查询/预览/Jev 预算。
- migration v20 删除 `recommendation_runs/items`；`interaction_events` / `track_feedback` 保留给品味画像。

## 歌词

- `lyrics.lrcapi`：自托管 LrcApi（docker compose 的 lrcapi 服务，默认 `http://127.0.0.1:28883`）；`auth` 对应容器 `API_AUTH`。
- `lyrics.lrclib`：官方 `https://lrclib.net`（可换自建实例）；`api.lrclib.net` 已失效。
- `ai.base_url` 推荐官方 `https://api.deepseek.com` + `deepseek-flash`；中转站延迟高（实测 20s+）会让歌词身份抽取超时，先查端点再调 prompt。
- `lyrics.match.identity`：`llm|tags`；`llm`（默认，所有曲目）从标题/tags 抽原曲名/原唱/中日英别名（失败本次不跑外部源，不回退规则），`tags` 是全局 opt-out，只信干净元数据/tags、不调用 LLM。
- `lyrics.match.llm_timeout_ms`：身份抽取超时（默认 20s）；`max_candidates` 控制排序后最多加载多少候选歌词，`budget_ms` 是 LrcApi/LRCLIB/跨源搜词 fan-out 总预算。
- `lyrics.match.max_candidates` / `lyrics.match.llm_rank_budget_ms`：候选去重后按 provider 轮转送入统一 LLM 排序，控制候选窗口与超时。规则评分只做硬过滤/展示；LLM 失败/超时本次不自动选择，保留现有歌词。候选弹窗与自动匹配共用同一套排序。
- `lyrics.cross_source.enabled`：用同一份 identity 去其它声明 `lyricsSource` 的插件跨源搜词；是否选择某来源（译文/版本）由 LLM 排序判断。
- `lyrics.cover.enrich`：缺封面时按平台精确 ID 补全并写回曲目库；不覆盖已有封面。
- 获取顺序：当前平台插件（direct）→ LLM/tags identity → LrcApi/LRCLIB 并行 + 跨源搜词并行 → `match/engine` 去重/候选窗口/统一 LLM 排序（规则分只做硬过滤和展示兜底）；短/泛标题必须有艺人佐证，纯文本可用 Whisper 自动对齐生成时间轴。

## 密钥

设置页不回显密钥。`GET /api/settings` 对 secret 字段返回空值，并通过 `secretMeta` 告诉前端“已配置/来自哪个环境变量”。只提交改过的字段即可避免误清空。设置页保存后输入框会清空，字段下的「已配置」徽标表示已落盘；已配置且输入为空时提供「清除本地值」删除 YAML 覆盖。

- 输入框留空并保存 = 删除该 YAML 覆盖（包括 `${ENV}` 引用）；要恢复环境变量引用，请手工在 `ayaka.yaml` 写回 `${VAR}`。
- 设置页保存的是字面量；值里的 `${...}` / `$` 会被转义，不会被当成插值。

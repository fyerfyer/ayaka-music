import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;
export const JUDGE_MODES = ['off', 'budget', 'sync'] as const;
export const DESKTOP_LYRICS_MODES = ['bilingual', 'original', 'translation'] as const;
export const ALIGN_MODELS = ['tiny', 'base', 'small', 'medium', 'large-v3', 'large-v3-turbo'] as const;
export const ALIGN_DEVICES = ['auto', 'cpu', 'cuda'] as const;
export const ALIGN_SEPARATE_MODES = ['off', 'auto', 'always'] as const;
export const ALIGN_LANGUAGES = ['auto', 'ja', 'zh', 'en'] as const;
export const ALIGN_COMPUTE_TYPES = ['auto', 'int8', 'float32', 'int8_float32'] as const;
export const WEBSEARCH_PROVIDERS = ['tavily', 'tinyfish'] as const;
export const WEBFETCH_PROVIDERS = ['local', 'auto', 'tinyfish'] as const;
export const LYRICS_IDENTITY_MODES = ['llm', 'tags'] as const;
export const LRCAPI_DEFAULT_BASE = 'http://127.0.0.1:28883';
export const LRCLIB_DEFAULT_BASE = 'https://lrclib.net';
/** 服务无鉴权，只允许回环地址；非回环绑定在配置校验阶段直接拒绝。 */
export const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'] as const;

export function isLoopbackHost(host: string): boolean {
  return (LOOPBACK_HOSTS as readonly string[]).includes(host.trim());
}

/** server/src/config 与 server/dist/config 向上三层都是仓库根。 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** 本项目是私用仓库形态：配置与运行时数据默认跟随仓库目录，便于备份/迁移。 */
const defaultConfigDir = path.join(repoRoot, 'config');
const defaultDataDir = path.join(repoRoot, 'data');
/** 下载目录保持用户音乐目录，不跟随仓库。 */
const defaultDownloadDir = path.join(os.homedir(), 'Music', 'ayaka');

const boolish = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const appSchema = z
  .strictObject({
    host: z
      .string()
      .trim()
      .min(1)
      .refine(isLoopbackHost, `只允许回环地址（${LOOPBACK_HOSTS.join(' / ')}）；服务无鉴权，不能绑定 0.0.0.0`)
      .default('127.0.0.1'),
    port: int(1, 65535).default(8741),
    log_level: z.enum(LOG_LEVELS).default('info'),
    data_dir: z.string().min(1).default(defaultDataDir),
    config_dir: z.string().min(1).default(defaultConfigDir),
  })
  .prefault({});

const pluginsSchema = z
  .strictObject({
    /** 省略时由 app.config_dir/plugins 派生 */
    dir: z.string().min(1).optional(),
    /** npm 包名/文件 URL；按顺序动态 import，失败只记 loadErrors */
    packages: z.array(z.string().trim().min(1)).default([]),
    timeout_ms: int(1, 600_000).default(15_000),
    search_cache_ttl_ms: int(0, 86_400_000).default(300_000),
  })
  .prefault({});

const judgeSchema = z
  .strictObject({
    mode: z.enum(JUDGE_MODES).default('off'),
    max_items: int(1, 50).default(16),
    budget_ms: int(100, 60_000).default(4_000),
    /** Web 搜索结果要求更快：只给裁判短预算，Agent 仍用 budget_ms。 */
    web_budget_ms: int(100, 60_000).default(1_500),
    /** 播客结果天然是 spoken-word；默认不再跑音乐噪音裁判（规则层已过滤听书分类）。 */
    podcast: boolish.default(false),
    api_key: z.string().default(''),
    base_url: z.string().default(''),
    model: z.string().default('jev-1.14.0'),
    timeout_ms: int(1, 600_000).default(20_000),
  })
  .prefault({});

const versionFilterSchema = z
  .strictObject({
    /** 版本语义裁判（Jev 第二道）；只判规则保留后的 Top N。 */
    mode: z.enum(JUDGE_MODES).default('off'),
    max_items: int(1, 50).default(12),
    budget_ms: int(100, 60_000).default(2_500),
    web_budget_ms: int(100, 60_000).default(1_200),
  })
  .prefault({});

const taskQueueSchema = z
  .strictObject({
    /** BullMQ 公共任务队列；Redis 不可用时启动阶段回退到进程内队列。 */
    enabled: boolish.default(true),
    prefix: z.string().min(1).default('ayaka'),
    start_timeout_ms: int(100, 60_000).default(2_000),
    search_concurrency: int(1, 64).default(4),
    lyrics_concurrency: int(1, 64).default(1),
  })
  .prefault({});

const tasksSchema = z
  .strictObject({
    queue: taskQueueSchema,
  })
  .prefault({});

const searchSchema = z
  .strictObject({
    deadline_ms: int(500, 60_000).default(8_000),
    /** head 段单来源最大占比（多源时生效）。 */
    max_share: z.coerce.number().min(0.1).max(1).default(0.6),
    /** Web/Agent 默认 head 条数。 */
    default_limit: int(1, 100).default(30),
    /** 默认硬过滤伴奏/纯音乐/器乐改编/卡拉OK/教学/鼓谱；查询明确要这些版本时自动放行。 */
    filter_versions: boolish.default(true),
    /** 聚合结果缓存（Web profile，按查询/页/渠道/排序区分）；0=关闭。 */
    result_cache_ttl_ms: int(0, 3_600_000).default(120_000),
    judge: judgeSchema,
    version_filter: versionFilterSchema,
  })
  .prefault({});

const redisSchema = z
  .strictObject({
    url: z.string().min(1).default('redis://127.0.0.1:6379'),
  })
  .prefault({});

const contextSchema = z
  .strictObject({
    /** 0 = 自动（按模型硬窗口预留 15%/至少 16k；探测失败回退 128k）；与显式 budget 不同 */
    budget_tokens: z.coerce
      .number()
      .int()
      .nonnegative()
      .refine((v) => v === 0 || (v >= 2_000 && v <= 200_000), '必须是 0 或 2000-200000')
      .default(0),
    /** 0 = 自动读取 provider /models；只作模型硬上限（85%），不放大工作预算 */
    window_tokens: z.coerce
      .number()
      .int()
      .nonnegative()
      .refine((v) => v === 0 || (v >= 2_000 && v <= 2_000_000), '必须是 0 或 2000-2000000')
      .default(0),
  })
  .prefault({});

const skillsSchema = z
  .strictObject({
    /** 省略时由 repoRoot/assets/skills + app.config_dir/skills 派生 */
    dirs: z.array(z.string().min(1)).min(1).optional(),
  })
  .prefault({});

const webSearchSchema = z
  .strictObject({
    provider: z.enum(WEBSEARCH_PROVIDERS).default('tavily'),
    api_key: z.string().default(''),
  })
  .prefault({});

const webFetchSchema = z
  .strictObject({
    provider: z.enum(WEBFETCH_PROVIDERS).default('local'),
    api_key: z.string().default(''),
  })
  .prefault({});

/** 用户偏好：稳定、跨会话生效，由 prompt 注入；不是领域知识。 */
const preferencesSchema = z
  .strictObject({
    /** 术曲/ボカロ 只推荐人声翻唱（歌ってみた/翻唱），原曲仅作识别 */
    vocaloid_cover_only: boolish.default(false),
  })
  .prefault({});

const knowledgeSchema = z
  .strictObject({
    /** 外部 provider 总开关；本地实体卡片已由 assets/taste 取代。 */
    external: boolish.default(true),
    timeout_ms: int(500, 60_000).default(6_000),
    cache_ttl_hours: int(1, 24 * 365).default(168),
  })
  .prefault({});

const tasteSchema = z
  .strictObject({
    /** 省略时由 repoRoot/assets/taste + app.config_dir/taste 派生 */
    dirs: z.array(z.string().min(1)).min(1).optional(),
    /** 发现型推荐的默认探索比例（0–1） */
    exploration_ratio: z.coerce.number().min(0).max(1).default(0.25),
    /** 同一艺人最多几条 */
    max_per_artist: int(1, 10).default(2),
    /** 是否记录播放/点赞/踩等反馈，供自动画像使用 */
    feedback_enabled: boolish.default(true),
  })
  .prefault({});

const agentSchema = z
  .strictObject({
    max_steps: int(1, 50).default(50),
    require_approval: boolish.default(true),
    context: contextSchema,
    skills: skillsSchema,
    preferences: preferencesSchema,
    knowledge: knowledgeSchema,
    taste: tasteSchema,
    websearch: webSearchSchema,
    webfetch: webFetchSchema,
  })
  .prefault({});

const subscriptionsSchema = z
  .strictObject({
    enabled: boolish.default(true),
    poll_interval_min: int(5, 1440).default(30),
    bootstrap_limit: int(1, 100).default(20),
    fetch_limit: int(1, 200).default(50),
    retention_days: int(1, 3650).default(180),
    request_gap_ms: int(0, 10_000).default(1_200),
    discovery: z
      .strictObject({
        max_queries: int(1, 32).default(8),
        max_aliases: int(0, 32).default(8),
        max_keywords: int(0, 16).default(4),
        max_tags: int(0, 8).default(2),
        max_previews: int(0, 24).default(5),
        request_gap_ms: int(0, 10_000).default(800),
        deadline_ms: int(1_000, 120_000).default(25_000),
        alias_lookup: boolish.default(true),
        alias_lookup_timeout_ms: int(500, 15_000).default(6_000),
        max_provider_aliases: int(0, 8).default(2),
        max_episode_searches: int(0, 4).default(2),
        episode_limit: int(1, 30).default(20),
        llm: z
          .strictObject({
            /** 发现默认走 LLM；关掉后回退到 Phase 1 的规则召回/排序。 */
            enabled: boolish.default(true),
            /** 空 = 复用 ai.base_url；可指向本机 llama.cpp 的 OpenAI 兼容端点 */
            base_url: z.string().default(''),
            /** 空 = 复用 ai.api_key */
            api_key: z.string().default(''),
            /** 空 = 复用 ai.model */
            model: z.string().default(''),
            planner_timeout_ms: int(1_000, 30_000).default(8_000),
            ranker_timeout_ms: int(2_000, 60_000).default(15_000),
            max_candidates: int(4, 32).default(12),
            cache_ttl_ms: int(0, 86_400_000).default(600_000),
          })
          .prefault({}),
      })
      .prefault({}),
  })
  .prefault({});

const aiSchema = z
  .strictObject({
    base_url: z.string().default('https://api.deepseek.com/v1'),
    api_key: z.string().default(''),
    model: z.string().default('default'),
  })
  .prefault({});

const downloadsSchema = z
  .strictObject({
    dir: z.string().min(1).default(defaultDownloadDir),
    template: z.string().default('{platform}/{artist}/{title}'),
    concurrency: int(1, 16).default(2),
    format: z.union([z.string(), z.number()]).transform(String).default('mp3'),
    quality: z.union([z.string(), z.number()]).transform(String).default('320K'),
  })
  .prefault({});

const localSchema = z
  .strictObject({
    /** 原地索引的本地音乐根目录；空数组=未配置。 */
    dirs: z.array(z.string().min(1)).default([]),
    lyrics_batch: z
      .strictObject({
        concurrency: int(1, 8).default(2),
        /** 批量歌词是否允许跨源搜词；默认关，开启后强制串行降低风控概率 */
        cross_source: boolish.default(false),
      })
      .prefault({}),
  })
  .prefault({});

const desktopLyricsSchema = z
  .strictObject({
    enabled: boolish.default(false),
    mode: z.enum(DESKTOP_LYRICS_MODES).default('bilingual'),
    /** Waylyrics 基础主题文件名（不含 .css）；只追加字号覆盖，不改变原主题外观 */
    base_theme: z.string().trim().min(1).max(100).default('default-dark'),
    /** 主行字号（px）；译文/罗马音默认 0.7 倍 */
    font_size: int(18, 72).default(32),
    /** 0 = 自动取主字号的 0.7 倍 */
    secondary_font_size: int(0, 72).default(0),
    /** D-Bus name owner 不可用时的回退探测间隔；0 = 关闭 */
    heartbeat_ms: int(0, 3_600_000).default(30_000),
  })
  .prefault({});

const alignSchema = z
  .strictObject({
    enabled: boolish.default(false),
    model: z.enum(ALIGN_MODELS).default('medium'),
    device: z.enum(ALIGN_DEVICES).default('auto'),
    /** Pascal 显卡只支持 int8/float32；auto 在 CUDA 上选 int8 */
    compute_type: z.enum(ALIGN_COMPUTE_TYPES).default('int8'),
    language: z.enum(ALIGN_LANGUAGES).default('auto'),
    /** 1 = 快且实测匹配更好；5 = 更慢的高质量解码 */
    beam_size: int(1, 10).default(1),
    /** off=混音；auto=装了 Demucs 就用；always=缺 Demucs 直接报错 */
    separate: z.enum(ALIGN_SEPARATE_MODES).default('auto'),
    demucs_model: z.string().default('htdemucs'),
    /** 歌曲默认关 VAD（Silero 会把整首人声过滤掉，实测） */
    vad: boolish.default(false),
    /** 空串 = 自动探测 python3；可填绝对路径或命令名 */
    python: z.string().default(''),
  })
  .prefault({});

const lyricsMatchSchema = z
  .strictObject({
    /** llm = LLM 抽取原曲身份；tags = 只信干净元数据/tags（本地曲目） */
    identity: z.enum(LYRICS_IDENTITY_MODES).default('llm'),
    /** 身份抽取超时；失败/超时本次不跑外部歌词源（不再回退规则） */
    llm_timeout_ms: int(1_000, 60_000).default(20_000),
    /** 无歌词负缓存的有效期；0 = 永久（不推荐） */
    negative_ttl_hours: int(0, 8_760).default(24),
    /** 去重后按 provider 轮转送入 LLM 的候选上限；同时限制加载歌词的条数 */
    max_candidates: int(1, 16).default(12),
    /** LrcApi/LRCLIB/跨源搜词 fan-out 总预算；到点停止等待 */
    budget_ms: int(100, 60_000).default(8_000),
    /** 统一 LLM 候选排序超时；失败/超时本次不自动选择，保留现有歌词 */
    llm_rank_budget_ms: int(500, 30_000).default(8_000),
  })
  .prefault({});

const lyricsTranslateSchema = z
  .strictObject({
    /** fast = 关闭 thinking，典型 3–6 秒；quality = 开启 thinking，更稳但 20–50 秒 */
    mode: z.enum(['fast', 'quality']).default('fast'),
    /** 空串 = 复用 ai.model；可单独指定更强的翻译模型 */
    model: z.string().default(''),
    temperature: z.coerce.number().min(0).max(1).default(0.3),
    /** 单次请求最多翻译多少行；超长歌词按块翻译 */
    max_lines_per_request: int(10, 200).default(50),
    /** 并行翻译的块数；太高可能触发服务商限流 */
    concurrency: int(1, 4).default(2),
  })
  .prefault({});

const lrcapiSchema = z
  .strictObject({
    enabled: boolish.default(true),
    base_url: z.string().min(1).default(LRCAPI_DEFAULT_BASE),
    /** LrcApi --auth / API_AUTH；空串 = 无鉴权 */
    auth: z.string().default(''),
    timeout_ms: int(500, 60_000).default(6_000),
  })
  .prefault({});

const lrclibSchema = z
  .strictObject({
    enabled: boolish.default(true),
    /** 官方是 lrclib.net；支持自建实例（API 形状相同） */
    base_url: z.string().min(1).default(LRCLIB_DEFAULT_BASE),
    timeout_ms: int(500, 60_000).default(10_000),
  })
  .prefault({});

const crossSourceSchema = z
  .strictObject({
    enabled: boolish.default(true),
  })
  .prefault({});

const coverSchema = z
  .strictObject({
    /** 缺封面时按平台精确接口补全，并写回 tracks */
    enrich: boolish.default(true),
  })
  .prefault({});

const lyricsSchema = z
  .strictObject({
    match: lyricsMatchSchema,
    translate: lyricsTranslateSchema,
    align: alignSchema,
    lrcapi: lrcapiSchema,
    lrclib: lrclibSchema,
    cross_source: crossSourceSchema,
    cover: coverSchema,
  })
  .prefault({});

const audioAnalysisSchema = z
  .strictObject({
    /** Essentia + Discogs-EffNet；缺依赖时工具层降级，不影响元数据画像 */
    enabled: boolish.default(false),
    /** 空串 = python3 */
    python: z.string().default(''),
    /** 空串 = dataDir/models/discogs-effnet */
    model_dir: z.string().default(''),
  })
  .prefault({});

const audioSchema = z
  .strictObject({
    analysis: audioAnalysisSchema,
  })
  .prefault({});

const playbackSchema = z
  .strictObject({
    prefetch_next: boolish.default(true),
    cache_ttl_ms: int(0, 86_400_000).default(600_000),
    mpv_path: z.string().default('mpv'),
    mpv_ao: z.union([z.string(), z.null()]).default(null),
    /** null = app.data_dir/mpv.sock */
    mpv_socket: z.union([z.string().min(1), z.null()]).default(null),
  })
  .prefault({});

const toolsSchema = z
  .strictObject({
    yt_dlp: z.string().default('yt-dlp'),
    ffmpeg: z.string().default('ffmpeg'),
  })
  .prefault({});

/** 插件平台 → 任意字段；具体字段由各插件 configure() 自行校验。 */
const sourcesSchema = z.record(z.string(), z.record(z.string(), z.unknown())).prefault({});

export const parsedConfigSchema = z
  .strictObject({
    app: appSchema,
    redis: redisSchema,
    tasks: tasksSchema,
    plugins: pluginsSchema,
    search: searchSchema,
    subscriptions: subscriptionsSchema,
    agent: agentSchema,
    ai: aiSchema,
    downloads: downloadsSchema,
    local: localSchema,
    desktop_lyrics: desktopLyricsSchema,
    lyrics: lyricsSchema,
    audio: audioSchema,
    playback: playbackSchema,
    tools: toolsSchema,
    sources: sourcesSchema,
  })
  .prefault({});

export type ParsedConfig = z.output<typeof parsedConfigSchema>;
export type LogLevel = (typeof LOG_LEVELS)[number];

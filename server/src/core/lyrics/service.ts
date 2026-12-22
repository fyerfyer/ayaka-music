import fs from 'node:fs';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library, LyricAlignmentRow, LyricRow } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import type { SearchService } from '../search/sources/service.js';
import { getConfig } from '../../config/index.js';
import { errMessage, statusError } from '../errors.js';
import { emitEvent } from '../events.js';
import { getLogger } from '../logging.js';
import { normalizeText } from '../search/text/normalize.js';
import {
  extractCredits,
  isSyncedLrc,
  mergeTracks,
  parsePlainLyrics,
  primaryCredits,
  selectDisplayLines,
  shiftLrc,
  type LyricCredit,
} from './lrc.js';
import { mapLrcWithMapping, parseAnchors } from './align/mapping.js';
import { MATCHER_VERSION, type LyricsIdentity } from './match/index.js';
import { AlignWorkerManager } from './align/whisper.js';
import type { LlmChat } from '../llm/gateway.js';
import type { TaskQueueRegistry } from '../tasks/index.js';
import { LyricsSourceRegistry } from './providers/registry.js';
import type { LyricsResolver, LyricsSourceStatus } from './providers/types.js';
import type { TrackMetadataService } from '../metadata.js';
import { LyricsTranslator, parseTranslationMeta } from './translate/index.js';
import type { LyricsTranslationMeta } from './translate/index.js';
import { LyricsCandidateService } from './candidates/index.js';
import type { LyricsCandidateResponse } from './candidates/index.js';
import { LyricsAlignService } from './align/service.js';
import {
  LyricsWebSearchResolver,
  type LyricsWebSearchProvider,
  type LyricsWebSearchResponse,
} from './manual/web-search.js';

export type { LyricsCandidateView } from './candidates/index.js';
export type { LyricsTranslationMeta } from './translate/index.js';

const logger = getLogger('lyrics');

export interface LyricLineData {
  /** 毫秒；已应用 offsetMs，点歌词跳转/时间轴面板直接使用 */
  time: number;
  text: string;
  translation: string | null;
  roman: string | null;
}

export interface LyricAlignmentMeta {
  model: string;
  device: string;
  computeType: string;
  language: string | null;
  separate: boolean;
  matched: number;
  total: number;
  createdAt: string;
  elapsedMs: number | null;
}

export interface LyricsData {
  lrc: string | null;
  tlyric: string | null;
  romalrc: string | null;
  /** 服务端合并后的展示行（已应用 offsetMs）；前端不再自己解析 LRC 合并三轨 */
  lines: LyricLineData[];
  /** 无时间轴歌词的正文行；synced=false 时前端渲染静态面板 */
  plainLines: string[];
  /** 词曲编等主制作名单（原始 LRC 提取）；展示层可在开头/空状态使用 */
  credits: LyricCredit[];
  /** 是否有可用时间轴（true 走时间轴面板，false 走纯文本面板） */
  synced: boolean;
  /** 来源：插件 platform（如 netease-music）/ lrcapi / lrclib / cross-source / none */
  source: string;
  aiTranslated: boolean;
  /** AI 翻译模型/prompt 版本；官方译文或未翻译时为 null */
  translationMeta: LyricsTranslationMeta | null;
  /** 封面（来自曲目元数据或歌词候选）；前端用于 track.cover 缺失时兜底 */
  cover: string | null;
  /** 时间轴偏移（毫秒，正值=歌词延后）：展示/点歌词跳转/桌面桥/写盘副产物都应用它 */
  offsetMs: number;
  /** 当前对齐产物元信息；null=未对齐，使用原始三轨 */
  alignment: LyricAlignmentMeta | null;
  /** 是否有对齐产物（等价于 alignment !== null，方便前端判断“还原”按钮） */
  aligned: boolean;
  fromCache: boolean;
  /** 匹配置信度；低置信度不落最终缓存，正常展示为 null */
  matchConfidence: 'high' | 'medium' | 'low' | null;
  /** 匹配依据/拒绝原因摘要，供 UI 与日志排查 */
  matchReason: string | null;
}

/** REST 异步形态：缓存未命中时先返回 loading，后台完成经 WS 'lyrics' 事件回推。 */
export type LyricsResponse = LyricsData | { loading: true };

/** getMediaSource/resolveSourceUrl 仅自动对齐需要（取音频），测试替身常缺省——调用处兜底。 */
export type LyricManagerLike = Pick<PluginManager, 'getLyric'> &
  Partial<Pick<PluginManager, 'getMediaSource' | 'resolveSourceUrl'>>;
export type LyricSearchLike = Pick<SearchService, 'search' | 'lyricsPlatforms'>;

export interface LyricServiceOptions {
  sources?: LyricsResolver;
  tasks?: TaskQueueRegistry;
  alignManager?: AlignWorkerManager;
  metadata?: TrackMetadataService | null;
  /** 手动“网页搜索原曲”的 provider；未配置时返回 null。 */
  webSearch?: () => LyricsWebSearchProvider | null;
}

function alignmentMeta(row: LyricAlignmentRow | null): LyricAlignmentMeta | null {
  if (!row) return null;
  return {
    model: row.model,
    device: row.device,
    computeType: row.compute_type,
    language: row.language,
    separate: row.separate === 1,
    matched: row.matched,
    total: row.total,
    createdAt: row.updated_at,
    elapsedMs: row.elapsed_ms,
  };
}

/**
 * 原始行 + 对齐产物 -> 对外有效三轨 + 合并展示行。
 * 对齐产物存在时，译文/罗马音优先用对齐时保存的映射版；若后来才补翻（alignment.tlyric 为空），
 * 用保存的锚点把原始译文轨映射到新轴，绝不让译文留在旧时间轴。
 */
function buildLyricsData(
  base: LyricRow,
  alignment: LyricAlignmentRow | null,
  fromCache: boolean,
  duration: number | undefined,
  cover: string | null = null,
  track?: Pick<MusicItem, 'title' | 'artist'>,
): LyricsData {
  const anchors = alignment ? parseAnchors(alignment.anchors_json) : [];
  const mapLate = (value: string | null): string | null => {
    if (!value) return null;
    if (!alignment) return value;
    return mapLrcWithMapping(value, anchors, alignment.slope, alignment.intercept, duration);
  };
  const lrc = alignment?.lrc ?? base.lrc;
  const tlyric = alignment ? (alignment.tlyric ?? mapLate(base.tlyric)) : base.tlyric;
  const romalrc = alignment ? (alignment.romalrc ?? mapLate(base.romalrc)) : base.romalrc;
  const offsetMs = base.offset_ms ?? 0;
  const synced = alignment !== null || base.synced === 1 || isSyncedLrc(lrc, duration);
  const headerKey = track ? normalizeText(track.title) : '';
  const isHeader = (text: string): boolean => {
    if (!headerKey) return false;
    const normalized = normalizeText(text);
    return normalized === headerKey || (normalized.startsWith(headerKey) && /[-–—]/.test(text));
  };
  const credits = primaryCredits(extractCredits(lrc));
  const merged = synced
    ? selectDisplayLines(mergeTracks(lrc, tlyric, romalrc, { duration }), isHeader)
        .map<LyricLineData>((line) => ({
          time: Math.max(0, (line.time + offsetMs / 1000) * 1000),
          text: line.text,
          translation: line.translation,
          roman: line.roman,
        }))
    : [];
  const plainLines = synced ? [] : parsePlainLyrics(lrc).filter((line) => !isHeader(line));
  return {
    lrc,
    tlyric,
    romalrc,
    lines: merged,
    plainLines,
    credits,
    synced,
    source: base.source ?? 'none',
    aiTranslated: base.ai_translated === 1,
    translationMeta: parseTranslationMeta(base.translation_meta),
    cover,
    offsetMs,
    alignment: alignmentMeta(alignment),
    aligned: alignment !== null,
    fromCache,
    matchConfidence:
      base.match_confidence === 'high' || base.match_confidence === 'medium' || base.match_confidence === 'low'
        ? base.match_confidence
        : null,
    matchReason: base.match_reason ?? null,
  };
}

/**
 * 歌词服务门面：
 * - 取词/缓存：插件三轨 → LRCLIB 兜底 → 跨源搜词 → AI 抽取；REST 走异步单飞 + WS 回推；
 * - 候选选择：委托 candidates/；
 * - AI 补翻：委托 translate/；
 * - 时间轴对齐：委托 align/service；偏移/侧车写盘留在本类。
 * 依赖经构造注入（LlmChat / lrclib 可替换为测试替身，不 mock 真实链路本身）。
 */
export class LyricService {
  private readonly inflight = new Map<
    string,
    { startedAt: number; controller: AbortController; promise: Promise<void> }
  >();
  /** 同步 getLyrics 的非 refresh 并发单飞 */
  private readonly syncInflight = new Map<string, Promise<LyricsData>>();

  private readonly sources: LyricsResolver;
  private readonly tasks?: TaskQueueRegistry;
  private readonly metadata: TrackMetadataService | null;
  private readonly translator: LyricsTranslator<LyricsData>;
  private readonly candidateService: LyricsCandidateService<LyricsData>;
  private readonly alignService: LyricsAlignService<LyricsData>;
  private readonly webSearch: LyricsWebSearchResolver;

  constructor(
    private readonly library: Library,
    private readonly manager: LyricManagerLike,
    private readonly search: LyricSearchLike,
    private readonly llm: LlmChat,
    options: LyricServiceOptions = {},
  ) {
    this.sources =
      options.sources ??
      new LyricsSourceRegistry({
        manager: this.manager,
        search: this.search,
        llm: this.llm,
        cache: this.library,
      });
    this.tasks = options.tasks;
    this.metadata = options.metadata ?? null;

    const buildView = (
      row: LyricRow,
      item: MusicItem,
      fromCache: boolean,
      cover?: string | null,
    ): LyricsData =>
      buildLyricsData(
        row,
        this.library.getAlignment(item.platform, item.id),
        fromCache,
        item.duration ?? undefined,
        cover ?? item.cover ?? null,
        item,
      );
    const emitView = (item: MusicItem, data: LyricsData): void => {
      emitEvent('lyrics', { platform: item.platform, id: item.id, data });
    };

    this.translator = new LyricsTranslator<LyricsData>({
      library: this.library,
      llm: this.llm,
      buildView,
      emitView,
    });
    this.candidateService = new LyricsCandidateService<LyricsData>({
      library: this.library,
      sources: this.sources,
      enrichItem: (item) => this.withEmbedded(item),
      startBackgroundFetch: (item, refresh) => this.startBackgroundFetch(item, refresh),
      buildView,
      emitView,
    });
    this.alignService = new LyricsAlignService<LyricsData>({
      library: this.library,
      getLyrics: (item) => this.getLyrics(item),
      manager: this.manager,
      ...(this.tasks ? { tasks: this.tasks } : {}),
      alignManager: options.alignManager ?? new AlignWorkerManager(),
      buildView,
      emitView,
    });
    this.webSearch = new LyricsWebSearchResolver({
      llm: this.llm,
      provider: options.webSearch ?? (() => null),
    });
  }

  /** 启动后台任务队列；无 registry 时保留进程内单飞（单测） */
  async start(): Promise<void> {
    await this.alignService.start();
  }

  /** 本地曲目补上 local_files 里保存的内嵌描述/原名（只给歌词识别，不写回 tracks.extra）。 */
  private withEmbedded(item: MusicItem): MusicItem {
    if (item.platform !== 'local') return item;
    const embedded = this.library.getLocalEmbedded(item.id);
    if (!embedded) return item;
    return { ...item, extra: { ...item.extra, embedded } };
  }

  /** 缓存是否由旧匹配器写入，或负缓存超过 TTL。 */
  private cacheStale(row: LyricRow): boolean {
    if ((row.match_version ?? 0) < MATCHER_VERSION) return true;
    const ttlHours = getConfig().lyrics.match.negativeTtlHours;
    if ((row.source ?? 'none') !== 'none' || ttlHours <= 0) return false;
    const raw = row.updated_at.includes('T') ? row.updated_at : `${row.updated_at.replace(' ', 'T')}Z`;
    const updatedAt = Date.parse(raw);
    if (!Number.isFinite(updatedAt)) return false;
    return Date.now() - updatedAt > ttlHours * 3_600_000;
  }

  /**
   * 本地音频同目录的 .lrc / .translation.lrc 优先于网络源。
   * 已下载曲目可能只有侧车文件、没有 lyrics 缓存（旧版下载/手动放入），
   * 此时必须直接读盘，不能再去 LrcApi/LRCLIB 等 10s 超时。
   */
  private localSidecarLyrics(item: MusicItem): LyricsData | null {
    const audioPath = this.library.findLocalPath(item.platform, item.id);
    if (!audioPath) return null;
    const base = audioPath.replace(/\.[^./\\]+$/, '');
    let lrc: string;
    try {
      lrc = fs.readFileSync(`${base}.lrc`, 'utf8').replace(/^\uFEFF/, '').trim();
    } catch {
      return null;
    }
    if (!lrc) return null;
    let tlyric: string | null = null;
    try {
      tlyric = fs.readFileSync(`${base}.translation.lrc`, 'utf8').replace(/^\uFEFF/, '').trim() || null;
    } catch {
      tlyric = null;
    }
    const existing = this.library.getLyric(item.platform, item.id);
    const sameLrc = existing?.lrc === lrc;
    this.library.upsertLyric({
      platform: item.platform,
      id: item.id,
      lrc,
      tlyric: tlyric ?? (sameLrc ? existing?.tlyric ?? null : null),
      romalrc: sameLrc ? existing?.romalrc ?? null : null,
      source: 'sidecar',
      synced: isSyncedLrc(lrc) ? 1 : 0,
      matchVersion: MATCHER_VERSION,
      preserveAlignment: sameLrc,
      aiTranslated: !tlyric && sameLrc && existing?.ai_translated === 1,
    });
    // 侧车文件写盘时已经是偏移后的绝对时间轴；读回来必须归零，否则会二次平移。
    this.library.setLyricOffset(item.platform, item.id, 0);
    const row = this.library.getLyric(item.platform, item.id);
    if (!row) return null;
    logger.info(
      { key: `${item.platform}:${item.id}`, source: 'sidecar' },
      '歌词命中本地侧车文件',
    );
    return buildLyricsData(
      row,
      this.library.getAlignment(item.platform, item.id),
      false,
      item.duration,
      item.cover ?? null,
      item,
    );
  }

  async getLyrics(
    inputItem: MusicItem,
    options: {
      refresh?: boolean;
      skipSources?: string[];
      signal?: AbortSignal;
    } = {},
  ): Promise<LyricsData> {
    const item = this.withEmbedded(inputItem);
    if (!options.refresh) {
      const cached = this.library.getLyric(item.platform, item.id);
      if (cached && !this.cacheStale(cached) && cached.lrc) {
        return buildLyricsData(
          cached,
          this.library.getAlignment(item.platform, item.id),
          true,
          item.duration,
          item.cover ?? null,
          item,
        );
      }
      const sidecar = this.localSidecarLyrics(item);
      if (sidecar) return sidecar;
      if (cached && !this.cacheStale(cached)) {
        return buildLyricsData(
          cached,
          this.library.getAlignment(item.platform, item.id),
          true,
          item.duration,
          item.cover ?? null,
          item,
        );
      }
      if (cached) {
        logger.info(
          { key: `${item.platform}:${item.id}`, matchVersion: cached.match_version, source: cached.source },
          '歌词缓存由旧匹配器写入，自动重新取词',
        );
      }
      const key = `${item.platform}:${item.id}:${(options.skipSources ?? []).join(',')}`;
      const pending = this.syncInflight.get(key);
      if (pending) {
        logger.debug({ key }, '歌词获取单飞命中（同步并发共享）');
        return pending;
      }
      const job = this.fetchLyrics(item, options).finally(() => {
        this.syncInflight.delete(key);
      });
      this.syncInflight.set(key, job);
      return job;
    }
    return this.fetchLyrics(item, options);
  }

  /**
   * 全链路取词：当前平台直取 → LrcApi/LRCLIB → 跨源搜词；全无 → 写负缓存。
   * 网络错误且已有缓存时保留旧值；新 LRC 与旧值不同时丢弃旧译文，避免译文留在错误时间轴。
   */
  private async fetchLyrics(
    item: MusicItem,
    options: {
      skipSources?: string[];
      signal?: AbortSignal;
    } = {},
  ): Promise<LyricsData> {
    const startedAt = performance.now();
    const key = `${item.platform}:${item.id}`;
    const existing = this.library.getLyric(item.platform, item.id);
    const alignment = this.library.getAlignment(item.platform, item.id);
    const resolution = await this.sources.resolve(item, options.signal, {
      ...(options.skipSources && options.skipSources.length > 0
        ? { skipSources: options.skipSources }
        : {}),
    });
    const result = resolution.result;

    if (!result) {
      const planFailed = (resolution.attempts ?? []).some(
        (attempt) => attempt.source === 'plan' && !attempt.ok,
      );
      const decisionBlocked = Boolean(resolution.decision && !resolution.decision.chosen);
      const blockedReason =
        resolution.decision?.reason ??
        (resolution.decision ? `LLM 排序未选择（${resolution.decision.status}）` : null);
      // 身份 plan 失败/熔断（LLM 超时、网络错误）不是“确认无歌词”：不能写负缓存，
      // 否则一次瞬时故障会把这首歌锁在“暂无歌词”直到 TTL 过期。
      if (resolution.errors.length > 0 || decisionBlocked || planFailed) {
        if (existing) {
          logger.warn(
            {
              key,
              errors: resolution.errors,
              planFailed,
              decision: resolution.decision
                ? { status: resolution.decision.status, reason: resolution.decision.reason }
                : null,
            },
            decisionBlocked
              ? 'LLM 未选择候选，保留已有歌词缓存'
              : planFailed
                ? '歌词身份抽取失败，保留已有歌词缓存'
                : '歌词源全部失败，保留已有歌词缓存',
          );
          return buildLyricsData(existing, alignment, false, item.duration, item.cover ?? null, item);
        }
        return {
          lrc: null,
          tlyric: null,
          romalrc: null,
          lines: [],
          plainLines: [],
          credits: [],
          synced: false,
          source: 'none',
          aiTranslated: false,
          translationMeta: null,
          cover: item.cover ?? null,
          offsetMs: 0,
          alignment: null,
          aligned: false,
          fromCache: false,
          matchConfidence: null,
          matchReason: planFailed
            ? '歌词身份抽取失败/熔断，本次未写负缓存'
            : resolution.errors.length > 0
              ? resolution.errors.join('; ')
              : blockedReason,
        };
      }
      const data = {
        platform: item.platform,
        id: item.id,
        lrc: null,
        tlyric: null,
        romalrc: null,
        source: 'none',
        synced: 0,
        matchVersion: MATCHER_VERSION,
        matchConfidence: null,
        matchReason: resolution.identity
          ? `未找到可信候选（identity ${resolution.identity.confidence}）`
          : '未找到可信候选（身份抽取失败）',
        candidateJson: null,
      };
      this.library.upsertLyric(data);
      const row = this.library.getLyric(item.platform, item.id)!;
      logger.info(
        { key, source: 'none', durationMs: Math.round(performance.now() - startedAt) },
        '歌词获取完成（无结果，写负缓存）',
      );
      return buildLyricsData(row, null, false, item.duration, item.cover ?? null, item);
    }

    // 同 LRC 的 refresh 保留旧译文/对齐；换源后旧译文轴可能已不匹配，直接丢弃。
    const sameLrc = existing?.lrc === result.lrc;
    const tlyric = result.tlyric ?? (sameLrc ? existing?.tlyric ?? null : null);
    const romalrc = result.romalrc ?? (sameLrc ? existing?.romalrc ?? null : null);
    this.library.upsertLyric({
      platform: item.platform,
      id: item.id,
      lrc: result.lrc,
      tlyric,
      romalrc,
      source: result.source,
      synced: result.synced ? 1 : 0,
      matchVersion: MATCHER_VERSION,
      preserveAlignment: sameLrc,
      // 官方译文优先：这次源里带了 tlyric 时不能再把旧的 AI 标记/元信息当成自己的。
      aiTranslated: result.tlyric ? false : sameLrc ? existing?.ai_translated === 1 : false,
      matchConfidence: result.confidence,
      matchReason: result.matchReason,
      candidateJson: result.candidate
        ? JSON.stringify({
            provider: result.provider,
            providerId: result.providerId,
            title: result.candidate.title,
            artists: result.candidate.artists,
            album: result.candidate.album ?? null,
            duration: result.candidate.duration ?? null,
            score: result.score,
            confidence: result.confidence,
          })
        : null,
    });

    const cover = item.cover ?? result.cover ?? null;
    if (cover && !item.cover) this.library.updateTrackCover(item.platform, item.id, cover);
    if (this.metadata && !cover) {
      void this.metadata.enrich(item).catch(() => null);
    }

    const row = this.library.getLyric(item.platform, item.id)!;
    logger.info(
      {
        key,
        source: result.source,
        provider: result.provider,
        providerId: result.providerId,
        synced: result.synced,
        score: result.score,
        confidence: result.confidence,
        matchReason: result.matchReason,
        identity: resolution.identity
          ? {
              titles: resolution.identity.titles,
              artists: resolution.identity.artists,
              confidence: resolution.identity.confidence,
              origin: resolution.identity.origin,
            }
          : null,
        candidates: (resolution.candidates ?? []).slice(0, 8).map((match) => ({
          provider: match.candidate.provider,
          providerId: match.candidate.providerId,
          title: match.candidate.title,
          artists: match.candidate.artists,
          score: match.evaluation.score,
          accepted: match.evaluation.accepted,
          confidence: match.evaluation.confidence,
          reasons: match.evaluation.reasons,
        })),
        attempts: resolution.attempts,
        errors: resolution.errors,
        timings: resolution.timings,
        durationMs: Math.round(performance.now() - startedAt),
      },
      '歌词获取完成',
    );
    return buildLyricsData(
      row,
      this.library.getAlignment(item.platform, item.id),
      false,
      item.duration,
      cover,
      item,
    );
  }

  /**
   * REST 异步入口：缓存命中直接返回；未命中/refresh 启动后台单飞任务（同一曲目并发请求共享），
   * 立即返回 { loading: true }；完成后写缓存并广播 'lyrics' 事件，前端据此刷新。
   */
  async getLyricsByKeyAsync(platform: string, id: string, refresh = false): Promise<LyricsResponse> {
    const item = this.library.getTrack(platform, id);
    if (!item) throw statusError(404, '曲目索引缺失，请先播放或入库该曲目');
    // “重新搜索歌词”必须同时丢掉旧身份 plan，否则会复用同一个错误匹配。
    if (refresh) this.library.deleteLyricsMatch(platform, id);
    if (!refresh) {
      const cached = this.library.getLyric(platform, id);
      if (cached && !this.cacheStale(cached)) {
        return buildLyricsData(
          cached,
          this.library.getAlignment(platform, id),
          true,
          item.duration ?? undefined,
          item.cover ?? null,
          item,
        );
      }
      if (cached) {
        logger.info(
          { key: `${platform}:${id}`, matchVersion: cached.match_version, source: cached.source },
          '歌词缓存由旧匹配器写入，后台重新取词',
        );
      }
    }
    this.startBackgroundFetch(item, refresh);
    return { loading: true };
  }

  private startBackgroundFetch(item: MusicItem, refresh = false): void {
    const key = `${item.platform}:${item.id}`;
    const existing = this.inflight.get(key);
    if (existing) {
      const ageMs = Date.now() - existing.startedAt;
      if (ageMs < 30_000) {
        logger.debug({ key, ageMs }, '后台歌词任务已在运行，跳过重复请求');
        return;
      }
      logger.warn({ key, ageMs }, '后台歌词任务超时，取消并重新开始');
      existing.controller.abort(new Error('lyrics background task timeout'));
      this.inflight.delete(key);
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error('lyrics background task timeout')),
      30_000,
    );
    const job = this.getLyrics(item, {
      refresh,
      signal: controller.signal,
    })
      .then((data) => {
        emitEvent('lyrics', { platform: item.platform, id: item.id, data });
      })
      .catch((err: unknown) => {
        const message = errMessage(err);
        if (controller.signal.aborted) {
          logger.warn({ key, err: message }, '后台歌词任务超时取消');
        } else {
          logger.warn({ key, err: message }, '后台歌词获取失败');
        }
        emitEvent('lyrics', { platform: item.platform, id: item.id, error: message });
      })
      .finally(() => {
        clearTimeout(timeout);
        const current = this.inflight.get(key);
        if (current?.promise === job) this.inflight.delete(key);
      });
    this.inflight.set(key, { startedAt: Date.now(), controller, promise: job });
    logger.debug({ key, refresh }, '后台歌词任务开始');
  }

  /** 候选列表（UI “歌词不对”选择用）：只收集/评分，不落库。 */
  async candidates(
    platform: string,
    id: string,
    refresh = false,
  ): Promise<LyricsCandidateResponse> {
    return this.candidateService.candidates(platform, id, refresh);
  }

  /** 手动搜索：用用户输入的原曲名/艺人跑一次多源收集，不写缓存。 */
  async searchManual(
    platform: string,
    id: string,
    title: string,
    artist?: string,
  ): Promise<LyricsCandidateResponse> {
    return this.candidateService.search(platform, id, {
      titles: [title],
      artists: artist?.trim() ? [artist.trim()] : [],
      confidence: 'high',
    });
  }

  /**
   * 手动网页搜索原曲：配置的 web_search provider 搜索 + LLM 从结果中提取候选身份。
   * 只在用户从候选弹窗触发，不进入自动歌词链路。
   */
  async searchWebOriginal(
    platform: string,
    id: string,
    query?: string,
  ): Promise<LyricsWebSearchResponse> {
    const raw = this.library.getTrack(platform, id);
    if (!raw) throw statusError(404, '曲目索引缺失');
    return this.webSearch.search(this.withEmbedded(raw), query);
  }

  /**
   * 保存手动编辑的身份（覆盖自动 plan），清掉旧歌词并后台重取。
   * 手动 plan 不受 MATCHER_VERSION 升级影响，后续重新匹配优先使用。
   */
  saveIdentity(platform: string, id: string, identity: LyricsIdentity): LyricsResponse {
    const raw = this.library.getTrack(platform, id);
    if (!raw) throw statusError(404, '曲目索引缺失');
    const item = this.withEmbedded(raw);
    if (!this.sources.saveManualPlan) throw statusError(500, '当前歌词源不支持手动身份');
    this.sources.saveManualPlan(item, identity);
    // 旧的后台任务可能带着旧身份写回，先取消再按 manual plan 重取。
    const pending = this.inflight.get(`${platform}:${id}`);
    if (pending) {
      pending.controller.abort(new Error('manual identity changed'));
      this.inflight.delete(`${platform}:${id}`);
    }
    this.library.deleteLyric(platform, id);
    this.library.deleteAlignment(platform, id);
    this.startBackgroundFetch(item, false);
    return { loading: true };
  }

  /** 用户从候选里手动选择：加载该候选歌词并写缓存，标记 source=manual。 */
  async selectCandidate(
    platform: string,
    id: string,
    provider: string,
    providerId: string,
  ): Promise<LyricsData> {
    return this.candidateService.selectCandidate(platform, id, provider, providerId);
  }

  /** 歌词不对/正确的显式反馈；wrong 会清掉 plan 缓存，下次重新匹配。 */
  feedback(
    platform: string,
    id: string,
    verdict: 'wrong' | 'correct',
    provider?: string,
    providerId?: string,
  ): { ok: true } {
    return this.candidateService.feedback(platform, id, verdict, provider, providerId);
  }

  /** “重新匹配”：同时清 plan 与候选缓存，再走后台全链路。 */
  async rematch(platform: string, id: string): Promise<LyricsResponse> {
    return this.candidateService.rematch(platform, id);
  }

  /** 设置页歌词源状态（LrcApi/LRCLIB 探测 + 跨源搜词可用性）。 */
  async sourceStatuses(): Promise<LyricsSourceStatus[]> {
    return this.sources.statuses();
  }

  /**
   * AI 补翻：已有译文（官方或 AI）且未 force 时直接返回；同一首歌并发调用单飞。
   * 实现见 translate/。
   */
  async translate(platform: string, id: string, force = false): Promise<LyricsData> {
    const item = this.library.getTrack(platform, id);
    if (!item) throw statusError(404, '曲目索引缺失');
    await this.getLyrics(item);
    return this.translator.translate(item, force);
  }

  setOffset(platform: string, id: string, offsetMs: number): LyricsData {
    const item = this.library.getTrack(platform, id);
    if (!item) throw statusError(404, '曲目索引缺失');
    this.library.setLyricOffset(platform, id, offsetMs);
    const row = this.library.getLyric(platform, id);
    if (!row) throw statusError(500, '歌词行写入失败');
    return buildLyricsData(
      row,
      this.library.getAlignment(platform, id),
      false,
      item.duration ?? undefined,
      item.cover ?? null,
      item,
    );
  }

  /** 启动歌词时间轴自动对齐（实现见 align/service）。 */
  startAlign(platform: string, id: string): Promise<{ started: boolean; message?: string }> {
    return this.alignService.startAlign(platform, id);
  }

  /** 删除当前对齐产物，恢复原始三轨。 */
  async revertAlign(platform: string, id: string): Promise<LyricsData> {
    return this.alignService.revertAlign(platform, id);
  }

  /** 是否已启用自动对齐（设置页开关，即时生效）。 */
  alignEnabled(): boolean {
    return this.alignService.alignEnabled();
  }

  /** 对齐状态只读快照（不会启动 worker）。 */
  alignStatus() {
    return this.alignService.alignStatus();
  }

  /** 显式环境探测（设置页「检测环境」按钮）。 */
  probeAlignStatus() {
    return this.alignService.probeAlignStatus();
  }

  /**
   * 下载副产物：同名 .lrc（原文）+ .translation.lrc（译文，若有）。
   * 写盘时应用时间轴偏移（时间戳改写成偏移后的绝对值，脱离本应用也能同步）。
   * 失败由调用方容忍；返回写入的文件路径（空数组表示无歌词可写）。
   */
  async writeSidecarLrc(item: MusicItem, audioPath: string): Promise<string[]> {
    const lyrics = await this.getLyrics(item);
    if (!lyrics.lrc) return [];
    const base = audioPath.replace(/\.[^./\\]+$/, '');
    const duration = item.duration ?? undefined;
    const written: string[] = [];
    fs.writeFileSync(`${base}.lrc`, shiftLrc(lyrics.lrc, lyrics.offsetMs, duration));
    written.push(`${base}.lrc`);
    if (lyrics.tlyric) {
      fs.writeFileSync(`${base}.translation.lrc`, shiftLrc(lyrics.tlyric, lyrics.offsetMs, duration));
      written.push(`${base}.translation.lrc`);
    }
    return written;
  }

  /** 进程退出时关闭常驻 worker。 */
  async close(): Promise<void> {
    await this.alignService.close();
  }
}

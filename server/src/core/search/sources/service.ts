/**
 * SearchService：搜索 fan-out + 单源缓存/熔断 + 候选管线 + typed result。
 *
 * 边界：
 * - PluginManager 只回答“某个插件的一次搜索/取流/歌词是什么”；
 * - SearchService 决定扇出哪些源、等多久、缓存多久、失败是否熔断；
 * - MusicPipeline 决定候选如何过滤/排序/去重/配额；
 * - Web/Agent/Alternative/Lyrics 只提供 policy 与消费 typed result。
 */
import type {
  ArtistItem,
  MusicItem,
  SearchPageResult,
  SearchSort,
  SearchType,
} from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../../../config/index.js';
import { errMessage } from '../../errors.js';
import { getLogger } from '../../logging.js';
import { SourceCircuitBreaker } from '../../runtime/circuit-breaker.js';
import { settleWithin } from '../../runtime/task.js';
import { scoreCandidate } from '../../lyrics/match/index.js';
import { rankContainers } from '../candidates/container-rank.js';
import { filterAudiobookNoise } from '../filters/audiobook.js';
import type { NoiseJudge, SongVersionJudge } from '../judges/types.js';
import type {
  JudgeMode,
  MusicProfile,
  SearchOptions,
  SearchResult,
  SourceCollection,
  SourceSearchRequest,
  SourceSearchResult,
} from '../types.js';
import { runMusicPipeline, type MusicCandidate } from '../pipeline/index.js';
import { rankEntries } from '../ranking/music.js';
import { countBySource, entryLabel, normalizeText } from '../text/normalize.js';
import {
  HARD_VERSION_FLAGS,
  parseQueryIntent,
  type VersionFlag,
} from '../song-versions/index.js';
import { SourceCache } from './cache.js';
import type { PluginCallResult } from '../../plugin-host/index.js';
import type { TaskQueue } from '../../tasks/index.js';
import {
  TaskQueueAbortedError,
  TaskQueueTimeoutError,
} from '../../tasks/index.js';
import type { SearchJobData } from './job.js';

const logger = getLogger('search-service');

export interface SearchRegistry {
  searchPlatforms(type: SearchType, platforms?: string[]): string[];
  searchSource(
    platform: string,
    query: string,
    page: number,
    type: SearchType,
    context: {
      deadlineAt?: number;
      signal?: AbortSignal;
      sort?: SearchSort;
      publishedAfter?: number;
      publishedBefore?: number;
      episodesOnly?: boolean;
    },
  ): Promise<
    | { status: 'ok'; result: SearchPageResult; ms: number }
    | { status: 'error' | 'timeout'; error: string; ms: number }
  >;
  lyricsPlatforms(): string[];
}

export interface SourceExecutor {
  run(
    platform: string,
    query: string,
    page: number,
    type: SearchType,
    options: {
      deadlineAt: number;
      signal?: AbortSignal;
      sort?: SearchSort;
      publishedAfter?: number;
      publishedBefore?: number;
      episodesOnly?: boolean;
    },
  ): Promise<
    | { status: 'ok'; result: SearchPageResult; ms: number }
    | { status: 'error' | 'timeout'; error: string; ms: number }
  >;
  close?(): Promise<void>;
}

export class DirectSourceExecutor implements SourceExecutor {
  constructor(private readonly manager: SearchRegistry) {}

  run(
    platform: string,
    query: string,
    page: number,
    type: SearchType,
    options: {
      deadlineAt: number;
      signal?: AbortSignal;
      sort?: SearchSort;
      publishedAfter?: number;
      publishedBefore?: number;
      episodesOnly?: boolean;
    },
  ) {
    return this.manager.searchSource(platform, query, page, type, {
      deadlineAt: options.deadlineAt,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.sort ? { sort: options.sort } : {}),
      ...(options.publishedAfter !== undefined ? { publishedAfter: options.publishedAfter } : {}),
      ...(options.publishedBefore !== undefined ? { publishedBefore: options.publishedBefore } : {}),
      ...(options.episodesOnly ? { episodesOnly: true } : {}),
    });
  }
}

export class QueueSourceExecutor implements SourceExecutor {
  constructor(
    private readonly queue: TaskQueue<SearchJobData, PluginCallResult<SearchPageResult>>,
  ) {}

  async run(
    platform: string,
    query: string,
    page: number,
    type: SearchType,
    options: {
      deadlineAt: number;
      signal?: AbortSignal;
      sort?: SearchSort;
      publishedAfter?: number;
      publishedBefore?: number;
      episodesOnly?: boolean;
    },
  ): Promise<
    | { status: 'ok'; result: SearchPageResult; ms: number }
    | { status: 'error' | 'timeout'; error: string; ms: number }
  > {
    const startedAt = Date.now();
    const remaining = Math.max(1, options.deadlineAt - Date.now());
    if (remaining <= 1) {
      return { status: 'timeout', error: '搜索 deadline 已到', ms: 0 };
    }
    try {
      return await this.queue.run(
        {
          platform,
          query,
          page,
          type,
          deadlineAt: options.deadlineAt,
          ...(options.sort ? { sort: options.sort } : {}),
          ...(options.publishedAfter !== undefined ? { publishedAfter: options.publishedAfter } : {}),
          ...(options.publishedBefore !== undefined ? { publishedBefore: options.publishedBefore } : {}),
          ...(options.episodesOnly ? { episodesOnly: true } : {}),
        },
        {
          timeoutMs: remaining,
          // 搜索结果只在本次 run 内消费；不要把每个源的返回 payload 留在 Redis 300s。
          removeOnComplete: true,
          removeOnFail: true,
          ...(options.signal ? { signal: options.signal } : {}),
        },
      );
    } catch (err) {
      const timedOut = err instanceof TaskQueueTimeoutError;
      const aborted = err instanceof TaskQueueAbortedError;
      return {
        status: timedOut ? 'timeout' : 'error',
        error: aborted ? '搜索已取消' : errMessage(err),
        ms: Date.now() - startedAt,
      };
    }
  }
}

export interface SearchServiceOptions {
  deadlineMs: number | (() => number);
  cacheTtlMs?: number;
  maxShare?: number;
  defaultLimit?: number;
  /** 聚合结果缓存 TTL；不传=关闭（测试/自定义调用方不会被跨查询缓存影响）。 */
  resultCacheTtlMs?: number | (() => number);
  circuitBreaker?: SourceCircuitBreaker;
  noiseJudge?: NoiseJudge;
  songVersionJudge?: SongVersionJudge;
}

interface SourceLoadFailure {
  status: 'error' | 'timeout';
  error: string;
  ms: number;
}

class SourceLoadError extends Error {
  constructor(readonly failure: SourceLoadFailure) {
    super(failure.error);
  }
}

function resolveNumber(value: number | (() => number), fallback: number): number {
  const raw = typeof value === 'function' ? value() : value;
  return Number.isFinite(raw) ? raw : fallback;
}

function isSourceLoadError(err: unknown): err is SourceLoadError {
  return err instanceof SourceLoadError;
}

export class SearchService {
  private readonly cache: SourceCache;
  private readonly breaker: SourceCircuitBreaker;
  /** 聚合/裁判后的 Web 结果缓存；单源缓存命中后仍会重跑裁判，这里直接短路整条管线。 */
  private readonly resultCache = new Map<string, { value: SearchResult; at: number }>();

  constructor(
    private readonly manager: SearchRegistry,
    private readonly executor: SourceExecutor,
    private readonly options: SearchServiceOptions,
  ) {
    this.cache = new SourceCache({
      ttlMs: options.cacheTtlMs ?? getConfig().plugins.searchCacheTtlMs,
    });
    this.breaker =
      options.circuitBreaker ??
      new SourceCircuitBreaker({ failureThreshold: 3, cooldownMs: 30_000 });
  }

  private resultCacheKey(
    request: SearchOptions & {
      query: string;
      page?: number;
      type?: SearchType;
      platforms?: string[];
    },
    values: { page: number; type: SearchType; profile: MusicProfile; limit: number; includeTail: boolean },
  ): string {
    const platforms = [...(request.platforms ?? [])].sort().join(',');
    const seed = request.seed ? `${request.seed.platform}:${request.seed.id}` : '';
    const filterVersions = request.filterVersions ?? getConfig().search.filterVersions;
    return [
      normalizeText(request.query),
      values.type,
      values.page,
      values.profile,
      values.limit,
      values.includeTail ? '1' : '0',
      request.sort ?? '',
      request.publishedAfter ?? '',
      request.publishedBefore ?? '',
      platforms,
      filterVersions ? '1' : '0',
      request.judge === false ? '0' : '1',
      request.songVersionJudge === false ? '0' : '1',
      request.containerMode ?? 'auto',
      request.episodesOnly ? 'episodes' : '',
      seed,
      [...(request.sourcePriority ?? [])].join(','),
    ].join('|');
  }

  private getCachedResult(key: string): SearchResult | null {
    const ttl = resolveNumber(this.options.resultCacheTtlMs ?? 0, 0);
    if (ttl <= 0) return null;
    const hit = this.resultCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > ttl) {
      this.resultCache.delete(key);
      return null;
    }
    // LRU：命中后移到队尾。
    this.resultCache.delete(key);
    this.resultCache.set(key, hit);
    return { ...hit.value, cached: true, searchMs: 0 };
  }

  private setCachedResult(key: string, value: SearchResult): void {
    const ttl = resolveNumber(this.options.resultCacheTtlMs ?? 0, 0);
    if (ttl <= 0) return;
    this.resultCache.set(key, { value, at: Date.now() });
    while (this.resultCache.size > 200) {
      const oldest = this.resultCache.keys().next().value;
      if (oldest === undefined) break;
      this.resultCache.delete(oldest);
    }
  }

  /** 只做 fan-out；返回每源结果与合并后的原始条目。 */
  async collect(request: SourceSearchRequest): Promise<SourceCollection> {
    const startedAt = Date.now();
    const deadlineAt = startedAt + Math.max(1, request.deadlineMs);
    const platforms = this.manager.searchPlatforms(request.type, request.platforms);
    if (request.signal?.aborted) {
      return {
        query: request.query,
        page: request.page,
        type: request.type,
        sources: platforms.map((platform) => ({
          platform,
          status: 'error' as const,
          items: [],
          ms: 0,
          error: '搜索已取消',
        })),
        entries: [],
        deadlineExceeded: false,
        searchMs: Date.now() - startedAt,
      };
    }
    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort(request.signal?.reason);
    if (request.signal?.aborted) controller.abort(request.signal.reason);
    else request.signal?.addEventListener('abort', onExternalAbort, { once: true });

    let closed = false;
    const emit = (result: SourceSearchResult, final = false): void => {
      if (closed && !final) return;
      try {
        request.onSource?.(result);
      } catch {
        // 投递端（NDJSON 客户端）异常不应影响搜索任务本身。
      }
    };

    const tasks = platforms.map((platform) => ({
      key: platform,
      promise: this.runSource(platform, request, controller.signal).then((result) => {
        emit(result);
        return result;
      }),
    }));

    const { settled, failed, pending } = await settleWithin(
      tasks,
      Math.max(0, deadlineAt - Date.now()),
    );
    closed = true;
    request.signal?.removeEventListener('abort', onExternalAbort);
    controller.abort(new Error('搜索 deadline 已到'));

    const pendingSet = new Set(pending);
    const sources: SourceSearchResult[] = [];
    for (const platform of platforms) {
      const result = settled.get(platform);
      if (result) {
        sources.push(result);
      } else if (failed.has(platform)) {
        const failure: SourceSearchResult = {
          platform,
          status: 'error',
          items: [],
          ms: Date.now() - startedAt,
          error: errMessage(failed.get(platform)),
        };
        sources.push(failure);
        emit(failure, true);
      } else if (pendingSet.has(platform)) {
        const timeout: SourceSearchResult = {
          platform,
          status: 'timeout',
          items: [],
          ms: Date.now() - startedAt,
          error: `搜索总预算 ${request.deadlineMs}ms 内未完成`,
        };
        sources.push(timeout);
        emit(timeout, true);
      } else {
        const error: SourceSearchResult = {
          platform,
          status: 'error',
          items: [],
          ms: Date.now() - startedAt,
          error: '插件调用未返回结果',
        };
        sources.push(error);
        emit(error, true);
      }
    }

    const entries = sources.flatMap((source) =>
      source.status === 'ok' ? source.items : [],
    );
    return {
      query: request.query,
      page: request.page,
      type: request.type,
      sources,
      entries,
      deadlineExceeded: sources.some((source) => source.status === 'timeout'),
      searchMs: Date.now() - startedAt,
    };
  }

  private async runSource(
    platform: string,
    request: SourceSearchRequest,
    signal: AbortSignal,
  ): Promise<SourceSearchResult> {
    const startedAt = Date.now();
    const key = this.cache.key(platform, request.query, request.page, request.type, {
      ...(request.sort ? { sort: request.sort } : {}),
      ...(request.publishedAfter !== undefined ? { publishedAfter: request.publishedAfter } : {}),
      ...(request.publishedBefore !== undefined ? { publishedBefore: request.publishedBefore } : {}),
      ...(request.episodesOnly ? { episodesOnly: true } : {}),
    });
    const cached = this.cache.get(key);
    if (cached) {
      // 缓存命中没有发起真实请求，不能重置熔断器（否则一个坏源靠旧缓存永远不熔断）。
      return {
        platform,
        status: 'ok',
        items: cached.items,
        isEnd: cached.isEnd,
        ms: 0,
        cached: true,
      };
    }
    const admission = this.breaker.acquire(platform);
    if (!admission.allowed) {
      return {
        platform,
        status: 'skipped',
        items: [],
        ms: Date.now() - startedAt,
        error: '音源熔断中，暂时跳过',
      };
    }

    try {
      const loaded = await this.cache.load(
        key,
        async (loadSignal, loadDeadlineAt) => {
          let result: Awaited<ReturnType<SourceExecutor['run']>>;
          try {
            result = await this.executor.run(platform, request.query, request.page, request.type, {
              deadlineAt: loadDeadlineAt,
              signal: loadSignal,
              ...(request.sort ? { sort: request.sort } : {}),
              ...(request.publishedAfter !== undefined ? { publishedAfter: request.publishedAfter } : {}),
              ...(request.publishedBefore !== undefined ? { publishedBefore: request.publishedBefore } : {}),
              ...(request.episodesOnly ? { episodesOnly: true } : {}),
            });
          } catch (err) {
            const failure: SourceLoadFailure = {
              status: 'error',
              error: errMessage(err),
              ms: Date.now() - startedAt,
            };
            // 共享 load 被最后一个等待者取消时不是音源故障，不能计入熔断。
            if (!loadSignal.aborted) this.breaker.recordFailure(platform, failure.error);
            throw new SourceLoadError(failure);
          }
          if (result.status !== 'ok') {
            const failure: SourceLoadFailure = {
              status: result.status,
              error: result.error,
              ms: result.ms,
            };
            if (!loadSignal.aborted) this.breaker.recordFailure(platform, failure.error);
            throw new SourceLoadError(failure);
          }
          this.breaker.recordSuccess(platform);
          return {
            items: result.result.data,
            isEnd: result.result.isEnd,
          };
        },
        { signal },
      );
      return {
        platform,
        status: 'ok',
        items: loaded.value.items,
        isEnd: loaded.value.isEnd,
        ms: Date.now() - startedAt,
        cached: loaded.cached,
      };
    } catch (err) {
      if (isSourceLoadError(err)) {
        return {
          platform,
          status: err.failure.status,
          items: [],
          ms: Date.now() - startedAt,
          error: err.failure.error,
        };
      }
      const message = errMessage(err);
      // 调用者自己取消（deadline/客户端断开）不是音源故障；其他异常才计熔断。
      if (!signal.aborted) this.breaker.recordFailure(platform, message);
      return {
        platform,
        status: 'error',
        items: [],
        ms: Date.now() - startedAt,
        error: signal.aborted ? '搜索已取消' : message,
      };
    } finally {
      // half-open 探测无论成功/失败/取消都要释放名额，不能留下 probing=true。
      if (admission.probe) this.breaker.releaseProbe(platform);
    }
  }

  /** 完整搜索：fan-out + policy 管线 + typed result。 */
  async search(request: SearchOptions & {
    query: string;
    page?: number;
    type?: SearchType;
    platforms?: string[];
  }): Promise<SearchResult> {
    const startedAt = Date.now();
    const page = request.page ?? 1;
    const type = request.type ?? 'music';
    // 播客结果由上游决定顺序（浏览页/发现都按单集时间序消费），不进入音乐相关度打分。
    const profile: MusicProfile =
      type === 'podcast' ? 'podcast' : (request.profile ?? 'web');
    const limit = request.limit ?? this.options.defaultLimit ?? 30;
    const includeTail = request.includeTail ?? false;
    const raw = request.raw === true;
    const deadlineMs = resolveNumber(this.options.deadlineMs, getConfig().search.deadlineMs);
    const cacheKey =
      !raw && profile === 'web'
        ? this.resultCacheKey(request, { page, type, profile, limit, includeTail })
        : '';
    if (cacheKey) {
      const cached = this.getCachedResult(cacheKey);
      if (cached) return cached;
    }

    const collection = await this.collect({
      query: request.query,
      page,
      type,
      ...(request.platforms ? { platforms: request.platforms } : {}),
      deadlineMs,
      ...(request.sort ? { sort: request.sort } : {}),
      ...(request.publishedAfter !== undefined ? { publishedAfter: request.publishedAfter } : {}),
      ...(request.publishedBefore !== undefined ? { publishedBefore: request.publishedBefore } : {}),
      ...(request.episodesOnly ? { episodesOnly: true } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.onSource ? { onSource: request.onSource } : {}),
    });

    const musicItems = collection.entries.filter(
      (entry): entry is MusicItem => 'title' in entry,
    );
    const containerItems = collection.entries.filter(
      (entry): entry is ArtistItem => !('title' in entry),
    );
    const containerNoise = raw
      ? { items: containerItems, filteredCount: 0 }
      : filterAudiobookNoise(containerItems, { podcast: type === 'podcast' });
    // 容器是“人/频道”实体，不是同一条录音：同名跨平台不能去重（会把官方歌手删掉）。
    // 只做听书过滤 + 精确/别名/规模排序，全部保留。
    const containers = raw
      ? containerItems
      : request.containerMode === 'raw'
        ? containerNoise.items
        : rankContainers(containerNoise.items, request.query);

    const filterVersions =
      !raw &&
      profile !== 'lyrics' &&
      type === 'music' &&
      (request.filterVersions ?? getConfig().search.filterVersions);
    const wanted = filterVersions ? parseQueryIntent(request.query) : new Set<VersionFlag>();
    // 播客结果天然是 spoken-word，音乐噪音裁判既慢又容易误伤；分类/规则过滤仍在前面生效。
    const podcastNoiseDisabled = type === 'podcast' && !getConfig().search.judge.podcast;
    const judgeMode: JudgeMode =
      raw || profile === 'lyrics' || podcastNoiseDisabled
        ? 'off'
        : request.judge === false
          ? 'off'
          : (request.judge ?? this.options.noiseJudge?.mode() ?? 'off');
    const songVersionJudgeMode: JudgeMode =
      raw || !filterVersions || wanted.size > 0
        ? 'off'
        : request.songVersionJudge === false
          ? 'off'
          : (request.songVersionJudge ?? this.options.songVersionJudge?.mode() ?? 'off');

    if (raw) {
      return this.buildResult({
        collection,
        page,
        type,
        profile,
        containers,
        music: musicItems,
        availableCount: collection.entries.length,
        filteredCount: 0,
        versionFilteredCount: 0,
        judgeTimedOut: false,
        songVersionJudgeTimedOut: false,
        startedAt,
        limit,
      });
    }

    const priority =
      request.sourcePriority ??
      collection.sources.map((source) => source.platform);
    const flagsByItem = new Map<MusicItem, VersionFlag[]>();
    const result = await runMusicPipeline(
      musicItems,
      {
        profile,
        query: request.query,
        wanted,
        sourcePriority: priority,
        limit,
        includeTail,
        // 播客浏览保留上游顺序：来源配额只截断，不再重排。
        maxShare: profile === 'podcast' ? 1 : (this.options.maxShare ?? 0.6),
        hardVersionFlags: filterVersions ? HARD_VERSION_FLAGS : [],
        podcast: type === 'podcast',
        detectVersions: filterVersions,
        ...(request.seed ? { seed: request.seed } : {}),
        ...(request.sort ? { sort: request.sort } : {}),
      },
      {
        rank: (candidates) => {
          if (profile === 'podcast') {
            // 浏览页只要求硬过滤后的原始顺序，不做标题/艺术家/播客意图打分。
            return candidates.map((candidate) => ({
              ...candidate,
              score: 0,
              relevant: true,
            }));
          }
          if (profile === 'lyrics') {
            if (!request.seed) return [];
            return candidates
              .map((candidate) => ({
                ...candidate,
                score: scoreCandidate(request.seed!, candidate.item),
              }))
              .filter((candidate) => candidate.score > 0)
              .sort((a, b) => b.score - a.score || a.order - b.order);
          }
          for (const candidate of candidates) flagsByItem.set(candidate.item, candidate.flags);
          const ranked = rankEntries(
            candidates.map((candidate) => candidate.item),
            {
              query: request.query,
              wanted,
              sourcePriority: priority,
              podcast: type === 'podcast',
              ...(request.sort ? { sort: request.sort } : {}),
            },
            (item) => flagsByItem.get(item) ?? [],
          );
          return ranked.map((entry) => ({
            ...candidates[entry.order]!,
            score: entry.score,
            order: entry.order,
            ...(entry.relevant !== undefined ? { relevant: entry.relevant } : {}),
          }));
        },
        ...(songVersionJudgeMode !== 'off' && this.options.songVersionJudge
          ? {
              songVersionJudge: async (candidates: MusicCandidate[]) => {
                const judge = this.options.songVersionJudge!;
                const remaining = startedAt + deadlineMs - Date.now();
                const configured =
                  profile === 'web'
                    ? Math.min(judge.budgetMs(), getConfig().search.versionFilter.webBudgetMs)
                    : judge.budgetMs();
                const budgetMs =
                  songVersionJudgeMode === 'sync'
                    ? Math.max(configured, 20_000)
                    : Math.min(configured, remaining);
                if (budgetMs <= 0) return { kept: candidates, dropped: [], timedOut: false };
                const judged = await judge.judge(
                  candidates.slice(0, judge.maxItems()).map((entry) => ({
                    title: entry.item.title,
                    artist: entry.item.artist,
                    flags: entry.flags,
                  })),
                  request.query,
                  { budgetMs },
                );
                return this.applySongVersionJudge(candidates, judged);
              },
            }
          : {}),
        ...(judgeMode !== 'off' && this.options.noiseJudge
          ? {
              noiseJudge: async (candidates: MusicCandidate[]) => {
                const judge = this.options.noiseJudge!;
                const remaining = startedAt + deadlineMs - Date.now();
                const configured =
                  profile === 'web'
                    ? Math.min(judge.budgetMs(), getConfig().search.judge.webBudgetMs)
                    : judge.budgetMs();
                const budgetMs =
                  judgeMode === 'sync'
                    ? Math.max(configured, 20_000)
                    : Math.min(configured, remaining);
                if (budgetMs <= 0) return { kept: candidates, dropped: [], timedOut: false };
                const judged = await judge.judge(
                  candidates.slice(0, judge.maxItems()).map((entry) => entryLabel(entry.item)),
                  request.query,
                  { budgetMs },
                );
                if (judged.dropped.length === 0) {
                  return { kept: candidates, dropped: [], timedOut: judged.timedOut };
                }
                const dropSet = new Set(judged.dropped);
                return {
                  kept: candidates.filter((_, index) => !dropSet.has(index)),
                  dropped: [...dropSet]
                    .filter((index) => index >= 0 && index < candidates.length)
                    .map((index) => ({ candidate: candidates[index]!, reason: 'noise-judge' })),
                  timedOut: judged.timedOut,
                };
              },
            }
          : {}),
      },
    );

    const built = this.buildResult({
      collection,
      page,
      type,
      profile,
      containers,
      music: result.items.map((candidate) => candidate.item),
      musicHead: result.head.map((candidate) => candidate.item),
      availableCount: result.availableCount + containers.length,
      filteredCount: result.filteredCount + containerNoise.filteredCount,
      versionFilteredCount: result.versionFilteredCount,
      judgeTimedOut: result.noiseJudgeTimedOut,
      songVersionJudgeTimedOut: result.songVersionJudgeTimedOut,
      pipeline: result.diagnostics,
      startedAt,
      limit,
    });
    if (cacheKey) this.setCachedResult(cacheKey, built);
    return built;
  }

  private applySongVersionJudge(
    candidates: MusicCandidate[],
    judged: { dropped: number[]; timedOut: boolean; judged?: number },
  ): {
    kept: MusicCandidate[];
    dropped: Array<{ candidate: MusicCandidate; reason: string }>;
    timedOut: boolean;
  } {
    if (judged.dropped.length === 0) {
      return { kept: candidates, dropped: [], timedOut: judged.timedOut };
    }
    const judgedCount = judged.judged ?? 0;
    const trusted =
      judgedCount < 6 || judged.dropped.length <= Math.ceil(judgedCount * 0.7);
    if (!trusted) {
      logger.warn(
        { judged: judgedCount, dropped: judged.dropped.length },
        '版本裁判剔除比例过高，已忽略本轮判定',
      );
      return { kept: candidates, dropped: [], timedOut: judged.timedOut };
    }
    const dropSet = new Set(judged.dropped);
    return {
      kept: candidates.filter((_, index) => !dropSet.has(index)),
      dropped: [...dropSet]
        .filter((index) => index >= 0 && index < candidates.length)
        .map((index) => ({ candidate: candidates[index]!, reason: 'song-version-judge' })),
      timedOut: judged.timedOut,
    };
  }

  private buildResult(input: {
    collection: SourceCollection;
    page: number;
    type: SearchType;
    profile: MusicProfile;
    containers: ArtistItem[];
    music: MusicItem[];
    musicHead?: MusicItem[];
    availableCount: number;
    filteredCount: number;
    versionFilteredCount: number;
    judgeTimedOut: boolean;
    songVersionJudgeTimedOut: boolean;
    pipeline?: SearchResult['pipeline'];
    startedAt: number;
    limit: number;
  }): SearchResult {
    const musicHead = input.musicHead ?? input.music.slice(0, input.limit);
    const containersBefore = input.type === 'podcast';
    const head = containersBefore
      ? [...input.containers, ...musicHead]
      : [...musicHead, ...input.containers];
    const merged = containersBefore
      ? [...input.containers, ...input.music]
      : [...input.music, ...input.containers];
    return {
      query: input.collection.query,
      page: input.page,
      type: input.type,
      head,
      merged,
      music: input.music,
      containers: input.containers,
      sourceCounts: countBySource(head),
      availableCount: input.availableCount,
      totalCount: merged.length,
      deadlineExceeded: input.collection.deadlineExceeded,
      judgeTimedOut: input.judgeTimedOut,
      songVersionJudgeTimedOut: input.songVersionJudgeTimedOut,
      filteredCount: input.filteredCount,
      versionFilteredCount: input.versionFilteredCount,
      searchMs: Date.now() - input.startedAt,
      ...(input.pipeline ? { pipeline: input.pipeline } : {}),
      sources: input.collection.sources,
    };
  }

  /** manifest 声明的歌词搜词源；空数组表示没有可用源（不要回退到硬编码平台名）。 */
  lyricsPlatforms(): string[] {
    return this.manager.lyricsPlatforms();
  }

  async close(): Promise<void> {
    await this.executor.close?.();
  }
}

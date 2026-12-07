/**
 * 订阅发现：名字/别名/关键词/标签四路检索 → 统一候选池 → 预览 → LLM listwise 排序 → 分桶。
 *
 * 确定性代码负责召回、变体、单集证据、预览与硬约束；LLM 只对 top N 判断
 * role/ownership/queryFit/musicFit/bucket。LLM 失败时回退极简召回分。
 * 查询数和预览/LLM 预算由 subscriptions.discovery.* 控制，避免平台风控。
 */
import type { SubscriptionTargetKind } from '@ayaka-music-pipe/plugin-sdk';
import type { TasteProfile } from '../../agent/taste/types.js';
import type { PluginManager } from '../../plugin-host/index.js';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import { normalizeText } from '../../search/text/normalize.js';
import { normalizeFolded } from '../../search/text/variants.js';
import { musicRatio } from '../dedupe.js';
import { getConfig } from '../../../config/index.js';
import { channelKindAdjustment } from './match.js';
import { RequestGate } from './gate.js';
import {
  buildDiscoveryPlan,
  type DiscoveryMode,
  type DiscoveryPlan,
} from './plan.js';
import { pickAliasQueries, type AliasSeed } from './alias.js';
import { collectEpisodeChannels } from './episode.js';
import { CandidatePool, type CandidateRecord, type DiscoveryOrigin } from './pool.js';
import { previewCandidates, seedLastPublished } from './preview.js';
import {
  activityOf,
  intentOf,
  scaleOf,
} from './scoring.js';
import type { LlmDiscoveryPlan } from './llm-plan.js';
import type { LlmRankInput, LlmRankResult } from './llm-rank.js';
import type {
  DiscoveredChannel,
  DiscoveryResult,
  SubscriptionDiscoveryConfig,
} from '../types.js';
import type { SubscriptionStore } from '../store.js';
import { uniqueQueries } from './query.js';

export interface DiscoveryDeps {
  searchAll(
    query: string,
    page: number,
    type: 'artist' | 'podcast',
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
  manager: PluginManager;
  store: SubscriptionStore;
  /** 品味档案（可选）：用于名字纠错、别名与已知男声过滤。 */
  taste?: { get(): TasteProfile } | null;
  /** MusicBrainz/UtaiteDB 别名查询（可选；失败时继续用平台别名）。 */
  lookupArtistAliases?: (query: string) => Promise<AliasSeed[]>;
  /** LLM Query Planner（可选；失败时回退 OpenCC/短语表变体）。 */
  planWithLlm?: (input: {
    query?: string;
    queries?: string[];
    mode?: DiscoveryMode;
    includeTalk?: boolean;
    taste?: { get(): TasteProfile } | null;
  }) => Promise<LlmDiscoveryPlan | null>;
  /** LLM listwise 排序（可选；失败时用 Phase 1 规则分桶）。 */
  rankWithLlm?: (input: LlmRankInput) => Promise<LlmRankResult | null>;
  config?: () => SubscriptionDiscoveryConfig;
  now?: () => number;
}

export interface DiscoveryProgress {
  (
    stage: 'plan' | 'search' | 'preview' | 'rank' | 'done',
    data?: Record<string, unknown>,
  ): void;
}

export interface DiscoveryInput {
  /** 单查询糖：网页只传 query；Agent 仍可传 queries。 */
  query?: string;
  queries?: string[];
  /** auto=自动识别类别；name=强制性人名；category=强制类别。 */
  mode?: DiscoveryMode;
  platforms?: string[];
  limit?: number;
  previewEpisodes?: number;
  /** 类别查询的标签种子（如 utaite / vtuber）；作为平台关键词兜底，结果只进 explorations。 */
  tags?: string[];
  /** 直接搜索频道名/简介的关键词（如 歌ってみた / 歌枠 / Vtuber）；结果只进 keywordChannels。 */
  keywords?: string[];
  includeTalk?: boolean;
  /** 声线意图：female 时过滤已知男声（unknown 保留）。 */
  vocal?: 'female' | 'male' | 'any';
}

const DEFAULT_DISCOVERY_CONFIG: SubscriptionDiscoveryConfig = {
  maxQueries: 8,
  maxAliases: 8,
  maxKeywords: 4,
  maxTags: 2,
  maxPreviews: 5,
  requestGapMs: 800,
  deadlineMs: 25_000,
  aliasLookup: true,
  aliasLookupTimeoutMs: 6_000,
  maxProviderAliases: 2,
  maxEpisodeSearches: 2,
  episodeLimit: 20,
  llm: {
    enabled: true,
    plannerTimeoutMs: 8_000,
    rankerTimeoutMs: 15_000,
    maxCandidates: 12,
    cacheTtlMs: 600_000,
  },
};

function configFromApp(): SubscriptionDiscoveryConfig {
  try {
    return getConfig().subscriptions.discovery;
  } catch {
    return DEFAULT_DISCOVERY_CONFIG;
  }
}

function kindOf(manager: PluginManager, platform: string): SubscriptionTargetKind | null {
  return manager.subscriptionTargetKind(platform);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`别名查询超时（${ms}ms）`)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function abortError(): Error {
  const error = new Error('订阅发现已取消');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/** 让阶段等待可被客户端断开打断；底层请求晚到的结果直接丢弃。 */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    function cleanup(): void {
      signal!.removeEventListener('abort', onAbort);
    }
    function onAbort(): void {
      cleanup();
      reject(abortError());
    }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err: unknown) => {
        cleanup();
        reject(err);
      },
    );
  });
}

/** 关键词频道的前置过滤：聚合/歌单/快报和明显不活跃的账号不送 judge。 */
function keywordEligible(candidate: CandidateRecord): boolean {
  const name = candidate.artist.name.trim();
  if (candidate.channelKind === 'playlist') return false;
  if (candidate.lowActivity) return false;
  if (name.length < 3) return false;
  if (/^(?:vtuber|vtubers?|歌|歌曲|歌ってみた|歌枠)$/i.test(name)) return false;
  if (/快报|快報|资讯|資訊|新闻|新聞|剪辑|剪輯|盘点|盤點|推荐|推薦|音乐人|音樂人/i.test(name)) {
    return false;
  }
  if (/^(?:vtuber|vtubers?)[【\[]|中转站/i.test(name)) return false;
  if (candidate.musicRatio !== undefined && candidate.musicRatio < 0.5) return false;
  return true;
}

function mergeLlmPlan(
  plan: DiscoveryPlan,
  llmPlan: LlmDiscoveryPlan | null,
  config: SubscriptionDiscoveryConfig,
): DiscoveryPlan {
  if (!llmPlan) return plan;
  const primary = plan.exact[0] ?? plan.keywords[0] ?? '';
  const primaryHasCjk = /[\u3040-\u30ff\u3400-\u9fff]/u.test(primary);
  const musicPhrase = /歌ってみた|歌枠|歌回|翻唱|cover|歌い手|唱见|唱見|vtuber|ボカロ/i;
  const extraExact: string[] = [];
  const extraKeywords: string[] = [];
  for (const variant of llmPlan.variants) {
    // “名字 + 歌ってみた”由单集证据路径单独补搜，不再作为频道关键词多打一次请求。
    if (musicPhrase.test(variant.text)) continue;
    // 中文查询下 romaji 变体通常只会引入另一批同名结果；保留日文/繁简/别名变体即可。
    if (variant.kind === 'romaji' && primaryHasCjk) continue;
    const normalized = normalizeText(variant.text);
    if (!normalized || plan.exact.some((query) => normalizeText(query) === normalized)) {
      continue;
    }
    // 防止把另一部同名作品（少女革命ウテナ）当成本名的检索变体：
    // 除显式 alias/translation 外，要求折叠后相等/包含或字符重合度足够高。
    if (variant.kind !== 'alias' && variant.kind !== 'translation') {
      const left = normalizeFolded(variant.text);
      const right = normalizeFolded(primary);
      const same = left === right || left.includes(right) || right.includes(left);
      if (!same && left && right) {
        const chars = new Set([...right]);
        const common = [...new Set([...left])].filter((char) => chars.has(char)).length;
        const overlap = common / Math.max(1, Math.min(left.length, right.length));
        if (overlap < 0.7) continue;
      }
    }
    if (extraExact.length < 2 && normalized !== normalizeText(primary)) {
      extraExact.push(variant.text);
    }
  }
  const exact = uniqueQueries([...plan.exact, ...extraExact], config.maxQueries);
  const keywords = uniqueQueries(
    [...plan.keywords, ...extraKeywords, ...llmPlan.keywords],
    config.maxKeywords,
  );
  const tags = [...new Set([...plan.tags, ...llmPlan.tags])].slice(0, config.maxTags);
  const mode: DiscoveryMode =
    llmPlan.intent === 'category'
      ? 'category'
      : plan.mode === 'category' && exact.length > 0
        ? 'name'
        : plan.mode;
  return { ...plan, mode, exact, keywords, tags };
}


function prelimScore(candidate: CandidateRecord, now: number, includeTalk: boolean): number {
  const keywordOnly =
    candidate.origins.has('keyword') &&
    !candidate.origins.has('exact') &&
    !candidate.origins.has('alias');
  const relevance = keywordOnly ? 15 : Math.max(candidate.nameMatch, 0) * 40;
  const adjustment = channelKindAdjustment({
    kind: candidate.channelKind,
    name: candidate.artist.name,
    verified: candidate.verified,
    ...(candidate.artist.fans !== undefined ? { fans: candidate.artist.fans } : {}),
  });
  return (
    relevance +
    activityOf(candidate.lastPublishedAt, now) * 20 +
    scaleOf(candidate.artist) * 10 +
    intentOf(candidate.artist, includeTalk) * 10 +
    adjustment.delta +
    (candidate.relation === 'self' ? 10 : candidate.relation === 'fan' ? -8 : 0) -
    (candidate.genderMismatch ? 8 : 0)
  );
}

export class SubscriptionDiscoveryService {
  constructor(private readonly deps: DiscoveryDeps) {}

  private config(): SubscriptionDiscoveryConfig {
    return this.deps.config?.() ?? configFromApp();
  }

  async discover(
    input: DiscoveryInput,
    options: { onStage?: DiscoveryProgress; signal?: AbortSignal } = {},
  ): Promise<DiscoveryResult> {
    const startedAt = Date.now();
    const signal = options.signal;
    throwIfAborted(signal);
    const config = this.config();
    const now = this.deps.now?.() ?? Date.now();
    const deadlineAt = startedAt + config.deadlineMs;
    const progress = options.onStage ?? (() => undefined);
    const platforms =
      input.platforms ??
      (() => {
        const all =
          typeof this.deps.manager.subscriptionPlatforms === 'function'
            ? this.deps.manager.subscriptionPlatforms()
            : [];
        if (typeof this.deps.manager.searchPlatforms !== 'function') return all;
        const searchable = new Set(this.deps.manager.searchPlatforms('artist'));
        return all.filter((platform) => searchable.has(platform));
      })();
    const limit = Math.max(1, Math.min(input.limit ?? 8, 24));
    const previewEpisodes = Math.max(0, Math.min(input.previewEpisodes ?? 2, 5));
    const errors: Record<string, string> = {};
    const taste = this.deps.taste ?? null;
    const rawQueries = input.queries?.length
      ? input.queries
      : input.query
        ? [input.query]
        : [];

    const plannerStartedAt = Date.now();
    progress('plan', { phase: 'start' });
    const llmPlan =
      config.llm.enabled && this.deps.planWithLlm && rawQueries.length > 0
        ? await abortable(
            this.deps.planWithLlm({
              ...(rawQueries.length > 1 ? { queries: rawQueries } : { query: rawQueries[0]! }),
              ...(input.mode ? { mode: input.mode } : {}),
              ...(input.includeTalk !== undefined ? { includeTalk: input.includeTalk } : {}),
              taste,
            }),
            signal,
          )
        : null;
    throwIfAborted(signal);
    const llmPlannerMs = Date.now() - plannerStartedAt;
    progress('plan', {
      phase: 'done',
      used: llmPlan !== null,
      ...(llmPlan?.intent ? { intent: llmPlan.intent } : {}),
      elapsedMs: llmPlannerMs,
    });

    const includeTalk = input.includeTalk ?? llmPlan?.includeTalk ?? false;
    const basePlan = buildDiscoveryPlan(
      {
        queries: rawQueries,
        ...(input.keywords ? { keywords: input.keywords } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
      },
      taste,
      config,
    );
    const plan = mergeLlmPlan(basePlan, llmPlan, config);
    const pool = new CandidatePool();
    const searchGate = new RequestGate(config.requestGapMs, deadlineAt);
    const previewGate = new RequestGate(config.requestGapMs, deadlineAt);
    let searches = 0;
    let previewed = 0;
    let judged = 0;
    let judgeTimedOut = false;
    let blockedPlatforms = new Set<string>();
    let aliasLookups = 0;
    let providerAliases = 0;
    let episodeSearches = 0;
    let episodeMatches = 0;
    const searchedKeys = new Set<string>();

    const searchArtist = async (
      query: string,
      origin: DiscoveryOrigin,
      options: {
        tag?: string;
        aliasSource?: string;
        aliasStrong?: boolean;
        platforms?: string[];
        /** 类别标签搜索：按平台关键词取频道，不要求频道名命中标签。 */
        allowLowMatch?: boolean;
      } = {},
    ): Promise<boolean> => {
      if (signal?.aborted) return false;
      const targetPlatforms = options.platforms ?? platforms;
      const queryKey = `${normalizeText(query)}|${targetPlatforms.slice().sort().join(',')}`;
      if (searchedKeys.has(queryKey)) return true;
      if (!(await searchGate.ready())) return false;
      if (signal?.aborted) return false;
      searchedKeys.add(queryKey);
      searches += 1;
      try {
        const result = await this.deps.searchAll(query, 1, 'artist', targetPlatforms, {
          limit: 20,
          includeTail: false,
          profile: 'agent',
          ...(signal ? { signal } : {}),
        });
        if (signal?.aborted) return false;
        for (const source of result.sources) {
          if (source.status !== 'ok' && source.error) {
            errors[`${origin}:${source.platform}`] = source.error;
          }
        }
        for (const artist of result.containers) {
          const kind = kindOf(this.deps.manager, artist.platform);
          if (!kind) continue;
          pool.add({
            artist,
            kind,
            origin,
            query,
            ...(options.tag ? { tag: options.tag } : {}),
            ...(options.aliasSource ? { aliasSource: options.aliasSource } : {}),
            ...(options.aliasStrong ? { aliasStrong: true } : {}),
            ...(options.allowLowMatch ? { allowLowMatch: true } : {}),
            ...(input.vocal ? { vocal: input.vocal } : {}),
            taste,
          });
        }
        return true;
      } catch (err) {
        if (signal?.aborted) return false;
        errors[`${origin}:${query}`] = err instanceof Error ? err.message : String(err);
        return true;
      }
    };

    for (const query of plan.exact) {
      if (!(await searchArtist(query, 'exact'))) break;
    }
    throwIfAborted(signal);

    for (const alias of plan.aliases) {
      if (
        !(await searchArtist(alias.query, 'alias', {
          aliasSource: alias.source,
          aliasStrong: true,
        }))
      ) {
        break;
      }
    }
    throwIfAborted(signal);

    const hasSelfMatch = (): boolean =>
      pool.values().some(
        (candidate) => candidate.nameMatch >= 0.85 && candidate.relation === 'self',
      );

    // 免费外部别名：只在直接搜索没有高置信本人匹配时查一次 MusicBrainz/UtaiteDB，
    // 用来桥接 SampleArtist ↔ サンプル歌手、SampleGroup ↔ ヒメヒナ 这类跨写法。
    const providerSeeds: AliasSeed[] = [];
    if (
      plan.mode !== 'category' &&
      config.aliasLookup &&
      this.deps.lookupArtistAliases &&
      !hasSelfMatch()
    ) {
      for (const query of plan.exact.slice(0, 2)) {
        throwIfAborted(signal);
        aliasLookups += 1;
        try {
          const hits = await abortable(
            withTimeout(
              this.deps.lookupArtistAliases(query),
              config.aliasLookupTimeoutMs,
            ),
            signal,
          );
          for (const hit of hits) {
            providerSeeds.push({
              name: hit.name,
              aliases: hit.aliases,
              source: `外部别名（${hit.source}）`,
            });
          }
        } catch (err) {
          errors[`aliases:${query}`] = err instanceof Error ? err.message : String(err);
        }
      }
      if (providerSeeds.length > 0) {
        const providerQueries = pickAliasQueries(
          plan.exact[0] ?? '',
          providerSeeds,
          config.maxProviderAliases,
        );
        providerAliases += providerQueries.length;
        for (const alias of providerQueries) {
          if (!(await searchArtist(alias.query, 'alias', { aliasSource: alias.source }))) break;
        }
      }
    }
    throwIfAborted(signal);

    // 平台译名（网易云 transNames）只在“还没找到本人”的平台上补搜：
    // SampleGroup 在 B 站没有名字匹配时，用网易云别名 示例组合 找到官方 UP。
    if (plan.mode !== 'category' && plan.exact.length > 0) {
      const matchedPlatforms = new Set(
        pool
          .values()
          .filter((candidate) => candidate.nameMatch >= 0.85 && candidate.relation === 'self')
          .map((candidate) => candidate.artist.platform),
      );
      const missingPlatforms = platforms.filter((platform) => !matchedPlatforms.has(platform));
      if (missingPlatforms.length > 0) {
        const platformSeeds: AliasSeed[] = pool
          .values()
          .filter(
            (candidate) =>
              candidate.nameMatch >= 0.85 &&
              (candidate.artist.aliases?.length ?? 0) > 0,
          )
          .map((candidate) => ({
            name: candidate.artist.name,
            aliases: candidate.artist.aliases,
            source: `平台别名（${candidate.artist.platform}）`,
          }));
        const seeds = [...platformSeeds, ...providerSeeds];
        let aliasSearches = 0;
        for (const platform of missingPlatforms) {
          if (aliasSearches >= config.maxAliases) break;
          const aliases = pickAliasQueries(
            plan.exact[0] ?? '',
            seeds,
            Math.min(2, config.maxAliases - aliasSearches),
          );
          for (const alias of aliases) {
            aliasSearches += 1;
            if (
              !(await searchArtist(alias.query, 'alias', {
                aliasSource: alias.source,
                aliasStrong: true,
                platforms: [platform],
              }))
            ) {
              break;
            }
          }
        }
      }
    }

    for (const keyword of plan.keywords) {
      if (!(await searchArtist(keyword, 'keyword'))) break;
    }

    // 标签探索走平台关键词搜索；结果仍只进 explorations，不混入精确名字候选。
    // 日文场景名由 plan.keywords 覆盖，这里主要兜底英文标签。
    for (const tag of plan.tags.slice(0, config.maxTags)) {
      if (!(await searchArtist(tag, 'tag', { tag, allowLowMatch: true }))) break;
    }
    throwIfAborted(signal);

    // 单集证据：名字本身没有官方账号时（或只有粉丝搬运时），从播客单集反查频道。
    // 只对 name 模式、且受 maxEpisodeSearches 预算限制；查询用「名字」+「名字 歌ってみた」。
    if (
      plan.mode === 'name' &&
      config.maxEpisodeSearches > 0 &&
      plan.exact.length > 0
    ) {
      const podcastPlatforms =
        typeof this.deps.manager.searchPlatforms === 'function'
          ? this.deps.manager.searchPlatforms('podcast')
          : platforms;
      const aliasValues = [
        ...new Set([
          ...plan.aliases.map((alias) => alias.query),
          ...providerSeeds.flatMap((seed) => [seed.name, ...(seed.aliases ?? [])]),
          ...pool
            .values()
            .filter((candidate) => candidate.nameMatch >= 0.85)
            .flatMap((candidate) => [candidate.artist.name, ...(candidate.artist.aliases ?? [])]),
        ]),
      ];
      // 先搜原始名字的变体（如 示例企划/示例企劃），再用「名字 + 歌ってみた」
      // 补一次；预算固定时优先保证变体能命中。
      const episodeQueries = [...new Set([
        ...plan.exact,
        ...plan.exact.map((query) => `${query} 歌ってみた`),
      ])].slice(0, config.maxEpisodeSearches);
      for (const episodeQuery of episodeQueries) {
        if (signal?.aborted) break;
        if (!(await searchGate.ready())) break;
        if (signal?.aborted) break;
        episodeSearches += 1;
        try {
          const result = await this.deps.searchAll(episodeQuery, 1, 'podcast', podcastPlatforms, {
            limit: config.episodeLimit,
            includeTail: false,
            raw: true,
            episodesOnly: true,
            ...(signal ? { signal } : {}),
          });
          if (signal?.aborted) break;
          const evidence = collectEpisodeChannels(
            plan.exact[0]!,
            [...plan.exact.slice(1), ...aliasValues],
            result.music,
          );
          episodeMatches += evidence.reduce(
            (sum, entry) => sum + Math.max(entry.matchCount, entry.albumStrongHit ? 1 : 0),
            0,
          );
          for (const entry of evidence) {
            const kind = kindOf(this.deps.manager, entry.platform);
            if (!kind) continue;
            const record = pool.add({
              artist: {
                platform: entry.platform,
                id: entry.id,
                name: entry.name,
                ...(entry.ownerName ? { ownerName: entry.ownerName } : {}),
                ...(entry.worksCount !== undefined ? { worksCount: entry.worksCount } : {}),
                ...(entry.fans !== undefined ? { fans: entry.fans } : {}),
                kind,
              },
              kind,
              origin: 'episode',
              query: plan.exact[0]!,
              allowLowMatch: true,
              evidence: entry.evidence,
              matchCount: entry.matchCount,
              albumStrongHit: entry.albumStrongHit,
              latest: entry.episodes,
              ...(entry.lastPublishedAt !== undefined
                ? { lastPublishedAt: entry.lastPublishedAt }
                : {}),
              ...(input.vocal ? { vocal: input.vocal } : {}),
              taste,
            });
            if (record) {
              record.evidence = entry.evidence.slice(0, 6);
              record.matchCount = Math.max(record.matchCount ?? 0, entry.matchCount);
              if (entry.albumStrongHit) record.albumStrongHit = true;
              record.musicRatio = musicRatio(entry.episodes);
            }
          }
        } catch (err) {
          if (signal?.aborted) break;
          errors[`episodes:${episodeQuery}`] = err instanceof Error ? err.message : String(err);
        }
      }
    }
    throwIfAborted(signal);

    for (const candidate of pool.values()) seedLastPublished(candidate);
    progress('search', {
      phase: 'done',
      searches,
      episodeSearches,
      episodeMatches,
      candidates: pool.size,
    });

    const byPrelim = pool
      .values()
      .sort((a, b) => prelimScore(b, now, includeTalk) - prelimScore(a, now, includeTalk));
    // 单集反查拿到的频道也预览一次最新节目：否则卡片上的“最近更新/最新节目”
    // 用的是搜索结果里的旧单集，而不是频道真实的最新一期。
    const episodePreviewTargets = byPrelim
      .filter(
        (candidate) =>
          candidate.origins.has('episode') &&
          candidate.albumStrongHit &&
          !candidate.latestError,
      )
      .slice(0, 2);
    const otherPreviewTargets = byPrelim
      .filter((candidate) => !candidate.origins.has('episode'))
      .slice(0, Math.max(0, config.maxPreviews - episodePreviewTargets.length));
    const previewTargets = [...episodePreviewTargets, ...otherPreviewTargets];
    throwIfAborted(signal);
    progress('preview', { phase: 'start', candidates: previewTargets.length });
    const previewResult = await previewCandidates(previewTargets, {
      manager: this.deps.manager,
      gate: previewGate,
      previewEpisodes,
      errors,
      ...(signal ? { signal } : {}),
    });
    throwIfAborted(signal);
    previewed = previewResult.previewed;
    blockedPlatforms = previewResult.blockedPlatforms;
    progress('preview', {
      phase: 'done',
      previewed,
      blockedPlatforms: [...blockedPlatforms],
    });

    let llmRank: LlmRankResult | null = null;
    // listwise 排序的候选：优先所有单集反查频道 + 精确名字候选，再按召回分补足。
    const priority = [
      ...byPrelim.filter((candidate) => candidate.origins.has('episode')),
      ...byPrelim.filter(
        (candidate) =>
          !candidate.origins.has('episode') && candidate.nameMatch >= 0.85,
      ),
    ];
    const rest = byPrelim.filter((candidate) => !priority.includes(candidate));
    const llmTargets = [...priority, ...rest].slice(0, config.llm.maxCandidates);
    if (
      config.llm.enabled &&
      this.deps.rankWithLlm &&
      llmTargets.length > 0 &&
      Date.now() < deadlineAt - 500
    ) {
      throwIfAborted(signal);
      const rankStartedAt = Date.now();
      progress('rank', { phase: 'start', candidates: llmTargets.length });
      llmRank = await abortable(
        this.deps.rankWithLlm({
          query: plan.exact[0] ?? rawQueries[0] ?? '',
          ...(llmPlan?.intent ? { intent: llmPlan.intent } : {}),
          ...(input.vocal ? { vocal: input.vocal } : {}),
          includeTalk,
          candidates: llmTargets.map((candidate) => ({
            key: `${candidate.artist.platform}:${candidate.artist.id}`,
            name: candidate.artist.name,
            platform: candidate.artist.platform,
            kind: candidate.kind,
            ...(candidate.artist.ownerName
              ? { ownerName: candidate.artist.ownerName }
              : {}),
            ...(candidate.artist.description
              ? { description: candidate.artist.description }
              : {}),
            ...(candidate.artist.categories
              ? { categories: candidate.artist.categories }
              : {}),
            ...(candidate.artist.worksCount !== undefined
              ? { worksCount: candidate.artist.worksCount }
              : {}),
            ...(candidate.artist.fans !== undefined
              ? { fans: candidate.artist.fans }
              : {}),
            ...(candidate.lastPublishedAt !== undefined
              ? { lastPublishedAt: candidate.lastPublishedAt }
              : {}),
            latestTitles: candidate.latest.map((item) => item.title).slice(0, 5),
            ...(candidate.evidence ? { evidence: candidate.evidence.slice(0, 3) } : {}),
            nameMatch: candidate.nameMatch,
            relation: candidate.relation,
            role: candidate.role,
            ownership: candidate.ownership,
            origins: [...candidate.origins],
            ...(candidate.sourceQueries.size > 0
              ? { sourceQuery: [...candidate.sourceQueries][0] }
              : {}),
          })),
        }),
        signal,
      );
      throwIfAborted(signal);
      judged = llmRank?.verdicts.size ?? 0;
      judgeTimedOut = llmRank?.timedOut ?? false;
      progress('rank', {
        phase: 'done',
        used: llmRank !== null,
        verdicts: judged,
        elapsedMs: Date.now() - rankStartedAt,
      });
      if (!llmRank) errors.rank = 'LLM 排序失败/超时，已回退召回分';
    }

    const finalize = (candidate: CandidateRecord): DiscoveredChannel => {
      const key = `${candidate.artist.platform}:${candidate.artist.id}`;
      const verdict = llmRank?.verdicts.get(key);
      const role: 'creator' | 'collection' | 'related' = verdict
        ? verdict.role === 'unrelated'
          ? 'related'
          : verdict.role
        : candidate.role;
      const ownership = verdict?.ownership ?? candidate.ownership;
      const semantic =
        verdict !== undefined
          ? {
              creator:
                verdict.role === 'creator'
                  ? 1
                  : verdict.role === 'collection'
                    ? 0.7
                    : 0.2,
              content: verdict.musicFit,
              target: verdict.queryFit,
              keep: verdict.bucket !== 'reject',
              reason: verdict.reason,
            }
          : candidate.semantic;
      const activity = activityOf(candidate.lastPublishedAt, now);
      const ratio = candidate.musicRatio ?? (candidate.latest.length > 0 ? 0.5 : 0.3);
      const scale = scaleOf(candidate.artist);
      const intent = intentOf(candidate.artist, includeTalk);
      const adjustment = channelKindAdjustment({
        kind: candidate.channelKind,
        name: candidate.artist.name,
        verified: candidate.verified,
        ...(candidate.artist.fans !== undefined ? { fans: candidate.artist.fans } : {}),
      });
      const fansBonus = (candidate.artist.fans ?? 0) >= 10_000 ? 3 : 0;
      const keywordOnly =
        candidate.origins.has('keyword') &&
        !candidate.origins.has('exact') &&
        !candidate.origins.has('alias');
      const relevance = keywordOnly ? 12 : candidate.nameMatch * 40;
      const collectionBonus =
        candidate.origins.has('episode') && candidate.role === 'collection'
          ? candidate.albumStrongHit
            ? 8
            : 4
          : 0;
      const score =
        relevance +
        activity * (keywordOnly ? 25 : 20) +
        ratio * (keywordOnly ? 28 : 20) +
        scale * (keywordOnly ? 15 : 10) +
        intent * (keywordOnly ? 15 : 10) +
        adjustment.delta +
        fansBonus +
        collectionBonus +
        (candidate.relation === 'self' ? 10 : candidate.relation === 'fan' ? -8 : 0) -
        (candidate.genderMismatch ? 8 : 0);
      const reasons: string[] = [];
      if (keywordOnly) reasons.push(`关键词：${[...candidate.sourceQueries][0] ?? ''}`);
      else if (candidate.matchedAlias) reasons.push(`别名匹配：${candidate.matchedAlias}`);
      else if (candidate.nameMatch >= 0.85) reasons.push('名称高度匹配');
      else if (candidate.nameMatch >= 0.6) reasons.push('名称部分匹配');
      if (candidate.role === 'collection') reasons.push('合集/频道，不是创作者本人账号');
      else if (candidate.relation === 'fan') reasons.push('粉丝/搬运频道，不是本人');
      if (candidate.artist.ownerName && candidate.artist.ownerName !== candidate.artist.name) {
        reasons.push(`上传者：${candidate.artist.ownerName}`);
      }
      if (candidate.matchCount) reasons.push(`收录 ${candidate.matchCount} 条相关节目`);
      if (candidate.albumStrongHit) reasons.push('频道名去装饰后精确匹配');
      if (activity >= 0.75) reasons.push('近期有更新');
      else if (activity <= 0.2) reasons.push('更新较少');
      if (!verdict) {
        if (ratio >= 0.7) reasons.push('最新内容以音乐为主');
        else if (candidate.latest.length > 0) reasons.push('最新内容音乐占比一般');
        else if (candidate.latestError) reasons.push('最新内容未验证');
        if ((candidate.artist.fans ?? 0) >= 10_000) reasons.push('订阅/粉丝量较高');
        if (intent >= 1) reasons.push('命中歌い手/VTuber/音乐关键词');
        if (adjustment.reason) reasons.push(adjustment.reason);
      }
      if (candidate.aliasSource) reasons.push(`关联：${candidate.aliasSource}`);
      if (candidate.latest[0]) reasons.push(`最新：${candidate.latest[0].title}`);
      const sourceTag = [...candidate.sourceTags][0];
      if (sourceTag) reasons.push(`来自 ${sourceTag} 标签`);
      if (candidate.latestError) reasons.push(candidate.latestError);
      const existing = this.deps.store.getSubscriptionByTarget(
        candidate.artist.platform,
        candidate.kind,
        candidate.artist.id,
      );
      const sourceQuery = [...candidate.sourceQueries][0];
      return {
        platform: candidate.artist.platform,
        kind: candidate.kind,
        targetId: candidate.artist.id,
        name: candidate.artist.name,
        ...(candidate.artist.avatar ? { avatar: candidate.artist.avatar } : {}),
        ...(candidate.artist.description ? { description: candidate.artist.description } : {}),
        ...(candidate.artist.fans !== undefined ? { fans: candidate.artist.fans } : {}),
        ...(candidate.artist.worksCount !== undefined
          ? { worksCount: candidate.artist.worksCount }
          : {}),
        ...(candidate.lastPublishedAt !== undefined
          ? { lastPublishedAt: candidate.lastPublishedAt }
          : {}),
        ...(candidate.musicRatio !== undefined ? { musicRatio: candidate.musicRatio } : {}),
        score: Math.round(Math.max(0, Math.min(100, score)) * 10) / 10,
        reasons: [...new Set(reasons)].slice(0, 6),
        latest: candidate.latest,
        alreadySubscribed: existing !== null,
        ...(existing
          ? {
              subscriptionId: existing.id,
              ...(existing.group_id ? { groupId: existing.group_id } : {}),
            }
          : {}),
        ...(sourceQuery ? { sourceQuery } : {}),
        ...(sourceTag ? { sourceTag } : {}),
        nameMatch: Math.round(candidate.nameMatch * 100) / 100,
        channelKind: candidate.channelKind,
        relation: candidate.relation,
        role,
        ownership,
        ...(candidate.matchedAlias ? { matchedAlias: candidate.matchedAlias } : {}),
        ...(candidate.artist.ownerName ? { ownerName: candidate.artist.ownerName } : {}),
        ...(candidate.artist.aliases ? { aliases: candidate.artist.aliases } : {}),
        ...(candidate.evidence ? { evidence: candidate.evidence } : {}),
        ...(candidate.matchCount !== undefined ? { matchCount: candidate.matchCount } : {}),
        ...(candidate.verified ? { verified: true } : {}),
        ...(candidate.latestError ? { latestError: candidate.latestError } : {}),
        ...(candidate.lowActivity ? { lowActivity: true } : {}),
        ...(semantic ? { semantic } : {}),
        ...(verdict
          ? {
              llm: {
                role,
                ownership: verdict.ownership,
                queryFit: verdict.queryFit,
                musicFit: verdict.musicFit,
                confidence: verdict.confidence,
                bucket: verdict.bucket,
                reason: verdict.reason,
                ...(llmRank?.model ? { model: llmRank.model } : {}),
                ...(llmRank?.promptVersion
                  ? { promptVersion: llmRank.promptVersion }
                  : {}),
              },
            }
          : {}),
      };
    };

    throwIfAborted(signal);
    const all = pool.values().map(finalize).sort((a, b) => b.score - a.score);
    const used = new Set<string>();
    const take = (candidate: DiscoveredChannel): boolean => {
      const key = `${candidate.platform}:${candidate.targetId}`;
      if (used.has(key)) return false;
      used.add(key);
      return true;
    };
    const isEpisodeCollection = (candidate: DiscoveredChannel): boolean => {
      const record = pool.get(`${candidate.platform}:${candidate.targetId}`);
      return (
        record !== undefined &&
        record.origins.has('episode') &&
        candidate.kind === 'podcast_channel' &&
        candidate.role === 'collection' &&
        (candidate.nameMatch ?? 0) >= 0.85
      );
    };

    const baseCandidates = all
      .filter((candidate) => candidate.nameMatch !== undefined && candidate.nameMatch >= 0.85)
      .filter((candidate) => {
        const episodeCollection = isEpisodeCollection(candidate);
        return (
          (candidate.relation === 'self' || episodeCollection) &&
          (!candidate.lowActivity || episodeCollection) &&
          candidate.score >= 35 &&
          // 同名小歌手（<20 首、无别名、无粉丝）不占主候选；它们留在 fuzzy/隐藏里。
          (candidate.kind !== 'artist' ||
            candidate.matchedAlias !== undefined ||
            (candidate.worksCount ?? 0) >= 20 ||
            (candidate.fans ?? 0) >= 1_000 ||
            candidate.verified === true) &&
          (candidate.musicRatio === undefined ||
            candidate.musicRatio >= (episodeCollection ? 0.4 : 0.5)) &&
          (!candidate.semantic || candidate.semantic.keep)
        );
      })
      .filter((candidate) => {
        const record = pool.get(`${candidate.platform}:${candidate.targetId}`);
        if (!record || record.genderMismatch) return false;
        if (isEpisodeCollection(candidate)) return true;
        if (record.origins.has('exact') || record.aliasStrong) return true;
        // 外部 provider 别名没有平台译名可信：只有“别名本身精确命中 + 账号规模足够”才进候选，
        // 否则放 fuzzy（SampleArtist → サンプル歌手 会命中；随机 Himawari 小号不会冒充）。
        return (
          record.origins.has('alias') &&
          (candidate.nameMatch ?? 0) >= 0.95 &&
          (candidate.worksCount ?? 0) >= 50
        );
      })
      .filter(take)
      .slice(0, limit);

    const baseFuzzy = all
      .filter((candidate) => {
        const record = pool.get(`${candidate.platform}:${candidate.targetId}`);
        if (!record) return false;
        if (record.origins.has('episode')) return false;
        if (!record.origins.has('exact') && !record.origins.has('alias')) return false;
        if (candidate.score < 30) return false;
        if (candidate.semantic && !candidate.semantic.keep) return false;
        return (
          (candidate.nameMatch ?? 0) >= 0.5 &&
          (record.origins.has('alias') ||
            (candidate.nameMatch ?? 0) < 0.85 ||
            candidate.relation !== 'self' ||
            candidate.lowActivity === true ||
            (candidate.musicRatio !== undefined && candidate.musicRatio < 0.5) ||
            record.genderMismatch)
        );
      })
      .map((candidate) => ({
        ...candidate,
        reasons: [
          ...new Set([
            ...candidate.reasons,
            ...(candidate.lowActivity ? ['低活跃/小频道，需确认'] : []),
            ...(candidate.musicRatio !== undefined && candidate.musicRatio < 0.5
              ? ['最新内容音乐占比低']
              : []),
            ...(pool.get(`${candidate.platform}:${candidate.targetId}`)?.genderMismatch
              ? ['简介/名称疑似男声，需确认声线']
              : []),
            '名字相近，需确认是不是同一个人',
          ]),
        ].slice(0, 6),
      }))
      .filter(take)
      .slice(0, limit);

    const baseKeywordChannels = all
      .filter((candidate) => {
        const record = pool.get(`${candidate.platform}:${candidate.targetId}`);
        if (!record || !record.origins.has('keyword') || record.origins.has('episode')) return false;
        if (record.origins.has('exact') || record.origins.has('alias')) return false;
        if (!keywordEligible(record)) return false;
        return candidate.score >= 30 && (!candidate.semantic || candidate.semantic.keep);
      })
      .filter(take)
      .slice(0, limit);

    const baseExplorations = all
      .filter((candidate) => {
        const record = pool.get(`${candidate.platform}:${candidate.targetId}`);
        return (
          record !== undefined &&
          record.origins.has('tag') &&
          !record.origins.has('episode') &&
          (!record.semantic || record.semantic.keep)
        );
      })
      .filter(take)
      .slice(0, limit);

    const baseEpisodeChannels = all
      .filter((candidate) => {
        const record = pool.get(`${candidate.platform}:${candidate.targetId}`);
        return record !== undefined && record.origins.has('episode');
      })
      .sort(
        (a, b) =>
          (b.matchCount ?? 0) - (a.matchCount ?? 0) ||
          (b.score ?? 0) - (a.score ?? 0),
      )
      .filter(take)
      .slice(0, limit);

    const exactSelfCount = all.filter(
      (candidate) => candidate.relation === 'self' && (candidate.nameMatch ?? 0) >= 0.85,
    ).length;
    const ambiguous =
      plan.mode === 'name' &&
      plan.exact.length === 1 &&
      (plan.exact[0]?.length ?? 0) <= 6 &&
      exactSelfCount >= 4;

    const keyOf = (candidate: DiscoveredChannel): string =>
      `${candidate.platform}:${candidate.targetId}`;
    const baseBuckets = new Map<
      string,
      'candidate' | 'fuzzy' | 'keyword' | 'exploration' | 'episode'
    >();
    for (const candidate of baseCandidates) baseBuckets.set(keyOf(candidate), 'candidate');
    for (const candidate of baseFuzzy) baseBuckets.set(keyOf(candidate), 'fuzzy');
    for (const candidate of baseKeywordChannels) baseBuckets.set(keyOf(candidate), 'keyword');
    for (const candidate of baseExplorations) baseBuckets.set(keyOf(candidate), 'exploration');
    for (const candidate of baseEpisodeChannels) baseBuckets.set(keyOf(candidate), 'episode');

    const llmOrder = new Map((llmRank?.order ?? []).map((key, index) => [key, index]));
    const buckets = {
      candidates: [] as DiscoveredChannel[],
      fuzzy: [] as DiscoveredChannel[],
      keywordChannels: [] as DiscoveredChannel[],
      explorations: [] as DiscoveredChannel[],
      episodeChannels: [] as DiscoveredChannel[],
      rejected: [] as DiscoveredChannel[],
    };

    for (const candidate of all) {
      const key = keyOf(candidate);
      const verdict = llmRank?.verdicts.get(key);
      let bucket: keyof typeof buckets | null = null;
      if (verdict) {
        if (verdict.bucket === 'candidate') bucket = 'candidates';
        else if (verdict.bucket === 'needs_confirmation') bucket = 'fuzzy';
        else if (verdict.bucket === 'reject') bucket = 'rejected';
        else {
          const origins = pool.get(key)?.origins;
          bucket = origins?.has('episode')
            ? 'episodeChannels'
            : origins?.has('keyword')
              ? 'keywordChannels'
              : origins?.has('tag')
                ? 'explorations'
                : 'fuzzy';
        }
      } else {
        const defaultBucket = baseBuckets.get(key);
        if (defaultBucket === 'candidate') bucket = 'candidates';
        else if (defaultBucket === 'fuzzy') bucket = 'fuzzy';
        else if (defaultBucket === 'keyword') bucket = 'keywordChannels';
        else if (defaultBucket === 'exploration') bucket = 'explorations';
        else if (defaultBucket === 'episode') bucket = 'episodeChannels';
      }
      if (bucket) buckets[bucket].push(candidate);
    }

    const sortBucket = (items: DiscoveredChannel[]): DiscoveredChannel[] =>
      items.sort((a, b) => {
        const left = llmOrder.get(keyOf(a));
        const right = llmOrder.get(keyOf(b));
        if (left !== undefined || right !== undefined) {
          return (left ?? 999) - (right ?? 999);
        }
        return b.score - a.score;
      });

    const candidates = sortBucket(buckets.candidates).slice(0, limit);
    const fuzzy = sortBucket(buckets.fuzzy).slice(0, limit);
    const keywordChannels = sortBucket(buckets.keywordChannels).slice(0, limit);
    const explorations = sortBucket(buckets.explorations).slice(0, limit);
    const episodeChannels = sortBucket(buckets.episodeChannels).slice(0, limit);
    const rejectedTotal = buckets.rejected.length;
    const rejected = sortBucket(buckets.rejected).slice(0, Math.max(limit, 8));

    const visibleKeys = new Set(
      [
        ...candidates,
        ...fuzzy,
        ...keywordChannels,
        ...explorations,
        ...episodeChannels,
        ...rejected,
      ].map(keyOf),
    );
    const hiddenLowScore = all.filter((candidate) => !visibleKeys.has(keyOf(candidate))).length;
    const notes: string[] = [];
    if (plan.corrections.length > 0) {
      notes.push(
        ...plan.corrections.map((entry) => `「${entry.from}」未直接命中，已按「${entry.to}」搜索`),
      );
    }
    if (hiddenLowScore > 0) {
      notes.push(`已隐藏 ${hiddenLowScore} 个名字相似但活跃度/内容质量过低或语义不符的候选。`);
    }
    if (rejectedTotal > 0) {
      notes.push(`LLM 判定 ${rejectedTotal} 个候选不相关/非音乐，已折叠在“更多结果”。`);
    }
    if (ambiguous) {
      notes.push(
        `「${plan.exact[0]}」同名/别名账号较多，建议补充日文名/平台/代表曲确认。`,
      );
    }
    if (candidates.length === 0 && fuzzy.length > 0) {
      notes.push('没有高置信精确匹配；下面是名字相近或关联艺人的候选，请确认是不是同一个人。');
    }
    if (candidates.length === 0 && fuzzy.length === 0 && plan.exact.length > 0) {
      notes.push('没有找到与输入名字足够接近的频道；可换一个更完整的名字，或看下方同类探索。');
    }
    if (episodeChannels.length > 0) {
      notes.push(
        `另列出 ${episodeChannels.length} 个收录了该名字节目的频道；它们不是创作者本人，订阅前请确认。`,
      );
    }
    if (plan.tags.length > 0 && explorations.length === 0) notes.push('标签探索没有找到匹配频道。');
    if (plan.keywords.length > 0 && keywordChannels.length === 0) {
      notes.push('频道关键词没有找到音乐型频道；可以换更具体的词（如 歌枠、歌ってみた、Vtuber）。');
    }
    if (Object.keys(errors).length > 0) notes.push('部分检索/预览失败；候选只包含成功来源。');
    if (judgeTimedOut) notes.push('LLM 排序超时，部分候选已回退召回分。');
    else if (config.llm.enabled && llmRank === null) {
      notes.push('LLM 排序不可用，已回退召回分。');
    }
    if (blockedPlatforms.size > 0) {
      notes.push(`平台风控，已停止预览：${[...blockedPlatforms].join('、')}。`);
    }
    if (
      candidates.length === 0 &&
      episodeChannels.length === 0 &&
      explorations.length === 0 &&
      plan.exact.length === 0 &&
      plan.keywords.length === 0 &&
      plan.tags.length === 0
    ) {
      notes.push('需要至少一个具体名字/检索词。');
    }

    return {
      candidates,
      rejected,
      fuzzy,
      explorations,
      keywordChannels,
      episodeChannels,
      queries: plan.exact,
      keywords: plan.keywords,
      mode: plan.mode,
      ...(ambiguous ? { ambiguous: true } : {}),
      ...(plan.corrections.length > 0 ? { correctedQueries: plan.corrections } : {}),
      ...(llmRank?.clarification || llmPlan?.clarification
        ? { clarification: llmRank?.clarification ?? llmPlan?.clarification }
        : {}),
      llm: {
        enabled: config.llm.enabled,
        planner: llmPlan !== null,
        ranker: llmRank !== null,
        fallback: config.llm.enabled && llmRank === null,
        ...(llmRank?.model || llmPlan?.model
          ? { model: llmRank?.model ?? llmPlan?.model }
          : {}),
        plannerMs: llmPlannerMs,
        ...(llmRank?.elapsedMs !== undefined ? { rankerMs: llmRank.elapsedMs } : {}),
        candidates: llmRank?.verdicts.size ?? 0,
        ...(llmRank?.cached ? { cached: true } : {}),
      },
      errors,
      ...(notes.length > 0 ? { notes: notes.join('；').replace(/。；/g, '；') } : {}),
      diagnostics: {
        searches,
        previews: previewed,
        judged,
        judgeTimedOut,
        blockedPlatforms: [...blockedPlatforms],
        elapsedMs: Date.now() - startedAt,
        aliasLookups,
        providerAliases,
        episodeSearches,
        episodeMatches,
        queries: {
          exact: plan.exact.length,
          alias: plan.aliases.length,
          keyword: plan.keywords.length,
          tag: plan.tags.length,
        },
      },
    };
  }
}

import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LlmChat } from '../../llm/gateway.js';
import type { PluginManager } from '../../plugin-host/index.js';
import type { SearchService } from '../../search/sources/service.js';
import { getConfig, type AyakaConfig } from '../../../config/index.js';
import { getLogger } from '../../logging.js';
import {
  LYRICS_PLAN_VERSION,
  LyricsMatchEngine,
  LyricsQueryPlanner,
  type LyricsCandidate,
  type LyricsCandidateMatch,
  type LyricsIdentity,
  type LyricsMatchCacheStore,
  type LyricsPlan,
} from '../match/index.js';
import { DirectPluginSource } from './direct.js';
import { LrcApiSource } from './lrcapi.js';
import { LrclibSource } from './lrclib.js';
import { CrossSource } from './cross-source.js';
import type {
  LyricsProvider,
  LyricsResolveOptions,
  LyricsResolveResult,
  LyricsResolver,
  LyricsSourceResult,
  LyricsSourceStatus,
} from './types.js';
import { buildResult } from './util.js';

const logger = getLogger('lyrics-sources');

type ManagerLike = Pick<PluginManager, 'getLyric'>;
type SearchLike = Pick<SearchService, 'search' | 'lyricsPlatforms'>;
type LyricsConfig = AyakaConfig['lyrics'];

export interface LyricsSourceRegistryOptions {
  manager: ManagerLike;
  search: SearchLike;
  llm: LlmChat;
  config?: () => LyricsConfig;
  /** Library 直接实现；无缓存时 plan 仍可用，只是每次重算。 */
  cache?: LyricsMatchCacheStore;
}

/**
 * 歌词源注册表：direct → LLM identity → 收集候选 → match/engine 统一 LLM 排序。
 * provider 只负责把 identity 翻译成查询并归一成 LyricsCandidate；不参与排序。
 */
export class LyricsSourceRegistry implements LyricsResolver {
  private readonly direct: DirectPluginSource;
  private readonly external: LyricsProvider[];
  private readonly cross: CrossSource;
  private readonly config: () => LyricsConfig;
  private readonly planner: LyricsQueryPlanner;
  private readonly engine: LyricsMatchEngine;

  constructor(private readonly options: LyricsSourceRegistryOptions) {
    this.config = options.config ?? (() => getConfig().lyrics);
    this.direct = new DirectPluginSource(options.manager);
    this.external = [
      new LrcApiSource(() => this.config().lrcapi),
      new LrclibSource(() => this.config().lrclib),
    ];
    this.cross = new CrossSource(options.manager, options.search, {
      enabled: () => this.config().crossSource.enabled,
    });
    this.planner = new LyricsQueryPlanner({
      llm: options.llm,
      ...(options.cache ? { cache: options.cache } : {}),
      identityMode: () => this.config().match.identity,
      llmTimeoutMs: () => this.config().match.llmTimeoutMs,
    });
    this.engine = new LyricsMatchEngine({
      llm: options.llm,
      maxCandidates: () => this.config().match.maxCandidates,
      budgetMs: () => this.config().match.llmRankBudgetMs,
    });
  }

  async resolve(
    item: MusicItem,
    signal?: AbortSignal,
    options: LyricsResolveOptions = {},
  ): Promise<LyricsResolveResult> {
    const attempts: LyricsResolveResult['attempts'] = [];
    const errors: string[] = [];
    const timings: NonNullable<LyricsResolveResult['timings']> = {
      directMs: 0,
      planMs: 0,
      externalMs: 0,
      crossMs: 0,
      rerankMs: 0,
    };
    const skipped = new Set(options.skipSources ?? []);
    const pool: LyricsCandidateMatch[] = [];

    // 1) 当前平台直取：平台自己的歌词是精确匹配，有同步轴可直接返回，不进入 LLM 排序。
    let directCandidate: LyricsCandidate | null = null;
    if (!skipped.has('direct')) {
      const directStartedAt = performance.now();
      try {
        const directCandidates = await this.direct.search(item, null, signal);
        directCandidate = directCandidates.find((candidate) => candidate.lrc) ?? null;
        if (directCandidate) {
          const evaluation = this.engine.analyze(item, null, directCandidate);
          attempts.push({
            source: 'direct',
            ok: true,
            synced: directCandidate.synced,
            score: evaluation.score,
            count: 1,
          });
          if (directCandidate.synced) {
            const result = buildResult({ item, candidate: directCandidate, evaluation });
            if (result) {
              return {
                result,
                identity: null,
                candidates: [{ candidate: directCandidate, evaluation }],
                decision: {
                  status: 'direct',
                  chosen: { candidate: directCandidate, evaluation },
                  ranked: [{ candidate: directCandidate, evaluation }],
                  confidence: 'high',
                  reason: '平台直取歌词',
                  fromCache: false,
                  elapsedMs: 0,
                  considered: 1,
                },
                errors,
                attempts,
                timings,
              };
            }
          }
          pool.push({ candidate: directCandidate, evaluation });
        } else {
          attempts.push({ source: 'direct', ok: false, error: '未返回歌词' });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // “插件没有返回歌词 / 未知音源插件”是正常未命中，不是网络错误；不能因此阻止负缓存。
        if (!/未返回歌词|未找到歌词|未知音源插件|no lyrics?/i.test(message)) {
          errors.push(`direct: ${message}`);
        }
        attempts.push({ source: 'direct', ok: false, error: message });
      }
      timings.directMs = Math.round(performance.now() - directStartedAt);
    }

    // 2) 身份 plan：LLM 优先；失败/熔断返回 null，不再用规则猜。
    const planStartedAt = performance.now();
    let plan: LyricsPlan | null = null;
    if (options.identity) {
      plan = {
        ...options.identity,
        confidence: options.identity.confidence ?? 'high',
        version: LYRICS_PLAN_VERSION,
        origin: 'manual',
        source: 'manual',
        reasons: ['manual-search'],
      };
    } else {
      try {
        plan = await this.planner.plan(item);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`plan: ${message}`);
        logger.debug({ key: `${item.platform}:${item.id}`, err: message }, '歌词身份 plan 生成失败');
      }
    }
    timings.planMs = Math.round(performance.now() - planStartedAt);
    if (!plan) {
      attempts.push({ source: 'plan', ok: false, error: 'LLM 身份抽取失败/熔断' });
      if (directCandidate) {
        const evaluation = this.engine.analyze(item, null, directCandidate);
        const result = buildResult({ item, candidate: directCandidate, evaluation });
        if (result) {
          return { result, identity: null, candidates: pool, errors, attempts, timings };
        }
      }
      return { result: null, identity: null, candidates: pool, errors, attempts, timings };
    }
    attempts.push({
      source: options.identity ? 'manual-identity' : 'plan',
      ok: true,
      count: plan.titles.length + plan.artists.length,
    });
    if (plan.confidence === 'low') {
      logger.debug({ key: `${item.platform}:${item.id}`, plan }, '身份 plan 置信度过低，不跑外部歌词源');
      if (directCandidate) {
        const evaluation = this.engine.analyze(item, plan, directCandidate);
        const result = buildResult({ item, candidate: directCandidate, evaluation });
        if (result) {
          return { result, identity: plan, candidates: pool, errors, attempts, timings };
        }
      }
      return { result: null, identity: plan, candidates: pool, errors, attempts, timings };
    }

    // 3) tier1：LrcApi/LRCLIB 并行；跨源搜词始终并行收集，交给 LLM 判断译文/版本。
    const budgetMs = Math.max(100, this.config().match.budgetMs);
    const budgetSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(budgetMs)])
      : AbortSignal.timeout(budgetMs);
    const enabledExternal = this.external.filter(
      (provider) => provider.isEnabled() && !skipped.has(provider.id),
    );
    const crossEnabled = this.cross.isEnabled() && !skipped.has(this.cross.id);
    const crossStartedAt = performance.now();
    const crossPromise = crossEnabled
      ? this.cross.search(item, plan, budgetSignal).then(
          (candidates) => ({ ok: true as const, candidates }),
          (err: unknown) => ({ ok: false as const, err }),
        )
      : null;

    const externalStartedAt = performance.now();
    const settled = await Promise.allSettled(
      enabledExternal.map((provider) => provider.search(item, plan, budgetSignal)),
    );
    timings.externalMs = Math.round(performance.now() - externalStartedAt);
    settled.forEach((entry, index) => {
      const provider = enabledExternal[index]!;
      if (entry.status === 'rejected') {
        const message = entry.reason instanceof Error ? entry.reason.message : String(entry.reason);
        errors.push(`${provider.label}: ${message}`);
        attempts.push({ source: provider.id, ok: false, error: message });
        logger.debug(
          { key: `${item.platform}:${item.id}`, source: provider.id, err: message },
          '外部歌词源失败',
        );
        return;
      }
      const candidates = entry.value;
      let best: LyricsCandidateMatch | null = null;
      for (const candidate of candidates) {
        const evaluation = this.engine.analyze(item, plan, candidate);
        const match = { candidate, evaluation };
        pool.push(match);
        if (evaluation.accepted && (!best || evaluation.score > best.evaluation.score)) best = match;
      }
      attempts.push({
        source: provider.id,
        ok: Boolean(best),
        ...(best
          ? { synced: Boolean(best.candidate.synced), score: best.evaluation.score }
          : { error: candidates.length === 0 ? '未命中' : '候选均未通过校验' }),
        count: candidates.length,
      });
    });

    const addCrossCandidates = (crossCandidates: LyricsCandidate[]): void => {
      let best: LyricsCandidateMatch | null = null;
      for (const candidate of crossCandidates) {
        const evaluation = this.engine.analyze(item, plan, candidate);
        const match = { candidate, evaluation };
        pool.push(match);
        if (evaluation.accepted && (!best || evaluation.score > best.evaluation.score)) best = match;
      }
      attempts.push({
        source: this.cross.id,
        ok: Boolean(best),
        ...(best
          ? { synced: Boolean(best.candidate.synced), score: best.evaluation.score }
          : { error: crossCandidates.length === 0 ? '未命中' : '候选均未通过校验' }),
        count: crossCandidates.length,
      });
    };

    const addCrossError = (err: unknown): void => {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${this.cross.label}: ${message}`);
      attempts.push({ source: this.cross.id, ok: false, error: message });
    };

    if (crossPromise) {
      const crossResult = await crossPromise;
      if (crossResult.ok) addCrossCandidates(crossResult.candidates);
      else addCrossError(crossResult.err);
      timings.crossMs = Math.round(performance.now() - crossStartedAt);
    }

    // 4) 统一 LLM 排序：规则分只用于展示/兜底；失败/不确定不自动选择。
    const decision = await this.engine.decide(item, plan, pool, {
      ...(signal ? { signal } : {}),
      load: (candidate, loadSignal) => this.loadCandidate(candidate, loadSignal),
    });
    timings.rerankMs = decision.elapsedMs;
    attempts.push({
      source: 'llm-rank',
      ok: decision.status === 'llm',
      ...(decision.status === 'llm'
        ? { score: decision.chosen?.evaluation.score }
        : { error: decision.reason ?? decision.status }),
      count: decision.considered,
    });

    const ranked = decision.ranked;
    if (options.collectOnly) {
      return { result: null, identity: plan, candidates: ranked, decision, errors, attempts, timings };
    }

    if (decision.status === 'llm') {
      const ordered = decision.chosen
        ? [decision.chosen, ...ranked.filter((match) => match !== decision.chosen)]
        : ranked;
      for (const match of ordered) {
        // LLM 选中的候选允许越过规则 accepted；其余回退候选仍要求规则可接受。
        if (match !== decision.chosen && !match.evaluation.accepted) continue;
        const loaded = await this.loadCandidate(match.candidate, signal);
        if (!loaded) continue;
        const evaluation = this.engine.analyze(item, plan, loaded);
        if (!evaluation.accepted) continue;
        const decided =
          match === decision.chosen && decision.confidence
            ? {
                ...evaluation,
                confidence: decision.confidence,
                reasons: [decision.reason ? `LLM: ${decision.reason}` : 'LLM 选择'],
              }
            : evaluation;
        const result = buildResult({ item, candidate: loaded, evaluation: decided });
        if (!result) continue;
        this.logDecision(item, plan, ranked, result, decision);
        return {
          result,
          identity: plan,
          candidates: ranked,
          decision,
          errors,
          attempts,
          timings,
        };
      }
    }

    this.logDecision(item, plan, ranked, null, decision);
    return { result: null, identity: plan, candidates: ranked, decision, errors, attempts, timings };
  }

  saveManualPlan(item: MusicItem, identity: LyricsIdentity): void {
    this.planner.saveManualPlan(item, identity);
  }

  async statuses(): Promise<LyricsSourceStatus[]> {
    const out: LyricsSourceStatus[] = [];
    for (const provider of this.external) {
      let available = provider.isEnabled();
      let note: string | undefined;
      if (provider.isEnabled() && provider.probe) {
        const probe = await provider.probe().catch((err: unknown) => ({
          available: false,
          note: err instanceof Error ? err.message : String(err),
        }));
        available = probe.available;
        note = probe.note;
      }
      out.push({
        id: provider.id,
        label: provider.label,
        enabled: provider.isEnabled(),
        available,
        ...(note ? { note } : {}),
      });
    }
    const crossEnabled = this.config().crossSource.enabled;
    const platforms = this.options.search.lyricsPlatforms();
    out.push({
      id: this.cross.id,
      label: this.cross.label,
      enabled: crossEnabled,
      available: crossEnabled && platforms.length > 0,
      ...(platforms.length > 0 ? { note: platforms.join(', ') } : { note: '无可用搜词源' }),
    });
    return out.sort((a, b) => this.priorityOf(a.id) - this.priorityOf(b.id));
  }

  private async loadCandidate(
    candidate: LyricsCandidate,
    signal?: AbortSignal,
  ): Promise<LyricsCandidate | null> {
    if (candidate.lrc) return candidate;
    if (!candidate.load) return null;
    try {
      return await candidate.load(signal);
    } catch (err) {
      logger.debug(
        {
          provider: candidate.provider,
          providerId: candidate.providerId,
          err: err instanceof Error ? err.message : String(err),
        },
        '候选歌词加载失败',
      );
      return null;
    }
  }

  private priorityOf(source: string): number {
    if (source === this.direct.id) return this.direct.priority;
    if (source === this.cross.id) return this.cross.priority;
    return this.external.find((entry) => entry.id === source)?.priority ?? 999;
  }

  private logDecision(
    item: MusicItem,
    plan: LyricsPlan,
    candidates: readonly LyricsCandidateMatch[],
    result: LyricsSourceResult | null,
    decision: LyricsResolveResult['decision'],
  ): void {
    const top = candidates.slice(0, 5).map((match) => ({
      provider: match.candidate.provider,
      providerId: match.candidate.providerId,
      title: match.candidate.title,
      artists: match.candidate.artists,
      score: match.evaluation.score,
      accepted: match.evaluation.accepted,
      confidence: match.evaluation.confidence,
      reasons: match.evaluation.reasons,
    }));
    logger.info(
      {
        key: `${item.platform}:${item.id}`,
        plan: {
          titles: plan.titles,
          artists: plan.artists,
          confidence: plan.confidence,
          origin: plan.origin,
        },
        decision: decision
          ? {
              status: decision.status,
              chosen: decision.chosen
                ? `${decision.chosen.candidate.provider}:${decision.chosen.candidate.providerId}`
                : null,
              confidence: decision.confidence,
              reason: decision.reason,
              considered: decision.considered,
              elapsedMs: decision.elapsedMs,
              fromCache: decision.fromCache,
            }
          : null,
        chosen: result
          ? {
              source: result.source,
              providerId: result.providerId,
              score: result.score,
              confidence: result.confidence,
            }
          : null,
        top,
      },
      result ? '歌词匹配完成' : '歌词匹配无自动选择',
    );
  }
}

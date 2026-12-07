import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library, LyricRow } from '../../library/index.js';
import { statusError } from '../../errors.js';
import { createTtlCache, type TtlCache } from '../../runtime/cache.js';
import {
  evaluateCandidate,
  MATCHER_VERSION,
  previewLyrics,
  type LyricsCandidateMatch,
  type LyricsIdentity,
  type LyricsMatchDecision,
} from '../match/index.js';
import { buildResult } from '../providers/util.js';
import type { LyricsResolver } from '../providers/types.js';
import type { CandidateCacheEntry, LyricsCandidateResponse } from './types.js';

export interface LyricsCandidateServiceDeps<TView> {
  library: Pick<
    Library,
    | 'getTrack'
    | 'getLyric'
    | 'upsertLyric'
    | 'deleteLyricsMatch'
    | 'saveLyricsMatchFeedback'
  >;
  sources: Pick<LyricsResolver, 'resolve'> & Pick<LyricsResolver, 'saveManualPlan'>;
  /** 由 LyricService 注入，避免候选模块反向依赖歌词服务。 */
  enrichItem: (item: MusicItem) => MusicItem;
  startBackgroundFetch: (item: MusicItem, refresh?: boolean) => void;
  buildView: (
    row: LyricRow,
    item: MusicItem,
    fromCache: boolean,
    cover?: string | null,
  ) => TView;
  emitView: (item: MusicItem, data: TView) => void;
}

function fallbackDecision(candidates: readonly LyricsCandidateMatch[]): LyricsMatchDecision {
  const chosen = candidates.find((match) => match.evaluation.accepted) ?? null;
  return {
    status: chosen ? 'fallback' : 'empty',
    chosen,
    ranked: [...candidates],
    confidence: chosen?.evaluation.confidence ?? null,
    ...(chosen ? { reason: '未经过 LLM 排序' } : {}),
    fromCache: false,
    elapsedMs: 0,
    considered: candidates.length,
  };
}

/**
 * 歌词候选选择：
 * - candidates/search：统一走 match/engine 的 LLM 排序，5 分钟内复用结果（有界 TTL 缓存）；
 * - selectCandidate：加载选中候选并写缓存（source=manual）；
 * - feedback：记录 wrong/correct，wrong 清 plan/cache；
 * - rematch：清 plan/cache 后走后台全链路。
 */
export class LyricsCandidateService<TView> {
  private readonly cache: TtlCache<CandidateCacheEntry>;

  constructor(
    private readonly deps: LyricsCandidateServiceDeps<TView>,
    options: { cacheTtlMs?: number; cacheMaxEntries?: number } = {},
  ) {
    this.cache = createTtlCache<CandidateCacheEntry>(options.cacheTtlMs ?? 5 * 60_000, {
      maxEntries: options.cacheMaxEntries ?? 100,
    });
  }

  private getItem(platform: string, id: string): MusicItem {
    const item = this.deps.library.getTrack(platform, id);
    if (!item) throw statusError(404, '曲目索引缺失');
    return this.deps.enrichItem(item);
  }

  async candidates(
    platform: string,
    id: string,
    refresh = false,
  ): Promise<LyricsCandidateResponse> {
    const item = this.getItem(platform, id);
    const key = `${platform}:${id}`;
    const cached = this.cache.get(key);
    if (!refresh && cached) {
      return this.response(cached);
    }
    const resolution = await this.deps.sources.resolve(item, undefined, {
      collectOnly: true,
    });
    const candidates = resolution.candidates ?? [];
    const entry: CandidateCacheEntry = {
      at: Date.now(),
      identity: resolution.identity ?? null,
      candidates,
      decision: resolution.decision ?? fallbackDecision(candidates),
    };
    this.cache.set(key, entry);
    return this.response(entry);
  }

  /**
   * 手动搜索：用用户输入的 title/artist 直接跑一次多源收集（不跑 LLM planner），
   * 结果写入候选缓存，随后可走 selectCandidate 正常落库。
   */
  async search(
    platform: string,
    id: string,
    identity: LyricsIdentity,
  ): Promise<LyricsCandidateResponse> {
    const item = this.getItem(platform, id);
    const resolution = await this.deps.sources.resolve(item, undefined, {
      collectOnly: true,
      identity,
      // 手动搜索要按用户输入的原曲身份查，不能再被平台直接歌词提前返回。
      skipSources: ['direct'],
    });
    const candidates = resolution.candidates ?? [];
    const entry: CandidateCacheEntry = {
      at: Date.now(),
      identity: resolution.identity ?? null,
      candidates,
      decision: resolution.decision ?? fallbackDecision(candidates),
    };
    this.cache.set(`${platform}:${id}`, entry);
    return this.response(entry);
  }

  /** 用户从候选里手动选择：加载该候选歌词并写缓存，标记 source=manual。 */
  async selectCandidate(
    platform: string,
    id: string,
    provider: string,
    providerId: string,
  ): Promise<TView> {
    const item = this.getItem(platform, id);
    const key = `${platform}:${id}`;
    let entry = this.cache.get(key);
    if (!entry) {
      await this.candidates(platform, id, true);
      entry = this.cache.get(key);
    }
    const match = entry?.candidates.find(
      (candidate) =>
        candidate.candidate.provider === provider && candidate.candidate.providerId === providerId,
    );
    if (!match) throw statusError(404, '候选不存在或已过期，请重新搜索');
    let candidate = match.candidate;
    if (!candidate.lrc && candidate.load) {
      candidate = (await candidate.load().catch(() => null)) ?? candidate;
    }
    if (!candidate.lrc) throw statusError(400, '该候选没有可用歌词');
    // 用户手动选中的候选就是这首歌的可信身份：保存 manual plan，后续重新匹配不再走错。
    if (candidate.title.trim()) {
      this.deps.sources.saveManualPlan?.(item, {
        titles: [candidate.title],
        artists: candidate.artists,
        confidence: 'high',
      });
    }
    const evaluation = evaluateCandidate(item, entry?.identity ?? null, candidate);
    const forced = {
      ...evaluation,
      accepted: true,
      confidence: 'high' as const,
      score: Math.max(evaluation.score, 100),
      reasons: [...evaluation.reasons, '手动选择'],
    };
    const result = buildResult({ item, candidate, evaluation: forced });
    if (!result) throw statusError(400, '该候选歌词不可用（占位/语言冲突/无有效行）');
    const existing = this.deps.library.getLyric(platform, id);
    this.deps.library.upsertLyric({
      platform,
      id,
      lrc: result.lrc,
      tlyric: result.tlyric ?? null,
      romalrc: result.romalrc ?? null,
      source: 'manual',
      synced: result.synced ? 1 : 0,
      matchVersion: MATCHER_VERSION,
      preserveAlignment: existing?.lrc === result.lrc,
      aiTranslated: false,
      matchConfidence: 'high',
      matchReason: `manual selection: ${result.matchReason ?? ''}`,
      candidateJson: JSON.stringify({
        provider,
        providerId,
        title: candidate.title,
        artists: candidate.artists,
        album: candidate.album ?? null,
        duration: candidate.duration ?? null,
      }),
    });
    const row = this.deps.library.getLyric(platform, id);
    if (!row) throw statusError(500, '歌词写入失败');
    const data = this.deps.buildView(row, item, false, candidate.cover ?? item.cover ?? null);
    this.deps.emitView(item, data);
    return data;
  }

  /** 歌词不对/正确的显式反馈；wrong 会清掉 plan 缓存，下次重新匹配。 */
  feedback(
    platform: string,
    id: string,
    verdict: 'wrong' | 'correct',
    provider?: string,
    providerId?: string,
  ): { ok: true } {
    this.getItem(platform, id);
    this.deps.library.saveLyricsMatchFeedback({
      platform,
      id,
      verdict,
      provider: provider ?? null,
      providerId: providerId ?? null,
    });
    if (verdict === 'wrong') {
      this.deps.library.deleteLyricsMatch(platform, id);
      this.cache.delete(`${platform}:${id}`);
    }
    return { ok: true };
  }

  /** “重新匹配”：同时清 plan 与候选缓存，再走后台全链路。 */
  rematch(platform: string, id: string): { loading: true } {
    const item = this.getItem(platform, id);
    this.deps.library.deleteLyricsMatch(platform, id);
    this.cache.delete(`${platform}:${id}`);
    this.deps.startBackgroundFetch(item, true);
    return { loading: true };
  }

  private response(entry: CandidateCacheEntry): LyricsCandidateResponse {
    const chosen = entry.decision.chosen;
    const chosenKey = chosen
      ? `${chosen.candidate.provider}:${chosen.candidate.providerId}`
      : null;
    return {
      identity: entry.identity,
      decision: {
        status: entry.decision.status,
        confidence: entry.decision.confidence,
        ...(entry.decision.reason ? { reason: entry.decision.reason } : {}),
        provider: chosen?.candidate.provider ?? null,
        providerId: chosen?.candidate.providerId ?? null,
        fromCache: entry.decision.fromCache,
      },
      candidates: entry.candidates.slice(0, 12).map((match) => {
        const recommended =
          chosenKey === `${match.candidate.provider}:${match.candidate.providerId}`;
        return {
          provider: match.candidate.provider,
          providerId: match.candidate.providerId,
          title: match.candidate.title,
          artists: match.candidate.artists,
          album: match.candidate.album ?? null,
          duration: match.candidate.duration ?? null,
          score: match.evaluation.score,
          accepted: recommended ? true : match.evaluation.accepted,
          // 推荐项展示 LLM 的最终置信度；其余仍展示规则信号。
          confidence:
            recommended && entry.decision.confidence
              ? entry.decision.confidence
              : match.evaluation.confidence,
          reasons: match.evaluation.reasons,
          preview: previewLyrics(match.candidate.lrc),
          recommended,
          hasTranslation: Boolean(match.candidate.tlyric?.trim()),
          hasRoman: Boolean(match.candidate.romalrc?.trim()),
        };
      }),
    };
  }
}

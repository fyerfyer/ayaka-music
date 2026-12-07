import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LlmChat } from '../../llm/gateway.js';
import { dedupeMatches, selectCandidateWindow } from './dedupe.js';
import { evaluateCandidate } from './score.js';
import { LyricsReranker, toRerankCandidate } from './rerank.js';
import type {
  LyricsCandidate,
  LyricsCandidateMatch,
  LyricsIdentity,
  LyricsMatchDecision,
  LyricsMatchStatus,
  LyricsPlan,
} from './types.js';

export interface LyricsMatchEngineOptions {
  llm: LlmChat;
  /** 送入 LLM 的候选上限（去重后按 provider 轮转取窗口）。 */
  maxCandidates: () => number;
  /** LLM 排序超时。 */
  budgetMs: () => number;
}

export interface LyricsMatchDecideOptions {
  signal?: AbortSignal;
  /** 按需加载候选歌词（网易云跨源等懒加载源）。 */
  load: (candidate: LyricsCandidate, signal?: AbortSignal) => Promise<LyricsCandidate | null>;
}

function matchKey(match: LyricsCandidateMatch): string {
  return `${match.candidate.provider}:${match.candidate.providerId}`;
}

function byScoreDesc(left: LyricsCandidateMatch, right: LyricsCandidateMatch): number {
  return right.evaluation.score - left.evaluation.score;
}

function uniqueByKey(matches: readonly LyricsCandidateMatch[]): LyricsCandidateMatch[] {
  const seen = new Set<string>();
  const out: LyricsCandidateMatch[] = [];
  for (const match of matches) {
    const key = matchKey(match);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(match);
  }
  return out;
}

/** 候选歌词加载并发上限：网易云跨源加载太密会触发风控。 */
const LOAD_CONCURRENCY = 3;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 歌词候选统一匹配引擎：
 * - 规则分只做硬过滤和展示信号；
 * - 候选去重后按 provider 轮转送入 LLM 排序；
 * - LLM 失败不自动选择，返回 ranked 供候选弹窗展示/手动选择。
 * 自动匹配与候选弹窗共用这一条链路。
 */
export class LyricsMatchEngine {
  private readonly ranker: LyricsReranker;

  constructor(private readonly options: LyricsMatchEngineOptions) {
    this.ranker = new LyricsReranker({
      llm: options.llm,
      maxCandidates: options.maxCandidates,
      budgetMs: options.budgetMs,
    });
  }

  analyze(item: MusicItem, identity: LyricsIdentity | null, candidate: LyricsCandidate) {
    return evaluateCandidate(item, identity, candidate);
  }

  async decide(
    item: MusicItem,
    plan: LyricsPlan,
    matches: readonly LyricsCandidateMatch[],
    options: LyricsMatchDecideOptions,
  ): Promise<LyricsMatchDecision> {
    const startedAt = performance.now();
    const deduped = dedupeMatches(matches);
    // 标题完全不相关/版本硬拒绝的候选不送 LLM；其余即使规则 accepted=false
    // 也交给 LLM 判断（规则分只做展示/兜底）。
    const eligible = deduped.filter((match) => !match.evaluation.hardRejected);
    if (eligible.length === 0) {
      return {
        status: 'empty',
        chosen: null,
        ranked: [...deduped].sort(byScoreDesc),
        confidence: null,
        fromCache: false,
        elapsedMs: Math.round(performance.now() - startedAt),
        considered: 0,
      };
    }

    const window = selectCandidateWindow(eligible, Math.max(1, this.options.maxCandidates()));
    const loadedWindow = await mapWithConcurrency(
      window,
      LOAD_CONCURRENCY,
      async (match): Promise<LyricsCandidateMatch> => {
        if (match.candidate.lrc?.trim()) return match;
        const loaded = await options.load(match.candidate, options.signal).catch(() => null);
        if (!loaded) return match;
        return {
          candidate: loaded,
          evaluation: this.analyze(item, plan, loaded),
        };
      },
    );

    const verdict = await this.ranker.rank(
      item,
      plan,
      loadedWindow.map((match) => toRerankCandidate(match.candidate)),
    );
    const elapsedMs = Math.round(performance.now() - startedAt);
    const windowKeys = new Set(window.map(matchKey));
    const rest = deduped.filter((match) => !windowKeys.has(matchKey(match)));

    let status: LyricsMatchStatus;
    let chosen: LyricsCandidateMatch | null = null;
    let orderedWindow: LyricsCandidateMatch[];
    let confidence: LyricsMatchDecision['confidence'] = null;

    if (!verdict) {
      status = 'failed';
      orderedWindow = [...loadedWindow].sort(byScoreDesc);
    } else {
      confidence = verdict.confidence;
      orderedWindow = verdict.ranking
        .map((index) => loadedWindow[index])
        .filter((match): match is LyricsCandidateMatch => Boolean(match));
      if (!verdict.sameWork) {
        status = verdict.confidence === 'high' ? 'veto' : 'uncertain';
      } else if (verdict.confidence === 'low') {
        status = 'uncertain';
      } else {
        chosen = orderedWindow.find((match) => Boolean(match.candidate.lrc?.trim())) ?? null;
        status = chosen ? 'llm' : 'no-usable';
      }
    }

    const ranked = uniqueByKey([...orderedWindow, ...rest.sort(byScoreDesc)]);
    return {
      status,
      chosen,
      ranked,
      ...(verdict?.reason ? { reason: verdict.reason } : {}),
      confidence,
      fromCache: verdict?.source === 'cache',
      elapsedMs,
      considered: loadedWindow.length,
    };
  }
}

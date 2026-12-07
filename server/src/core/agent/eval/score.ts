/**
 * Eval 指标计算：纯函数，golden set 与 CLI 共用。
 * 命中判定用搜索聚合的 normalizeText，不做模糊语义猜测。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { normalizeText } from '../../search/text/normalize.js';
import type { SeasonDiscoveryResult } from '../knowledge/types.js';

export interface SearchExpectation {
  titles?: string[];
  artists?: string[];
  sources?: string[];
  topK?: number;
}

export interface AlternativeExpectation {
  platforms?: string[];
  minCandidates?: number;
}

export interface SeasonExpectation {
  minAnime?: number;
  minThemes?: number;
}

export interface SearchScore {
  hit: boolean;
  matched: string[];
  expected: number;
  recall: number;
  playableRate: number;
  platforms: string[];
}

export interface CaseMetrics {
  id: string;
  category: string;
  searchHit?: boolean;
  searchRecall?: number;
  playableRate?: number;
  sourceCount?: number;
  alternativeHit?: boolean;
  seasonOk?: boolean;
  latencyMs: number;
  skipped?: boolean;
  error?: string;
}

export interface AggregateMetrics {
  searchHitRate: number | null;
  searchRecall: number | null;
  playableRate: number | null;
  sourceDiversity: number | null;
  alternativeHitRate: number | null;
  seasonOkRate: number | null;
  avgLatencyMs: number;
  total: number;
  skipped: number;
}

export interface Thresholds {
  minSearchHitRate?: number;
  minPlayableRate?: number;
  minAlternativeHitRate?: number;
}

function textMatches(expected: string, actual: string): boolean {
  const e = normalizeText(expected);
  const a = normalizeText(actual);
  if (!e || !a) return false;
  return e === a || a.includes(e) || e.includes(a);
}

export function scoreSearch(items: MusicItem[], expectation: SearchExpectation): SearchScore {
  const topK = expectation.topK ?? 10;
  const top = items.slice(0, topK);
  const expected = [
    ...(expectation.titles ?? []).map((value) => ({ kind: 'title' as const, value })),
    ...(expectation.artists ?? []).map((value) => ({ kind: 'artist' as const, value })),
  ];
  const matched = new Set<string>();
  for (const expectationItem of expected) {
    for (const item of top) {
      const actual = expectationItem.kind === 'title' ? item.title : item.artist;
      if (textMatches(expectationItem.value, actual)) {
        matched.add(`${expectationItem.kind}:${expectationItem.value}`);
        break;
      }
    }
  }
  const playable = top.filter((item) => item.playable !== false).length;
  return {
    hit: matched.size > 0,
    matched: [...matched],
    expected: expected.length,
    recall: expected.length > 0 ? matched.size / expected.length : 0,
    playableRate: top.length > 0 ? playable / top.length : 0,
    platforms: [...new Set(top.map((item) => item.platform))],
  };
}

export function scoreAlternative(
  candidates: MusicItem[],
  expectation: AlternativeExpectation,
): boolean {
  const min = expectation.minCandidates ?? 1;
  if (candidates.length < min) return false;
  if (!expectation.platforms || expectation.platforms.length === 0) return true;
  const platforms = new Set(candidates.map((candidate) => candidate.platform));
  return expectation.platforms.some((platform) => platforms.has(platform));
}

export function scoreSeason(result: SeasonDiscoveryResult, expectation: SeasonExpectation): boolean {
  const minAnime = expectation.minAnime ?? 5;
  const minThemes = expectation.minThemes ?? 5;
  const themes = result.anime.reduce((sum, anime) => sum + anime.themes.length, 0);
  return result.anime.length >= minAnime && themes >= minThemes;
}

export function summarize(results: CaseMetrics[]): AggregateMetrics {
  const usable = results.filter((result) => !result.error);
  const average = (values: number[]): number | null =>
    values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const rate = (values: Array<boolean | undefined>): number | null => {
    const defined = values.filter((value): value is boolean => value !== undefined);
    return defined.length > 0 ? defined.filter(Boolean).length / defined.length : null;
  };
  return {
    searchHitRate: rate(usable.map((result) => result.searchHit)),
    searchRecall: average(
      usable.map((result) => result.searchRecall).filter((value): value is number => value !== undefined),
    ),
    playableRate: average(
      usable.map((result) => result.playableRate).filter((value): value is number => value !== undefined),
    ),
    sourceDiversity: average(
      usable.map((result) => result.sourceCount).filter((value): value is number => value !== undefined),
    ),
    alternativeHitRate: rate(usable.map((result) => result.alternativeHit)),
    seasonOkRate: rate(usable.map((result) => result.seasonOk)),
    avgLatencyMs:
      average(
        usable
          .map((result) => result.latencyMs)
          .filter((value) => value > 0),
      ) ?? 0,
    total: results.length,
    skipped: results.filter((result) => result.skipped).length,
  };
}

export function evaluateThresholds(
  metrics: AggregateMetrics,
  thresholds: Thresholds,
): string[] {
  const failures: string[] = [];
  const check = (name: string, actual: number | null, min: number | undefined): void => {
    if (min === undefined || actual === null) return;
    if (actual < min) failures.push(`${name} ${actual.toFixed(3)} < ${min}`);
  };
  check('searchHitRate', metrics.searchHitRate, thresholds.minSearchHitRate);
  check('playableRate', metrics.playableRate, thresholds.minPlayableRate);
  check('alternativeHitRate', metrics.alternativeHitRate, thresholds.minAlternativeHitRate);
  return failures;
}

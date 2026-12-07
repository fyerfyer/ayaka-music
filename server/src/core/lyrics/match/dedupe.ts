import { normalizeText } from '../../search/text/normalize.js';
import type { LyricsCandidate, LyricsCandidateMatch } from './types.js';

/** 候选去重的时长粒度：同曲不同专辑/版本的几秒差异视为同一条。 */
const DURATION_BUCKET_SEC = 3;

function durationBucket(duration: number | undefined): string {
  if (duration === undefined || !Number.isFinite(duration)) return '?';
  return String(Math.round(duration / DURATION_BUCKET_SEC));
}

function dedupeKey(candidate: LyricsCandidate): string {
  return [
    candidate.provider,
    normalizeText(candidate.title),
    candidate.artists.map(normalizeText).sort().join(','),
    durationBucket(candidate.duration),
  ].join('\u0000');
}

/** 同一 provider 内保留信息更完整的一条；不跨 provider 去重（译文/来源仍有差异）。 */
function betterRepresentative(
  left: LyricsCandidateMatch,
  right: LyricsCandidateMatch,
): LyricsCandidateMatch {
  const leftRank = [
    Boolean(left.candidate.lrc?.trim()),
    Boolean(left.candidate.synced),
    Boolean(left.candidate.tlyric?.trim()),
    Boolean(left.candidate.romalrc?.trim()),
    left.evaluation.score,
  ];
  const rightRank = [
    Boolean(right.candidate.lrc?.trim()),
    Boolean(right.candidate.synced),
    Boolean(right.candidate.tlyric?.trim()),
    Boolean(right.candidate.romalrc?.trim()),
    right.evaluation.score,
  ];
  for (let index = 0; index < leftRank.length; index++) {
    const a = leftRank[index];
    const b = rightRank[index];
    if (a === b) continue;
    if (typeof a === 'boolean' && typeof b === 'boolean') return a ? left : right;
    if (typeof a === 'number' && typeof b === 'number') return a >= b ? left : right;
  }
  return left;
}

/**
 * 候选去重：同 provider + 标题 + 艺人 + 时长桶只保留一条。
 * 去重只影响候选窗口，不改变规则分或最终 LLM 排序。
 */
export function dedupeMatches(matches: readonly LyricsCandidateMatch[]): LyricsCandidateMatch[] {
  const byKey = new Map<string, LyricsCandidateMatch>();
  const seenIds = new Set<string>();
  for (const match of matches) {
    const idKey = `${match.candidate.provider}:${match.candidate.providerId}`;
    if (seenIds.has(idKey)) continue;
    seenIds.add(idKey);
    const key = dedupeKey(match.candidate);
    const previous = byKey.get(key);
    byKey.set(key, previous ? betterRepresentative(previous, match) : match);
  }
  return [...byKey.values()];
}

/**
 * 候选窗口：按 provider 轮转取候选，最多 max 条。
 * 不按分数排序，只保证不同歌词源都有机会进入 LLM 排序。
 */
export function selectCandidateWindow(
  matches: readonly LyricsCandidateMatch[],
  max: number,
): LyricsCandidateMatch[] {
  if (max <= 0 || matches.length === 0) return [];
  const groups = new Map<string, LyricsCandidateMatch[]>();
  for (const match of matches) {
    const group = groups.get(match.candidate.provider);
    if (group) group.push(match);
    else groups.set(match.candidate.provider, [match]);
  }
  const cursors = new Map<string, number>();
  const out: LyricsCandidateMatch[] = [];
  while (out.length < max) {
    let added = false;
    for (const [provider, group] of groups) {
      const cursor = cursors.get(provider) ?? 0;
      const next = group[cursor];
      if (!next) continue;
      cursors.set(provider, cursor + 1);
      out.push(next);
      added = true;
      if (out.length >= max) break;
    }
    if (!added) break;
  }
  return out;
}

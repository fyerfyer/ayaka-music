/**
 * 可播放替代源排序：VIP/不可播歌曲 → 播客单集/B 站搬运/翻唱。
 *
 * 作为 MusicPipeline 的 alternative profile 使用：版本 flags、听书过滤、去重、
 * 来源配额都由管线统一完成；这里只负责替代源自己的打分/verdict/originals。
 * 平台偏好来自 PluginManifest.alternativeSource（sourcePolicy），core 不认识具体平台名。
 *
 * 术曲偏好（preference=cover）会主动提升「歌ってみた/翻唱」，压低初音/ボカロ原曲；
 * 原曲只进 originals（识别用），不进 candidates。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { normalizeText } from '../text/normalize.js';
import { parseQueryIntent, type VersionFlag } from '../song-versions/index.js';
import { coreTitle, normalizeSpaced } from '../text/title.js';
import { isVocaloidText } from '../text/signals.js';
import { sourcePolicyEntry, sourceRoleLabel, type SourcePolicy } from '../../plugin-host/source-policy.js';
import { runMusicPipeline, type MusicCandidate } from '../pipeline/index.js';

export type AlternativePreference = 'original' | 'cover' | 'any';
export type CandidateVerdict = 'exact' | 'cover' | 'alternate' | 'unrelated';

export interface AlternativeInput {
  title: string;
  artist?: string;
  duration?: number;
  preference?: AlternativePreference;
  limit?: number;
  sourcePolicy?: SourcePolicy;
}

export interface AlternativeCandidate extends MusicItem {
  score: number;
  verdict: CandidateVerdict;
  reasons: string[];
}

export interface AlternativeResult {
  originals: MusicItem[];
  candidates: AlternativeCandidate[];
}

const WEIGHTS = {
  title: { exact: 60, contains: 42, token: 8, tokenCap: 24 },
  artist: { exact: 25, contains: 18, token: 6, tokenCap: 12 },
  duration: { near: 15, close: 8, far: 3, tooFar: -5 },
  playable: { true: 20, false: -40 },
  version: {
    instrumental: -35,
    arrangement: -35,
    live: -8,
    remix: -20,
    clip: -40,
    short: -5,
    karaoke: -40,
    tutorial: -40,
  },
  preference: {
    cover: { cover: 30, vocaloidOriginal: -25 },
    original: { cover: -15, vocaloidOriginal: 15 },
    any: { cover: -8, vocaloidOriginal: 5 },
  },
  thresholds: { strongTitle: 42, candidate: 30, verdict: 45 },
  diversity: 0.7,
} as const;

/** alternative profile 的硬过滤：这些版本即使能播，也不是“替代演唱源”。 */
const ALTERNATIVE_HARD_VERSION_FLAGS: readonly VersionFlag[] = ['clip', 'karaoke', 'tutorial'];

function tokens(value: string): string[] {
  return normalizeSpaced(value)
    .split(' ')
    .filter((token) => token.length >= 2);
}

function overlap(a: string[], b: string[]): number {
  const set = new Set(a);
  return b.filter((token) => set.has(token)).length;
}

function titleScore(queryTitle: string, itemTitle: string): { score: number; reason?: string } {
  const query = normalizeText(queryTitle);
  if (!query) return { score: 0 };
  const variants = [normalizeText(itemTitle), normalizeText(coreTitle(itemTitle))].filter(Boolean);
  let best = 0;
  for (const title of variants) {
    if (!title) continue;
    if (query === title) best = Math.max(best, WEIGHTS.title.exact);
    else if (title.includes(query) || query.includes(title)) {
      best = Math.max(best, WEIGHTS.title.contains);
    }
  }
  if (best > 0) {
    return {
      score: best,
      reason: best === WEIGHTS.title.exact ? '标题完全匹配' : '标题包含匹配',
    };
  }
  const shared = overlap(tokens(queryTitle), tokens(itemTitle));
  if (shared > 0) {
    return {
      score: Math.min(WEIGHTS.title.tokenCap, shared * WEIGHTS.title.token),
      reason: '标题关键词重叠',
    };
  }
  return { score: 0 };
}

function artistScore(
  queryArtist: string | undefined,
  itemArtist: string,
): { score: number; reason?: string } {
  if (!queryArtist) return { score: 0 };
  const query = normalizeText(queryArtist);
  const artist = normalizeText(itemArtist);
  if (!query || !artist) return { score: 0 };
  if (query === artist) return { score: WEIGHTS.artist.exact, reason: '艺人完全匹配' };
  if (artist.includes(query) || query.includes(artist)) {
    return { score: WEIGHTS.artist.contains, reason: '艺人包含匹配' };
  }
  const shared = overlap(tokens(queryArtist), tokens(itemArtist));
  if (shared > 0) {
    return {
      score: Math.min(WEIGHTS.artist.tokenCap, shared * WEIGHTS.artist.token),
      reason: '艺人关键词重叠',
    };
  }
  return { score: 0 };
}

function durationScore(
  queryDuration: number | undefined,
  item: MusicItem,
): { score: number; reason?: string } {
  if (!queryDuration || !item.duration) return { score: 0 };
  const diff = Math.abs(queryDuration - item.duration);
  if (diff <= 5) return { score: WEIGHTS.duration.near, reason: '时长接近' };
  if (diff <= 15) return { score: WEIGHTS.duration.close, reason: '时长接近' };
  if (diff <= 30) return { score: WEIGHTS.duration.far };
  if (diff > 90) return { score: WEIGHTS.duration.tooFar, reason: '时长差异较大' };
  return { score: 0 };
}

interface ScoredAlternative {
  candidate: MusicCandidate | null;
  original: MusicItem | null;
}

function scoreAlternative(
  entry: MusicCandidate,
  input: AlternativeInput,
  preference: AlternativePreference,
  wanted: Set<VersionFlag>,
): ScoredAlternative {
  const item = entry.item;
  const text = `${item.title} ${item.artist}`;
  const title = titleScore(input.title, item.title);
  const artist = artistScore(input.artist, item.artist);
  const duration = durationScore(input.duration, item);
  const flags = entry.flags;
  const isCover = flags.includes('cover');
  const isOriginalVocaloid = isVocaloidText(text) && !isCover;
  const isInstrumental = flags.includes('instrumental') && !wanted.has('instrumental');
  const isArrangement = flags.includes('arrangement') && !wanted.has('arrangement');
  const isLive = flags.includes('live') && !wanted.has('live');
  const isRemix = flags.includes('remix') && !wanted.has('remix');
  const isClip = flags.includes('clip') && !wanted.has('clip');
  const isShort = flags.includes('short') && !wanted.has('short');
  const isKaraoke = flags.includes('karaoke') && !wanted.has('karaoke');
  const isTutorial = flags.includes('tutorial') && !wanted.has('tutorial');
  const badVersion = isInstrumental || isArrangement || isClip || isKaraoke || isTutorial;
  const playable = item.playable;
  const playableOk = playable !== false;

  let score = title.score + artist.score + duration.score;
  const reasons: string[] = [];
  if (title.reason) reasons.push(title.reason);
  if (artist.reason) reasons.push(artist.reason);
  if (duration.reason) reasons.push(duration.reason);

  if (playable === false) {
    score += WEIGHTS.playable.false;
    reasons.push('搜索期标记不可播放');
  } else if (playable === true) {
    score += WEIGHTS.playable.true;
    reasons.push('可播放');
  }

  const source = sourcePolicyEntry(input.sourcePolicy, item.platform);
  if (source.priority !== 0) {
    score += source.priority;
    if (source.role !== 'music') reasons.push(sourceRoleLabel(source.role));
  }

  if (preference === 'cover') {
    if (isCover) {
      score += WEIGHTS.preference.cover.cover;
      reasons.push('人声翻唱');
    }
    if (isOriginalVocaloid) {
      score += WEIGHTS.preference.cover.vocaloidOriginal;
      reasons.push('Vocaloid 原曲，按偏好降权');
    }
  } else if (preference === 'original') {
    if (isCover) {
      score += WEIGHTS.preference.original.cover;
      reasons.push('翻唱版本，按偏好降权');
    }
    if (isOriginalVocaloid) {
      score += WEIGHTS.preference.original.vocaloidOriginal;
      reasons.push('原曲');
    }
  } else {
    if (isCover) score += WEIGHTS.preference.any.cover;
    if (isOriginalVocaloid) score += WEIGHTS.preference.any.vocaloidOriginal;
  }

  if (isInstrumental) {
    score += WEIGHTS.version.instrumental;
    reasons.push('伴奏/纯音乐');
  }
  if (isArrangement) {
    score += WEIGHTS.version.arrangement;
    reasons.push('器乐改编');
  }
  if (isLive) {
    score += WEIGHTS.version.live;
    reasons.push('Live 版本');
  }
  if (isRemix) {
    score += WEIGHTS.version.remix;
    reasons.push('Remix/改版');
  }
  if (isClip) {
    score += WEIGHTS.version.clip;
    reasons.push('切片/试听/杂谈');
  }
  if (isShort) {
    score += WEIGHTS.version.short;
    reasons.push('TV size/短版');
  }
  if (isKaraoke) {
    score += WEIGHTS.version.karaoke;
    reasons.push('卡拉OK');
  }
  if (isTutorial) {
    score += WEIGHTS.version.tutorial;
    reasons.push('教学/谱面');
  }

  const strongTitle = title.score >= WEIGHTS.thresholds.strongTitle;
  const hasArtistQuery = Boolean(input.artist?.trim());
  const artistCompatible = !hasArtistQuery || artist.score >= WEIGHTS.artist.contains;
  const isExactVersion =
    !isCover &&
    !isLive &&
    !isRemix &&
    !isShort &&
    !isKaraoke &&
    !isTutorial &&
    !isInstrumental &&
    !isArrangement &&
    !isClip &&
    artistCompatible;
  let verdict: CandidateVerdict = 'unrelated';
  if (strongTitle && !badVersion && playableOk) {
    if (preference === 'cover') {
      verdict = isCover ? 'cover' : 'alternate';
    } else {
      verdict = isExactVersion ? 'exact' : isCover ? 'cover' : 'alternate';
    }
  } else if ((isCover || strongTitle) && !badVersion && playableOk && score >= WEIGHTS.thresholds.verdict) {
    verdict = isCover ? 'cover' : 'alternate';
  }

  // 术曲 cover 偏好：原曲只用于识别，不作为推荐候选。
  if (preference === 'cover' && isOriginalVocaloid && !isCover) {
    verdict = 'unrelated';
  }

  const original =
    strongTitle && (playable === false || (preference === 'cover' && isOriginalVocaloid && !isCover))
      ? item
      : null;

  if (verdict === 'unrelated' || score < WEIGHTS.thresholds.candidate) {
    return { candidate: null, original };
  }
  return {
    candidate: {
      ...entry,
      score: Math.round(score),
      verdict,
      reasons: [...new Set(reasons)].slice(0, 5),
    },
    original,
  };
}

export async function rankAlternatives(
  items: MusicItem[],
  input: AlternativeInput,
): Promise<AlternativeResult> {
  const preference = input.preference ?? 'any';
  const limit = Math.max(1, Math.min(input.limit ?? 10, 20));
  const wanted = parseQueryIntent(input.title);
  const originals: MusicItem[] = [];
  const seenOriginals = new Set<string>();

  const result = await runMusicPipeline(
    items,
    {
      profile: 'alternative',
      query: input.title,
      wanted,
      preference,
      ...(input.sourcePolicy ? { sourcePolicy: input.sourcePolicy } : {}),
      sourcePriority: [],
      limit,
      includeTail: false,
      maxShare: WEIGHTS.diversity,
      hardVersionFlags: ALTERNATIVE_HARD_VERSION_FLAGS,
      detectVersions: true,
    },
    {
      rank: (candidates) => {
        const scored: MusicCandidate[] = [];
        for (const entry of candidates) {
          const value = scoreAlternative(entry, input, preference, wanted);
          if (value.original) {
            const key = `${value.original.platform}:${value.original.id}`;
            if (!seenOriginals.has(key)) {
              seenOriginals.add(key);
              originals.push(value.original);
            }
          }
          if (value.candidate) scored.push(value.candidate);
        }
        return scored.sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          const pa = a.item.playable === false ? 1 : 0;
          const pb = b.item.playable === false ? 1 : 0;
          return pa - pb;
        });
      },
    },
  );

  return {
    originals: originals.slice(0, 5),
    candidates: result.items.map((candidate) => ({
      ...candidate.item,
      score: candidate.score,
      verdict: candidate.verdict ?? 'unrelated',
      reasons: candidate.reasons,
    })),
  };
}

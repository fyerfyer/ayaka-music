import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { isSyncedLrc, parsePlainLyrics } from '../lrc.js';
import { isPlaceholderText, splitArtistNames } from '../match/index.js';
import { lyricsLanguageMismatch } from '../../search/text/script.js';
import type { CandidateEvaluation, LyricsCandidate } from '../match/index.js';
import type { LyricsSourceResult } from './types.js';

function sourceText(item: MusicItem): string {
  const tags = Array.isArray(item.extra?.tags)
    ? item.extra.tags.filter((value): value is string => typeof value === 'string').join(' ')
    : '';
  return `${item.title} ${item.artist} ${item.album ?? ''} ${tags}`;
}

/** 歌词正文语言与源明显冲突（日文源拿到纯中文歌词）。 */
function languageMismatch(item: MusicItem, lrc: string): boolean {
  return lyricsLanguageMismatch(sourceText(item), lrc);
}

export function isUsableLyrics(item: MusicItem, lrc: string): boolean {
  if (!lrc.trim()) return false;
  if (isPlaceholderText(lrc)) return false;
  return !languageMismatch(item, lrc);
}

interface LrcTags {
  title: string;
  artist: string;
  album: string;
  length: string;
}

/** LRC 文件头；LrcApi 候选的 title/artist 只是查询回显，只有这里可信。 */
function parseLrcTags(lrc: string): LrcTags {
  const text = lrc.replace(/^\uFEFF/, '');
  const pick = (tag: string): string => {
    const match = text.match(new RegExp(`^\\[${tag}:([^\\]]*)\\]`, 'im'));
    return match?.[1]?.trim() ?? '';
  };
  return { title: pick('ti'), artist: pick('ar'), album: pick('al'), length: pick('length') };
}

/** `[length:03:12]` / `[length:192]` -> 秒；无法解析返回 undefined。 */
function parseLrcLength(value: string): number | undefined {
  const text = value.trim();
  if (!text) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
  }
  const match = text.match(/^(\d+):(\d{1,2})(?:[.:](\d{1,3}))?$/);
  if (!match) return undefined;
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  const fraction = match[3] ? Number(`0.${match[3]}`) : 0;
  const total = minutes * 60 + seconds + fraction;
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

/**
 * 把 LRC 正文映射成统一候选：标题/艺人/专辑/时长以 LRC tags 为准，
 * 没有 tags 时才用调用方给的 metadata。
 */
export function candidateFromLrc(input: {
  provider: string;
  providerId: string;
  title: string;
  artists: string[];
  album?: string;
  duration?: number;
  lrc: string;
  tlyric?: string | null;
  romalrc?: string | null;
  cover?: string | null;
}): LyricsCandidate | null {
  const lrc = input.lrc.trim();
  if (!lrc || isPlaceholderText(lrc)) return null;
  const tags = parseLrcTags(lrc);
  const title = tags.title || input.title;
  const artists = tags.artist ? splitArtistNames(tags.artist) : input.artists;
  const album = tags.album || input.album;
  const duration = parseLrcLength(tags.length) ?? input.duration;
  const synced = isSyncedLrc(lrc, duration);
  if (!synced && parsePlainLyrics(lrc).length === 0) return null;
  return {
    provider: input.provider,
    providerId: input.providerId,
    title,
    artists,
    ...(album ? { album } : {}),
    ...(duration !== undefined ? { duration } : {}),
    lrc,
    tlyric: input.tlyric ?? null,
    romalrc: input.romalrc ?? null,
    cover: input.cover ?? null,
    synced,
  };
}

/** 统一把已接受的候选包装成最终三轨结果。 */
export function buildResult(input: {
  item: MusicItem;
  candidate: LyricsCandidate;
  evaluation: CandidateEvaluation;
}): LyricsSourceResult | null {
  const lrc = input.candidate.lrc?.trim() ? input.candidate.lrc : null;
  if (!lrc) return null;
  if (!isUsableLyrics(input.item, lrc)) return null;
  const synced =
    input.candidate.synced ?? isSyncedLrc(lrc, input.candidate.duration ?? input.item.duration);
  if (!synced && parsePlainLyrics(lrc).length === 0) return null;
  return {
    source: input.candidate.provider === 'direct' ? input.item.platform : input.candidate.provider,
    provider: input.candidate.provider,
    providerId: input.candidate.providerId,
    lrc,
    tlyric: input.candidate.tlyric?.trim() ? input.candidate.tlyric : null,
    romalrc: input.candidate.romalrc?.trim() ? input.candidate.romalrc : null,
    synced,
    cover: input.candidate.cover ?? null,
    score: input.evaluation.score,
    confidence: input.evaluation.confidence,
    matchReason: input.evaluation.reasons.join('; '),
    candidate: input.candidate,
  };
}

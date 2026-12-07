/**
 * 统一歌词候选评分：标题身份门 + 艺人/时长/专辑/文字体系/版本信号。
 *
 * 所有 provider 只返回 LyricsCandidate，由这里决定 accepted/rejected；
 * provider 不再各自写一套“标题命中就接受”的逻辑。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { detectVersions, HARD_VERSION_FLAGS, type VersionFlag } from '../../search/song-versions/index.js';
import { lyricsScriptAffinity } from '../../search/text/script.js';
import { normalizeText } from '../../search/text/normalize.js';
import {
  extractArtistCandidates,
  extractQuotedTitle,
  isGenericTitle,
  itemTags,
  splitArtists,
  stripFeatCredit,
  textSimilarity,
  titleCandidates,
} from './identity.js';
import type {
  CandidateEvaluation,
  CandidateSignals,
  LyricsCandidate,
  LyricsIdentity,
} from './types.js';
import { identityFromItem } from './types.js';

/** 低于这个分数不取词；精确标题 + 艺人匹配通常 9 分。 */
const MIN_LYRICS_SCORE = 7;

function titleSourceTexts(item: MusicItem, identity: LyricsIdentity): string[] {
  const values = new Set<string>();
  for (const title of identity.titles) values.add(title);
  for (const candidate of titleCandidates(item.title)) values.add(candidate.text);
  values.add(item.title);
  const quoted = extractQuotedTitle(item.title);
  if (quoted) values.add(quoted);
  return [...values]
    .map(stripFeatCredit)
    .map(normalizeText)
    .filter((value) => value.length > 0);
}

function artistSourceTexts(item: MusicItem, identity: LyricsIdentity): string[] {
  const values = new Set<string>();
  for (const value of identity.artists) {
    for (const part of splitArtists(value)) values.add(part);
  }
  if (identity.coverArtist) {
    for (const part of splitArtists(identity.coverArtist)) values.add(part);
  }
  for (const part of splitArtists(item.artist)) values.add(part);
  for (const tag of itemTags(item)) {
    for (const part of splitArtists(tag)) values.add(part);
  }
  for (const candidate of extractArtistCandidates(item.title)) {
    for (const part of splitArtists(candidate)) values.add(part);
  }
  return [...values].filter((value) => value.length >= 2);
}

function titleScore(sourceTexts: readonly string[], candidateTitle: string): number {
  const candidate = normalizeText(stripFeatCredit(candidateTitle));
  if (!candidate) return 0;
  let best = 0;
  for (const value of sourceTexts) {
    if (value === candidate) best = Math.max(best, 5);
    else if (value.includes(candidate) || candidate.includes(value)) best = Math.max(best, 3);
    else {
      const similarity = textSimilarity(value, candidate);
      if (similarity >= 0.8) best = Math.max(best, 3);
      else if (similarity >= 0.6) best = Math.max(best, 1);
    }
  }
  return best;
}

function artistScore(sourceArtists: readonly string[], candidate: LyricsCandidate): number {
  const candidateArtists = candidate.artists
    .flatMap((value) => splitArtists(value))
    .filter((value) => value.length >= 2);
  if (candidateArtists.length === 0) return 0;
  for (const candidateArtist of candidateArtists) {
    for (const sourceArtist of sourceArtists) {
      if (sourceArtist === candidateArtist) return 4;
      if (sourceArtist.includes(candidateArtist) || candidateArtist.includes(sourceArtist)) return 4;
    }
  }
  return 0;
}

function durationScore(item: MusicItem, candidate: LyricsCandidate): number {
  if (item.duration === undefined || candidate.duration === undefined) return 0;
  const diff = Math.abs(item.duration - candidate.duration);
  if (diff <= 10) return 2;
  if (diff <= 20) return 1;
  if (diff > 30) return -2;
  return 0;
}

function albumScore(item: MusicItem, candidate: LyricsCandidate): number {
  if (!item.album || !candidate.album) return 0;
  const a = normalizeText(item.album);
  const b = normalizeText(candidate.album);
  return a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a)) ? 1 : 0;
}

/** 版本惩罚：硬版本直接判定不可用；软版本只减分。 */
function versionScore(candidate: LyricsCandidate): { score: number; rejected: boolean } {
  const flags = detectVersions(candidate.title, candidate.artists.join(' '), {
    artistSignals: true,
  }).flags;
  if (flags.some((flag) => HARD_VERSION_FLAGS.includes(flag))) {
    return { score: 0, rejected: true };
  }
  const penalty: Partial<Record<VersionFlag, number>> = {
    cover: -1,
    live: -2,
    remix: -2,
    short: -2,
    clip: -2,
    acoustic: -1,
    spedup: -2,
    slowed: -1,
  };
  return {
    score: flags.reduce((sum, flag) => sum + (penalty[flag] ?? 0), 0),
    rejected: false,
  };
}

/** 详细评分：resolver 用 accepted 决定是否接受，provider 不再自行判断。 */
export function evaluateCandidate(
  item: MusicItem,
  identity: LyricsIdentity | null,
  candidate: LyricsCandidate,
): CandidateEvaluation {
  const effectiveIdentity = identity ?? identityFromItem(item);
  const title = titleScore(titleSourceTexts(item, effectiveIdentity), candidate.title);
  const reasons: string[] = [];
  if (title === 0) {
    return {
      score: 0,
      accepted: false,
      hardRejected: true,
      confidence: 'low',
      signals: { title: 0, artist: 0, duration: 0, album: 0, script: 0, version: 0 },
      reasons: ['标题不相关'],
    };
  }

  const version = versionScore(candidate);
  if (version.rejected) {
    return {
      score: 0,
      accepted: false,
      hardRejected: true,
      confidence: 'low',
      signals: { title, artist: 0, duration: 0, album: 0, script: 0, version: 0 },
      reasons: ['版本硬拒绝'],
    };
  }

  const sourceText = `${item.title} ${item.artist} ${item.album ?? ''} ${itemTags(item).join(' ')}`;
  const candidateText = `${candidate.title} ${candidate.artists.join(' ')} ${candidate.album ?? ''}`;
  const signals: CandidateSignals = {
    title,
    artist: artistScore(artistSourceTexts(item, effectiveIdentity), candidate),
    duration: durationScore(item, candidate),
    album: albumScore(item, candidate),
    script: lyricsScriptAffinity(sourceText, candidateText),
    version: version.score,
  };
  const score =
    signals.title + signals.artist + signals.duration + signals.album + signals.script + signals.version;
  const corroborated = signals.artist > 0 || signals.duration > 0 || signals.album > 0;
  const generic = isGenericTitle(effectiveIdentity.titles[0] ?? item.title);

  let accepted: boolean;
  if (generic) {
    // 泛标题/罗马数字标题：必须有艺人佐证；标题只是包含关系时还要时长/专辑。
    accepted =
      signals.title >= 5
        ? signals.artist > 0
        : signals.artist > 0 && (signals.duration > 0 || signals.album > 0);
  } else if (signals.title >= 5) {
    accepted = corroborated;
  } else if (signals.title >= 3) {
    accepted = signals.artist > 0 && (signals.duration > 0 || signals.album > 0);
  } else {
    accepted = signals.artist > 0 && signals.duration > 0 && signals.album > 0;
  }
  accepted = accepted && score >= MIN_LYRICS_SCORE;

  if (signals.title >= 5) reasons.push('标题精确');
  else if (signals.title >= 3) reasons.push('标题包含/高相似');
  else reasons.push('标题低相似');
  if (signals.artist > 0) reasons.push('艺术家匹配');
  else reasons.push('艺术家未匹配');
  if (signals.duration > 0) reasons.push('时长接近');
  if (signals.album > 0) reasons.push('专辑匹配');
  if (signals.script < 0) reasons.push('文字体系冲突');
  if (signals.version < 0) reasons.push('版本降权');
  if (generic) reasons.push('泛标题');
  if (!accepted) {
    reasons.push(
      generic
        ? '泛标题缺少艺人/时长佐证'
        : signals.title >= 5
          ? '缺少艺术家/时长/专辑佐证'
          : '非精确标题时缺少艺术家+时长/专辑佐证',
    );
  }

  // high = 标题精确 + 艺人匹配；时长/专辑只参与排序，避免源时长脏数据把正确候选降级。
  const confidence: CandidateEvaluation['confidence'] = !accepted
    ? 'low'
    : signals.title >= 5 && signals.artist > 0
      ? 'high'
      : 'medium';

  return {
    score,
    accepted,
    hardRejected: false,
    confidence,
    signals,
    reasons,
  };
}

/** 兼容搜索侧 seed 排序：把 MusicItem 候选转成 LyricsCandidate 后评分。 */
export function scoreCandidate(item: MusicItem, candidate: MusicItem): number;
export function scoreCandidate(
  item: MusicItem,
  identity: LyricsIdentity | null,
  candidate: LyricsCandidate,
): number;
export function scoreCandidate(
  item: MusicItem,
  second: LyricsIdentity | null | MusicItem,
  third?: LyricsCandidate,
): number {
  if (!third) {
    const candidate = second as MusicItem;
    return evaluateCandidate(item, identityFromItem(item), {
      provider: candidate.platform,
      providerId: candidate.id,
      title: candidate.title,
      artists: candidate.artist ? [candidate.artist] : [],
      ...(candidate.album ? { album: candidate.album } : {}),
      ...(candidate.duration !== undefined ? { duration: candidate.duration } : {}),
    }).score;
  }
  return evaluateCandidate(item, second as LyricsIdentity | null, third).score;
}

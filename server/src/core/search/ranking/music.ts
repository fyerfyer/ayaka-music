/**
 * 搜索结果相关性排序（纯函数，与平台无关）。
 *
 * 顺序：标题匹配 → 艺术家匹配 → 版本偏好/惩罚 → 可播放性 → 来源优先级。
 * 硬过滤在 song-versions 完成；这里只处理保留后的候选，避免把排序和过滤混在一起。
 */
import type { MusicItem, SearchSort } from '@ayaka-music-pipe/plugin-sdk';
import { querySubject, type VersionFlag } from '../song-versions/index.js';
import { normalizeText, type SearchEntry } from '../text/normalize.js';
import { textSimilarity, tokenCoverage } from '../text/similarity.js';
import { coreTitle, normalizeSpaced } from '../text/title.js';
import { scriptAffinity } from '../text/script.js';
import { podcastIntentScore } from './podcast.js';

export interface RankContext {
  query: string;
  wanted: Set<VersionFlag>;
  sourcePriority?: string[];
  sort?: SearchSort;
  /** 播客单集：儿童/有声书降权，歌ってみた/cover/歌曲合集加分 */
  podcast?: boolean;
  /** 新鲜度计算基准；缺省 Date.now() */
  now?: number;
}

export interface RankedEntry<T extends SearchEntry = SearchEntry> {
  item: T;
  score: number;
  flags: VersionFlag[];
  /** 原始顺序，作为稳定 tie-breaker */
  order: number;
  /** 标题/艺术家/专辑是否与查询有实际匹配信号；时间排序用它剔除“只是最近发布”的无关条目。 */
  relevant?: boolean;
}

const VERSION_BONUS: Record<VersionFlag, number> = {
  instrumental: 35,
  karaoke: 30,
  arrangement: 30,
  tutorial: 30,
  cover: 28,
  live: 28,
  remix: 22,
  short: 18,
  clip: 18,
  acoustic: 18,
  spedup: 12,
  slowed: 12,
};

const VERSION_PENALTY: Record<VersionFlag, number> = {
  instrumental: -140,
  karaoke: -300,
  arrangement: -130,
  tutorial: -300,
  cover: -22,
  live: -32,
  remix: -14,
  short: -38,
  clip: -300,
  acoustic: -22,
  spedup: -26,
  slowed: -22,
};

/** 与 normalizeText 不同：保留空格，用于 token 覆盖匹配。 */
function matchTitleScore(title: string, queryBase: string, queryFull: string): number {
  if (!queryBase && !queryFull) return 0;
  const variants = [
    normalizeSpaced(title),
    coreTitle(title),
    querySubject(title),
  ].filter(Boolean);
  let best = 0;
  for (const variant of variants) {
    for (const query of [queryBase, queryFull]) {
      if (!query) continue;
      let score = 0;
      if (variant === query) score = 55;
      else if (variant.startsWith(query)) score = 40;
      else if (variant.includes(query)) score = 28;
      else {
        const coverage = tokenCoverage(query, variant);
        score = coverage >= 0.75 ? 18 : coverage >= 0.5 ? 12 : 0;
      }
      best = Math.max(best, score);
    }
  }

  // 查询是「歌名 + 艺术家」时（如「群青 YOASOBI」「米津玄師 Lemon」），
  // 标题精确等于其中一个歌名 token 也应算强匹配；否则会被同艺术家的其他歌压住。
  const queryText = `${queryBase} ${queryFull}`;
  const hasCjk = /[\u3400-\u9fff\u3040-\u30ff]/u.test(queryText);
  for (const token of queryFull.split(' ').filter(Boolean)) {
    const tokenIsCjk = /[\u3400-\u9fff\u3040-\u30ff]/u.test(token);
    const eligible = (tokenIsCjk && token.length >= 2) || (hasCjk && /^[a-z0-9]+$/i.test(token) && token.length >= 4);
    if (!eligible) continue;
    if (variants.some((variant) => variant === token)) best = Math.max(best, 52);
  }
  return best;
}

function matchArtistScore(artist: string, queryBase: string, queryFull: string): number {
  const artistNorm = normalizeSpaced(artist);
  if (!artistNorm) return 0;
  const queries = [queryBase, queryFull].filter(Boolean);
  let best = 0;
  for (const query of queries) {
    const queryTokens = query.split(' ').filter(Boolean);
    if (!queryTokens.length) continue;
    if (query === artistNorm) best = Math.max(best, 35);
    else if (query.includes(artistNorm) && artistNorm.length >= 2) best = Math.max(best, 35);
    else if (queryTokens.some((token) => token.length >= 2 && (token.includes(artistNorm) || artistNorm.includes(token)))) {
      best = Math.max(best, 30);
    } else {
      const coverage = tokenCoverage(artistNorm, query);
      if (coverage >= 0.5) best = Math.max(best, 18);
    }
  }
  return best;
}

function primaryArtist(artist: string): string {
  return (
    artist
      .split(/[/、,&]|\bfeat\.?\b|\bft\.?\b/i)
      .map((part) => part.trim())
      .find(Boolean) ?? ''
  );
}

function versionScore(flags: VersionFlag[], wanted: Set<VersionFlag>): number {
  let score = 0;
  for (const flag of flags) {
    score += wanted.has(flag) ? VERSION_BONUS[flag] : VERSION_PENALTY[flag];
  }
  return score;
}

function sourceRank(platform: string, priority: string[]): number {
  const idx = priority.indexOf(platform);
  return idx === -1 ? priority.length : idx;
}

/**
 * 「最新」意图的新鲜度分：只做小幅加减，不能压过标题/艺人精确匹配。
 * 没带 publishedAt 的条目得 0（网易云曲库搜索通常没有发布日期）。
 */
function freshnessScore(item: MusicItem, context: RankContext): number {
  if (context.sort !== 'latest' || item.publishedAt === undefined) return 0;
  const ageDays = ((context.now ?? Date.now()) - item.publishedAt * 1000) / 86_400_000;
  if (!Number.isFinite(ageDays) || ageDays < 0) return 0;
  if (ageDays <= 30) return 12;
  if (ageDays <= 90) return 9;
  if (ageDays <= 365) return 5;
  if (ageDays <= 730) return -4;
  return -28;
}

/** 单条打分；ArtistItem 没有 title/artist，返回 0 由原顺序处理。 */
export function scoreEntry<T extends SearchEntry>(
  item: T,
  context: RankContext,
  order: number,
  flags: VersionFlag[] = [],
): RankedEntry<T> {
  if (!('title' in item)) {
    return { item, score: 0, flags: [], order, relevant: true };
  }
  const music = item as MusicItem & T;
  const queryFull = normalizeSpaced(context.query);
  const queryBase = querySubject(context.query) || queryFull;
  let titleScore = matchTitleScore(music.title, queryBase, queryFull);
  let artistScore = matchArtistScore(music.artist ?? '', queryBase, queryFull);
  const albumScore = music.album && queryBase && normalizeSpaced(music.album).includes(queryBase) ? 6 : 0;

  // 查询同时含歌名与艺术家（如「YOASOBI アイドル」）时，标题只命中歌名也该按精确命中算，
  // 否则会被标题里同时带艺术家名的 remix/翻奏反超。
  const titleNorm = normalizeSpaced(music.title);
  const artistNorm = normalizeSpaced(music.artist ?? '');
  if (
    titleNorm.length >= 2 &&
    artistNorm.length >= 2 &&
    queryFull.includes(titleNorm) &&
    queryFull.includes(artistNorm)
  ) {
    titleScore = Math.max(titleScore, 55);
  }
  // 多词查询里只命中艺术家、没命中歌名的同歌手其他歌，不能压过标题匹配的翻唱/替代版本
  if (titleScore === 0 && queryFull.split(' ').filter(Boolean).length >= 2) {
    artistScore = Math.min(artistScore, 22);
  }

  const exactCanonical =
    titleScore >= 55 &&
    !flags.includes('cover') &&
    !flags.includes('live') &&
    !flags.includes('remix');
  const playableScore =
    music.playable === false ? (exactCanonical ? 0 : -28) : music.playable === true ? 4 : 0;
  // 查询是日文时，同名中文歌不能靠标题精确压过日文原曲；中文查询只轻微偏向中文。
  const languageScore = scriptAffinity(context.query, `${music.title} ${music.artist ?? ''}`);
  const podcastScore = context.podcast ? podcastIntentScore(music) : 0;

  const score =
    titleScore +
    artistScore +
    albumScore +
    versionScore(flags, context.wanted) +
    playableScore +
    languageScore +
    podcastScore +
    freshnessScore(music, context) -
    sourceRank(item.platform, context.sourcePriority ?? []) * 0.01;

  return {
    item,
    score,
    flags,
    order,
    relevant: titleScore > 0 || artistScore > 0 || albumScore > 0,
  };
}

/** 排名并保持稳定顺序；分数相同按来源优先级、原始顺序。 */
export function rankEntries<T extends SearchEntry>(
  items: T[],
  context: RankContext,
  flagsOf: (item: T) => VersionFlag[] = () => [],
): RankedEntry<T>[] {
  return items
    .map((item, order) => scoreEntry(item, context, order, flagsOf(item)))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const bySource = sourceRank(a.item.platform, context.sourcePriority ?? []) -
        sourceRank(b.item.platform, context.sourcePriority ?? []);
      if (bySource !== 0) return bySource;
      return a.order - b.order;
    });
}

function durationClose(a: MusicItem, b: MusicItem, toleranceSec: number): boolean {
  if (a.duration === undefined || b.duration === undefined) return false;
  return Math.abs(a.duration - b.duration) <= toleranceSec;
}

function sameFlags(a: VersionFlag[], b: VersionFlag[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

export interface DedupeOptions {
  /** core：忽略括号里的版本词；full：保留完整标题（关闭版本识别时用，避免把伴奏/切片当重复项合并）。 */
  titleMode?: 'core' | 'full';
}

function titleIdentity(item: MusicItem, mode: 'core' | 'full'): string {
  return normalizeText(mode === 'core' ? coreTitle(item.title) || item.title : item.title);
}

function exactKey(item: MusicItem, flags: VersionFlag[], mode: 'core' | 'full'): string {
  return [
    titleIdentity(item, mode),
    normalizeText(primaryArtist(item.artist)),
    [...flags].sort().join(','),
  ].join('|');
}

/**
 * 去重：先按「核心标题 + 主艺术家 + 版本 flags」精确合并；
 * 再对同一平台、无 cover/live/remix 标记、标题高度相似且时长接近的搬运/重传做保守聚合。
 * 不同歌手的翻唱不会被按标题误删。
 */
export function dedupeRanked<E extends RankedEntry<SearchEntry>>(
  entries: E[],
  options: DedupeOptions = {},
): E[] {
  const mode = options.titleMode ?? 'core';
  const kept: E[] = [];
  const exact = new Set<string>();
  for (const entry of entries) {
    if (!('title' in entry.item)) {
      kept.push(entry);
      continue;
    }
    const music = entry.item as MusicItem;
    const key = exactKey(music, entry.flags, mode);
    if (exact.has(key)) continue;

    const nearDuplicate = kept.some((other) => {
      if (!('title' in other.item)) return false;
      const prev = other.item as MusicItem;
      if (prev.platform !== music.platform) return false;
      if (!sameFlags(entry.flags, other.flags)) return false;
      if (entry.flags.some((flag) => flag === 'cover' || flag === 'live' || flag === 'remix')) {
        return false;
      }
      if (!durationClose(prev, music, 2)) return false;
      return textSimilarity(titleIdentity(prev, mode), titleIdentity(music, mode)) >= 0.98;
    });
    if (nearDuplicate) continue;

    exact.add(key);
    kept.push(entry);
  }
  return kept;
}

export interface SelectOptions {
  limit: number;
  maxShare?: number;
  includeTail?: boolean;
}

export interface SelectRankedResult<E extends RankedEntry<SearchEntry>> {
  /** head + tail（includeTail=false 时只有 head） */
  entries: E[];
  headEntries: E[];
  headCounts: Record<string, number>;
  availableCount: number;
}

/**
 * 按分数全局选取 head，同时限制单来源占比（默认 60%）。
 * 与旧 round-robin 不同：先看相关性，再用配额保证来源多样性。
 * 返回完整 RankedEntry，保留 flags/score/reasons 等候选元信息。
 */
export function selectRankedBySourceCap<E extends RankedEntry<SearchEntry>>(
  entries: E[],
  options: SelectOptions,
): SelectRankedResult<E> {
  const limit = options.limit;
  const maxShare = options.maxShare ?? 0.6;
  const includeTail = options.includeTail ?? true;
  const availableCount = entries.length;
  if (limit <= 0) {
    return {
      entries,
      headEntries: entries,
      headCounts: countBySource(entries.map((entry) => entry.item)),
      availableCount,
    };
  }

  const sources = new Set(entries.map((entry) => entry.item.platform));
  const cap = sources.size > 1 ? Math.max(1, Math.floor(limit * maxShare)) : limit;
  const head: E[] = [];
  const headCounts: Record<string, number> = {};
  for (const entry of entries) {
    if (head.length >= limit) break;
    const platform = entry.item.platform;
    if ((headCounts[platform] ?? 0) >= cap) continue;
    head.push(entry);
    headCounts[platform] = (headCounts[platform] ?? 0) + 1;
  }

  const headSet = new Set(head);
  const tail = entries.filter((entry) => !headSet.has(entry));
  return {
    entries: includeTail ? [...head, ...tail] : head,
    headEntries: head,
    headCounts,
    availableCount,
  };
}

function countBySource(items: SearchEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.platform] = (counts[item.platform] ?? 0) + 1;
  return counts;
}

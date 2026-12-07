/**
 * 跨源去重：同一（归一化标题 + 艺术家）只保留一条。
 * 偏好顺序：可播放优先 → 来源优先 → 原始顺序（可播放未知与 true 同档，false 沉底）。
 */
import { entryArtist, entryTitle, normalizeText, type SearchEntry } from '../text/normalize.js';

export interface DedupeOptions {
  /** 平台优先级（越靠前越优先）；未列出的平台排在后面。 */
  sourcePriority?: string[];
}

function playableRank(item: SearchEntry): number {
  const playable = (item as { playable?: boolean }).playable;
  if (playable === true) return 2;
  if (playable === false) return 0;
  return 1;
}

function sourceRank(item: SearchEntry, priority: string[]): number {
  const idx = priority.indexOf(item.platform);
  return idx === -1 ? priority.length : idx;
}

interface Candidate<T> {
  item: T;
  playable: number;
  source: number;
  order: number;
}

/**
 * 按偏好选择重复条目，并保持被选中条目的原始相对顺序。
 * 空艺术家也参与去重（同标题同空艺术家视为重复）；同名不同歌手不会误删。
 */
export function dedupeWithPreference<T extends SearchEntry>(
  items: T[],
  options: DedupeOptions = {},
): T[] {
  const priority = options.sourcePriority ?? [];
  const chosen = new Map<string, Candidate<T>>();
  items.forEach((item, order) => {
    const key = `${normalizeText(entryTitle(item))}|${normalizeText(entryArtist(item))}`;
    const candidate: Candidate<T> = {
      item,
      playable: playableRank(item),
      source: sourceRank(item, priority),
      order,
    };
    const prev = chosen.get(key);
    if (!prev) {
      chosen.set(key, candidate);
      return;
    }
    if (candidate.playable > prev.playable) {
      chosen.set(key, candidate);
      return;
    }
    if (candidate.playable < prev.playable) return;
    if (candidate.source < prev.source) {
      chosen.set(key, candidate);
      return;
    }
    if (candidate.source === prev.source && candidate.order < prev.order) {
      chosen.set(key, candidate);
    }
  });
  return [...chosen.values()]
    .sort((a, b) => a.order - b.order)
    .map((c) => c.item);
}

/** 不可播放（playable === false）条目稳定沉底；可播放条目保持原相对顺序。 */
export function demoteUnplayable<T extends SearchEntry>(items: T[]): T[] {
  const isUnplayable = (item: T): boolean => (item as { playable?: boolean }).playable === false;
  return [...items.filter((item) => !isUnplayable(item)), ...items.filter(isUnplayable)];
}

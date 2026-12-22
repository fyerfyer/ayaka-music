/**
 * 最近检索结果缓存：search_music / get_artist_works / import_url 执行时把完整 MusicItem
 * 记进进程内 LRU（key = platform:id）。写工具收到的是模型回传的精简条目，
 * 执行前经此脱水还原完整条目（尤其 cover/extra），避免 upsertTrack 整行覆盖抹掉富数据。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

/**
 * 完整目录任务里 20+ 次 search_music（每次上游 30 条）就会超过 500 条，
 * 早期作品条目会被淘汰，导致 present_recommendations 无法还原（实测 HULOTTE 会话移除 4 条）。
 * 2000 条在内存中仅数 MB，足够覆盖单轮/多轮完整目录任务。
 */
const MAX_ENTRIES = 2000;

const cache = new Map<string, MusicItem>();

export function rememberItems(items: MusicItem[]): void {
  for (const item of items) {
    const key = `${item.platform}:${item.id}`;
    cache.delete(key);
    cache.set(key, item);
  }
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function findRecentItem(platform: string, id: string): MusicItem | null {
  return cache.get(`${platform}:${id}`) ?? null;
}

/** 最近搜索结果快照；analyze_track 用来优先找已搜到的同曲可播版本。 */
export function listRecentItems(): MusicItem[] {
  return [...cache.values()];
}

export function clearRecentItems(): void {
  cache.clear();
}

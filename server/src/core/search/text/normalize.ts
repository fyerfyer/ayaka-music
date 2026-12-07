/**
 * 搜索结果归一化工具：跨源去重、交错与噪音过滤共用同一套标题/艺术家语义。
 * 平台字段差异留在插件包，这里只做与平台无关的文本归一。
 */
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';

export type SearchEntry = MusicItem | ArtistItem;

/** 全角 → 半角、小写、剔除空白/标点/符号（兼容「群青(English)」这类全半角差异）。 */
export function normalizeText(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 音乐条目取 title，作品容器取 name。 */
export function entryTitle(item: SearchEntry): string {
  return 'title' in item ? item.title : item.name;
}

/** 去重用的艺术家维度：音乐条目取 artist，歌手/频道容器取 name（容器之间按名称互斥）。 */
export function entryArtist(item: SearchEntry): string {
  return 'title' in item ? item.artist : item.name;
}

/** 给 Jev 裁判/日志展示的标签：频道加前缀，避免与歌曲标题混淆。 */
export function entryLabel(item: SearchEntry): string {
  return 'title' in item ? item.title : `【频道】${item.name}`;
}

/** 统计 head 中每来源条数；只用于响应展示，不参与筛选。 */
export function countBySource(items: SearchEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.platform] = (counts[item.platform] ?? 0) + 1;
  return counts;
}

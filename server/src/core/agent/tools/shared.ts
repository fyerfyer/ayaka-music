/**
 * 工具公共件：给模型的精简条目形态、出参截断上限、公共 zod schema。
 * 截断上限刻意收紧（模型上下文与平台风控双重成本控制），truncated 标记让模型知道还有更多。
 */
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

/** 上游单次检索条数（search_music 上游页大小，工具层再按页切片） */
export const SEARCH_MUSIC_MAX_ITEMS = 30;
/** search_music 工具页大小 */
export const SEARCH_MUSIC_PAGE_SIZE = 10;
export const SEARCH_MUSIC_POOL_TTL_MS = 5 * 60_000;
/** 纯只读网络/检索工具的结果缓存 TTL（重复相同入参直接复用，写操作后清空）。 */
export const READ_TOOL_CACHE_TTL_MS = 5 * 60_000;
/** 依赖可变本地状态（library/subscriptions）/短时效读结果的缓存 TTL。 */
export const STATE_TOOL_CACHE_TTL_MS = 60_000;
export const SEARCH_MUSIC_POOL_MAX_ENTRIES = 30;
export const ARTIST_WORKS_MAX_ITEMS = 20;
/** 写工具单次批量上限（防模型一口气塞几百条刷爆队列/下载器） */
export const WRITE_TOOLS_MAX_ITEMS = 30;

/**
 * 给模型/UI 的条目形态：
 * - 模型侧由各工具的 toModelOutput 转成紧凑文本，不会看到 cover/extra；
 * - UI 工具卡直接消费 execute 输出，必须保留 cover/type/extra，
 *   否则卡片只有默认音符图标，RSS 等依赖 extra.audioUrl 的源也无法从卡片播放。
 */
export interface SlimMusicItem {
  platform: string;
  id: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  duration?: number;
  /** 发布时间（Unix 秒）；只有部分平台提供 */
  publishedAt?: number;
  type?: 'music' | 'podcast';
  playable?: boolean;
  /** 平台私有播放字段（如 RSS audioUrl、B 站 bvid）；只给 UI/播放链路，不进模型文本。 */
  extra?: Record<string, unknown>;
}

export function slimMusicItem(item: MusicItem): SlimMusicItem {
  return {
    platform: item.platform,
    id: item.id,
    title: item.title,
    artist: item.artist,
    album: item.album,
    ...(item.cover ? { cover: item.cover } : {}),
    duration: item.duration,
    ...(item.publishedAt !== undefined ? { publishedAt: item.publishedAt } : {}),
    ...(item.type ? { type: item.type } : {}),
    playable: item.playable,
    ...(item.extra ? { extra: item.extra } : {}),
  };
}

export const slimMusicItemSchema = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  title: z.string().min(1),
  artist: z.string(),
  album: z.string().optional(),
  cover: z.string().optional(),
  duration: z.number().optional(),
  publishedAt: z.number().optional(),
  type: z.enum(['music', 'podcast']).optional(),
  playable: z.boolean().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

export const slimArtistItemSchema = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  name: z.string(),
  avatar: z.string().optional(),
  fans: z.number().optional(),
  description: z.string().optional(),
  worksCount: z.number().optional(),
  aliases: z.array(z.string()).optional(),
  ownerName: z.string().optional(),
  kind: z.enum(['podcast_channel', 'artist', 'up', 'rss']).optional(),
  verified: z.boolean().optional(),
});

/** execute 异常统一归一为结果里的 error 字段（不中断 agent 循环）。 */
export function toolError(err: unknown): { error: string } {
  return { error: err instanceof Error ? err.message : String(err) };
}

/**
 * 写工具只接受服务端索引里真实存在的条目（recent-results / library）。
 * 模型编造的 platform:id 不能靠标题/艺人兜底落库，否则会写出指向不存在条目的歌单/下载任务。
 */
export function resolveMusicItems(
  resolveItem: (platform: string, id: string) => MusicItem | null,
  items: SlimMusicItem[],
): { items: MusicItem[] } | { error: string; missing: string[] } {
  const resolved: MusicItem[] = [];
  const missing: string[] = [];
  for (const slim of items) {
    const hit = resolveItem(slim.platform, slim.id);
    if (!hit) {
      missing.push(`${slim.platform}:${slim.id}`);
      continue;
    }
    resolved.push(hit);
  }
  if (missing.length > 0) {
    return {
      error:
        `以下条目不在服务端索引中，已拒绝写入：${missing.join(', ')}。` +
        '请先用搜索/个人库工具取得真实结果，并原样使用结果里的 platform/id。',
      missing,
    };
  }
  return { items: resolved };
}

/** 审批卡展示用：用服务端索引覆盖模型回传的标题/艺人等展示字段。 */
export function enrichSlimItem(
  resolveItem: (platform: string, id: string) => MusicItem | null,
  slim: SlimMusicItem,
): SlimMusicItem {
  const resolved = resolveItem(slim.platform, slim.id);
  if (!resolved) {
    return {
      ...slim,
      title: `${slim.title}（服务端未找到）`,
      playable: false,
    };
  }
  return {
    ...slim,
    title: resolved.title,
    artist: resolved.artist,
    ...(resolved.album !== undefined ? { album: resolved.album } : {}),
    ...(resolved.cover !== undefined ? { cover: resolved.cover } : {}),
    ...(resolved.duration !== undefined ? { duration: resolved.duration } : {}),
    playable: resolved.playable,
  };
}

/** Unix 秒 → YYYY-MM-DD（UTC，仅用于给模型核对发布日期）。 */
export function formatUnixDate(seconds: number | undefined): string | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/** 给模型的紧凑列表文本：一行一首，不带 cover/extra。 */
export function formatSlimItemsForModel(items: SlimMusicItem[], max = 30): string {
  return items
    .slice(0, max)
    .map((item, i) => {
      const flags = item.playable === false ? ' [不可播放]' : '';
      const date = formatUnixDate(item.publishedAt);
      const published = date ? ` [${date}]` : '';
      return `${i + 1}. [${item.platform}/${item.id}] ${item.title} — ${item.artist}${published}${flags}`;
    })
    .join('\n');
}

/** 按 UTF-16 长度截断但避免把代理对（emoji/罕见汉字）切成孤立 high surrogate。 */
export function sliceTextSafe(text: string, maxChars: number): string {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return '';
  let end = Math.min(text.length, Math.floor(maxChars));
  if (end > 0 && end < text.length) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { TrackRow } from './types.js';

/** extra 只接受 JSON 对象；坏行（截断/非对象）按无 extra 处理，不能拖垮队列/歌单/历史读取。 */
function parseExtra(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** DB 行 -> 对外 MusicItem；playable 只在非空时回传。 */
export function rowToMusicItem(row: TrackRow): MusicItem {
  return {
    platform: row.platform,
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album ?? undefined,
    cover: row.cover ?? undefined,
    duration: row.duration ?? undefined,
    type: row.type ?? undefined,
    ...(row.playable === null ? {} : { playable: row.playable === 1 }),
    extra: parseExtra(row.extra),
  };
}

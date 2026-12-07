import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { DB } from '../store.js';
import { prepareCached } from './prepare.js';
import { rowToMusicItem } from './rows.js';
import type { TrackRow } from './types.js';

const UPSERT_TRACK_SQL = `INSERT INTO tracks (platform, id, title, artist, album, cover, duration, type, playable, extra, updated_at)
   VALUES (@platform, @id, @title, @artist, @album, @cover, @duration, @type, @playable, @extra, datetime('now'))
   ON CONFLICT(platform, id) DO UPDATE SET
     title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE tracks.title END,
     artist = CASE WHEN excluded.artist <> '' THEN excluded.artist ELSE tracks.artist END,
     album = COALESCE(NULLIF(excluded.album, ''), tracks.album),
     cover = COALESCE(NULLIF(excluded.cover, ''), tracks.cover),
     duration = COALESCE(excluded.duration, tracks.duration),
     type = COALESCE(excluded.type, tracks.type),
     playable = COALESCE(excluded.playable, tracks.playable),
     extra = COALESCE(excluded.extra, tracks.extra),
     updated_at = datetime('now')`;

function upsertParams(item: MusicItem): Record<string, unknown> {
  return {
    platform: item.platform,
    id: item.id,
    title: item.title ?? '',
    artist: item.artist ?? '',
    album: item.album ?? null,
    cover: item.cover ?? null,
    duration: item.duration ?? null,
    type: item.type ?? null,
    playable: item.playable === undefined ? null : item.playable ? 1 : 0,
    extra: item.extra ? JSON.stringify(item.extra) : null,
  };
}

/**
 * 曲目入库：同主键更新，但 incoming 缺失字段不覆盖已有值。
 * Agent 写工具回传的是精简 MusicItem（无 cover/extra），整行覆盖会抹掉封面等富数据。
 */
export function upsertTrack(db: DB, item: MusicItem): void {
  prepareCached(db, UPSERT_TRACK_SQL).run(upsertParams(item));
}

/** 批量入库：单事务 + 复用同一 prepared statement，避免逐条 prepare/事务开销。 */
export function upsertTracks(db: DB, items: readonly MusicItem[]): void {
  if (items.length === 0) return;
  const statement = prepareCached(db, UPSERT_TRACK_SQL);
  db.transaction(() => {
    for (const item of items) statement.run(upsertParams(item));
  })();
}

export interface TrackRef {
  platform: string;
  id: string;
}

/** 每批键数：row-value OR 展开后参数上限 400，SQLite 默认 999 变量也足够安全。 */
const TRACK_LOOKUP_CHUNK = 200;

/**
 * 批量读曲目，返回与输入等长、顺序一致的数组（缺失位置为 null）。
 * 播放队列快照/订阅更新流用它替代逐条 getTrack 的 N+1 查询。
 */
export function getTracks(db: DB, keys: readonly TrackRef[]): Array<MusicItem | null> {
  if (keys.length === 0) return [];
  const found = new Map<string, MusicItem>();
  for (let offset = 0; offset < keys.length; offset += TRACK_LOOKUP_CHUNK) {
    const chunk = keys.slice(offset, offset + TRACK_LOOKUP_CHUNK);
    const where = chunk.map(() => '(platform = ? AND id = ?)').join(' OR ');
    const params: string[] = [];
    for (const key of chunk) params.push(key.platform, key.id);
    const rows = prepareCached(db, `SELECT * FROM tracks WHERE ${where}`).all(...params) as TrackRow[];
    for (const row of rows) found.set(`${row.platform}\u0000${row.id}`, rowToMusicItem(row));
  }
  return keys.map((key) => found.get(`${key.platform}\u0000${key.id}`) ?? null);
}

/** 歌词源/元数据补全拿到封面后写回；只接受非空值，不覆盖已有封面。 */
export function updateTrackCover(
  db: DB,
  platform: string,
  id: string,
  cover: string,
): boolean {
  if (!cover.trim()) return false;
  const result = prepareCached(
    db,
    `UPDATE tracks SET cover = @cover, updated_at = datetime('now')
     WHERE platform = @platform AND id = @id AND (cover IS NULL OR cover = '')`,
  ).run({ platform, id, cover });
  return result.changes > 0;
}

export function getTrack(db: DB, platform: string, id: string): MusicItem | null {
  const row = prepareCached(db, 'SELECT * FROM tracks WHERE platform = ? AND id = ?').get(
    platform,
    id,
  ) as TrackRow | undefined;
  return row ? rowToMusicItem(row) : null;
}

/** 按标题/艺术家模糊搜索；不传 q 时按最近入库倒序。 */
export function searchTracks(db: DB, q?: string, limit = 100): MusicItem[] {
  const rows = q
    ? (prepareCached(
        db,
        `SELECT * FROM tracks
         WHERE title LIKE @like OR artist LIKE @like
         ORDER BY updated_at DESC LIMIT @limit`,
      ).all({ like: `%${q}%`, limit }) as TrackRow[])
    : (prepareCached(db, 'SELECT * FROM tracks ORDER BY updated_at DESC LIMIT ?').all(
        limit,
      ) as TrackRow[]);
  return rows.map(rowToMusicItem);
}

/**
 * 本地曲目重新出现时恢复可播放；这里用显式 replace，而不是 upsertTrack：
 * upsertTrack 的 COALESCE 语义不会覆盖已存在的旧封面/时长，重新扫描标签后无法更新。
 */
export function replaceTrackMetadata(db: DB, item: MusicItem): void {
  prepareCached(
    db,
    `UPDATE tracks SET
       title = @title, artist = @artist, album = @album, cover = @cover,
       duration = @duration, type = @type, playable = @playable, extra = @extra,
       updated_at = datetime('now')
     WHERE platform = @platform AND id = @id`,
  ).run({
    platform: item.platform,
    id: item.id,
    title: item.title ?? '',
    artist: item.artist ?? '',
    album: item.album ?? null,
    cover: item.cover ?? null,
    duration: item.duration ?? null,
    type: item.type ?? null,
    playable: item.playable === undefined ? null : item.playable ? 1 : 0,
    extra: item.extra ? JSON.stringify(item.extra) : null,
  });
}

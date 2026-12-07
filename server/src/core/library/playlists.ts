import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { DB } from '../store.js';
import { prepareCached } from './prepare.js';
import { rowToMusicItem } from './rows.js';
import { upsertTracks } from './tracks.js';
import type { PlaylistItemRow, PlaylistRow, TrackRow } from './types.js';

export function createPlaylist(db: DB, name: string): PlaylistRow {
  const result = prepareCached(db, 'INSERT INTO playlists (name) VALUES (?)').run(name);
  return prepareCached(db, 'SELECT * FROM playlists WHERE id = ?').get(
    result.lastInsertRowid,
  ) as PlaylistRow;
}

export function listPlaylists(db: DB): PlaylistRow[] {
  return prepareCached(
    db,
    `SELECT p.*, (SELECT COUNT(*) FROM playlist_items i WHERE i.playlist_id = p.id) AS item_count
     FROM playlists p ORDER BY p.created_at DESC`,
  ).all() as PlaylistRow[];
}

export function getPlaylist(
  db: DB,
  id: number,
): (PlaylistRow & { items: PlaylistItemRow[] }) | null {
  const playlist = prepareCached(db, 'SELECT * FROM playlists WHERE id = ?').get(id) as
    | PlaylistRow
    | undefined;
  if (!playlist) return null;
  const items = prepareCached(
    db,
    'SELECT * FROM playlist_items WHERE playlist_id = ? ORDER BY position, added_at',
  ).all(id) as PlaylistItemRow[];
  return { ...playlist, items };
}

/** 歌单详情（含曲目完整数据），播放/导出用。 */
export function getPlaylistItems(db: DB, id: number): MusicItem[] {
  const rows = prepareCached(
    db,
    `SELECT t.* FROM playlist_items i JOIN tracks t ON t.platform = i.platform AND t.id = i.id
     WHERE i.playlist_id = ? ORDER BY i.position, i.added_at`,
  ).all(id) as TrackRow[];
  return rows.map(rowToMusicItem);
}

export function deletePlaylist(db: DB, id: number): void {
  prepareCached(db, 'DELETE FROM playlists WHERE id = ?').run(id);
}

/** 追加条目（先入库曲目，再按当前最大 position 续排）；重复条目跳过，返回实际新增数。 */
export function addPlaylistItems(db: DB, playlistId: number, items: MusicItem[]): number {
  const maxPos = getMaxPosition(db, playlistId);
  const insert = prepareCached(
    db,
    'INSERT OR IGNORE INTO playlist_items (playlist_id, platform, id, position) VALUES (?, ?, ?, ?)',
  );
  let inserted = 0;
  db.transaction(() => {
    upsertTracks(db, items);
    items.forEach((item, i) => {
      inserted += insert.run(playlistId, item.platform, item.id, maxPos + i + 1).changes;
    });
  })();
  return inserted;
}

export function removePlaylistItem(
  db: DB,
  playlistId: number,
  platform: string,
  id: string,
): void {
  prepareCached(
    db,
    'DELETE FROM playlist_items WHERE playlist_id = ? AND platform = ? AND id = ?',
  ).run(playlistId, platform, id);
}

export interface PlaylistItemKey {
  platform: string;
  id: string;
}

/** 批量移除条目（同一事务）；返回实际删除数，未知键与重复键忽略。 */
export function removePlaylistItems(
  db: DB,
  playlistId: number,
  items: readonly PlaylistItemKey[],
): number {
  const remove = prepareCached(
    db,
    'DELETE FROM playlist_items WHERE playlist_id = ? AND platform = ? AND id = ?',
  );
  let removed = 0;
  db.transaction(() => {
    for (const item of items) {
      removed += remove.run(playlistId, item.platform, item.id).changes;
    }
  })();
  return removed;
}

/** 全量重排：orderedKeys 为 ["platform:id", ...] 的目标顺序。 */
export function reorderPlaylist(db: DB, playlistId: number, orderedKeys: string[]): void {
  const update = prepareCached(
    db,
    'UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND platform = ? AND id = ?',
  );
  db.transaction(() => {
    orderedKeys.forEach((key, i) => {
      const sep = key.indexOf(':');
      update.run(i + 1, playlistId, key.slice(0, sep), key.slice(sep + 1));
    });
  })();
}

function getMaxPosition(db: DB, playlistId: number): number {
  const row = prepareCached(
    db,
    'SELECT COALESCE(MAX(position), 0) AS max_pos FROM playlist_items WHERE playlist_id = ?',
  ).get(playlistId) as { max_pos: number };
  return row.max_pos;
}

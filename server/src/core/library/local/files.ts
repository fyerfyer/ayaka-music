import fs from 'node:fs';
import type { DB } from '../../store.js';
import { prepareCached } from '../prepare.js';
import type { LocalFileRow } from '../types.js';

export function getLocalFile(db: DB, id: string): LocalFileRow | null {
  return (
    (prepareCached(db, 'SELECT * FROM local_files WHERE id = ?').get(id) as
      | LocalFileRow
      | undefined) ?? null
  );
}

export function getLocalFileByPath(db: DB, filePath: string): LocalFileRow | null {
  return (
    (prepareCached(db, 'SELECT * FROM local_files WHERE path = ?').get(filePath) as
      | LocalFileRow
      | undefined) ?? null
  );
}

/**
 * 曲目可用的本地文件路径（播放本地优先）；本地导入走 local_files。
 * 同一曲目可能有多条 done 行/多个路径，必须按 updated_at 找第一个真实存在的文件：
 * 只取最新一行时，若该文件已被移走，播放会错误回退在线源（用户感知为“点了半天才响”）。
 */
export function findLocalPath(db: DB, platform: string, trackId: string): string | null {
  const rows =
    platform === 'local'
      ? (prepareCached(
          db,
          `SELECT path FROM local_files
           WHERE track_id = ? AND missing = 0
           ORDER BY updated_at DESC`,
        ).all(trackId) as Array<{ path: string }>)
      : (prepareCached(
          db,
          `SELECT path FROM downloads
           WHERE platform = ? AND track_id = ? AND status = 'done' AND path IS NOT NULL
           ORDER BY updated_at DESC`,
        ).all(platform, trackId) as Array<{ path: string }>);
  for (const row of rows) {
    try {
      if (fs.existsSync(row.path)) return row.path;
    } catch {
      // 权限/路径异常：继续找下一个候选
    }
  }
  return null;
}

export interface UpsertLocalFileInput {
  id: string;
  path: string;
  trackId: string;
  size: number;
  mtimeMs: number;
  coverPath?: string | null;
  lyricsPath?: string | null;
  /** 内嵌身份线索 JSON；只给服务端歌词识别用 */
  embeddedJson?: string | null;
  metadataScanned?: boolean;
}

export function upsertLocalFile(db: DB, input: UpsertLocalFileInput): void {
  prepareCached(
    db,
    `INSERT INTO local_files
       (id, path, track_id, size, mtime_ms, missing, cover_path, lyrics_path,
        embedded_json, metadata_scanned, scanned_at)
     VALUES (@id, @path, @trackId, @size, @mtimeMs, 0, @coverPath, @lyricsPath,
             @embeddedJson, @metadataScanned, datetime('now'))
     ON CONFLICT(path) DO UPDATE SET
       track_id = excluded.track_id,
       size = excluded.size,
       mtime_ms = excluded.mtime_ms,
       missing = 0,
       cover_path = COALESCE(excluded.cover_path, local_files.cover_path),
       lyrics_path = COALESCE(excluded.lyrics_path, local_files.lyrics_path),
       embedded_json = excluded.embedded_json,
       metadata_scanned = excluded.metadata_scanned,
       scanned_at = datetime('now'),
       updated_at = datetime('now')`,
  ).run({
    ...input,
    coverPath: input.coverPath ?? null,
    lyricsPath: input.lyricsPath ?? null,
    embeddedJson: input.embeddedJson ?? null,
    metadataScanned: input.metadataScanned ? 1 : 0,
  });
}

/** 扫描结束后把本轮没看到的本地文件标记为缺失；曲目保留，歌单/历史不丢。 */
export function markLocalFilesMissingExcept(db: DB, seenIds: readonly string[]): number {
  if (seenIds.length === 0) {
    const result = prepareCached(
      db,
      'UPDATE local_files SET missing = 1, updated_at = datetime(\'now\') WHERE missing = 0',
    ).run();
    prepareCached(
      db,
      `UPDATE tracks SET playable = 0, extra = json_set(COALESCE(extra, '{}'), '$.localMissing', 1),
         updated_at = datetime('now')
       WHERE platform = 'local'`,
    ).run();
    return result.changes;
  }
  const placeholders = seenIds.map(() => '?').join(',');
  // 占位符数量随扫描规模变化，逐个长度缓存会撑爆语句缓存；仅扫描期调用一次，直接 prepare。
  const rows = db
    .prepare(`SELECT id, track_id FROM local_files WHERE id NOT IN (${placeholders}) AND missing = 0`)
    .all(...seenIds) as Array<{ id: string; track_id: string }>;
  if (rows.length === 0) return 0;
  const mark = prepareCached(
    db,
    'UPDATE local_files SET missing = 1, updated_at = datetime(\'now\') WHERE id = ?',
  );
  const unplayable = prepareCached(
    db,
    `UPDATE tracks SET playable = 0, extra = json_set(COALESCE(extra, '{}'), '$.localMissing', 1),
       updated_at = datetime('now')
     WHERE platform = 'local' AND id = ?`,
  );
  db.transaction(() => {
    for (const row of rows) {
      mark.run(row.id);
      unplayable.run(row.track_id);
    }
  })();
  return rows.length;
}

export function deleteLocalFileRow(db: DB, id: string): void {
  prepareCached(db, 'DELETE FROM local_files WHERE id = ?').run(id);
}

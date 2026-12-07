import fs from 'node:fs';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { DB } from '../store.js';
import { prepareCached } from './prepare.js';
import { rowToMusicItem } from './rows.js';
import type { DownloadedTrackHit, DownloadRow, TrackRow } from './types.js';

export function insertDownload(
  db: DB,
  task: Omit<DownloadRow, 'created_at' | 'updated_at'>,
): void {
  prepareCached(
    db,
    `INSERT INTO downloads (id, platform, track_id, quality, status, path, error, progress)
     VALUES (@id, @platform, @track_id, @quality, @status, @path, @error, @progress)`,
  ).run(task);
}

export function updateDownload(
  db: DB,
  id: string,
  fields: Partial<Pick<DownloadRow, 'status' | 'path' | 'error' | 'progress'>>,
): void {
  const sets = Object.keys(fields)
    .map((key) => `${key} = @${key}`)
    .join(', ');
  prepareCached(
    db,
    `UPDATE downloads SET ${sets}, updated_at = datetime('now') WHERE id = @id`,
  ).run({
    ...fields,
    id,
  });
}

export function getDownload(db: DB, id: string): DownloadRow | null {
  return (
    (prepareCached(db, 'SELECT * FROM downloads WHERE id = ?').get(id) as DownloadRow | undefined) ??
    null
  );
}

export function listDownloads(db: DB, limit = 200): DownloadRow[] {
  return prepareCached(db, 'SELECT * FROM downloads ORDER BY created_at DESC LIMIT ?').all(
    limit,
  ) as DownloadRow[];
}

/** 同曲目最近一条指定状态的任务；下载幂等/活跃去重用。 */
export function findDownloadByTrack(
  db: DB,
  platform: string,
  trackId: string,
  statuses: DownloadRow['status'][],
): DownloadRow | null {
  if (statuses.length === 0) return null;
  const placeholders = statuses.map(() => '?').join(',');
  return (
    (prepareCached(
      db,
      `SELECT * FROM downloads
       WHERE platform = ? AND track_id = ? AND status IN (${placeholders})
       ORDER BY created_at DESC LIMIT 1`,
    ).get(platform, trackId, ...statuses) as DownloadRow | undefined) ?? null
  );
}

export function deleteDownload(db: DB, id: string): void {
  prepareCached(db, 'DELETE FROM downloads WHERE id = ?').run(id);
}

/** 删除同一产物路径的重复 done 行（历史重复下载会留下多条）。 */
export function deleteDownloadsForPath(
  db: DB,
  platform: string,
  trackId: string,
  filePath: string,
): void {
  prepareCached(
    db,
    `DELETE FROM downloads
     WHERE platform = ? AND track_id = ? AND status = 'done' AND path = ?`,
  ).run(platform, trackId, filePath);
}

/** 命中的下载产物路径不再建 local 条目，避免同一文件出现两条曲目。 */
export function isDownloadPath(db: DB, filePath: string): boolean {
  const row = prepareCached(
    db,
    `SELECT 1 AS hit FROM downloads
     WHERE status = 'done' AND path = ? LIMIT 1`,
  ).get(filePath) as { hit: number } | undefined;
  return row !== undefined;
}

export interface ListDownloadedTracksOptions {
  q?: string;
  artist?: string;
  sort?: 'recent' | 'title' | 'artist';
  limit?: number;
  offset?: number;
}

type DownloadedRow = TrackRow & {
  download_path: string;
  downloaded_at: string;
  has_cached_lyrics: number;
};

/**
 * 已下载曲目：同一曲目多条 done 行只取最新一行；最新路径的文件已从磁盘移走时跳过。
 * 这里在 JS 里做去重/存在性检查，因为 downloads 表很小，而 fs 检查无法写进 SQL。
 */
function loadDownloadedRows(db: DB): DownloadedRow[] {
  const rows = prepareCached(
    db,
    `SELECT t.*, d.path AS download_path, d.created_at AS downloaded_at,
            CASE WHEN ly.lrc IS NOT NULL AND ly.lrc <> '' THEN 1 ELSE 0 END AS has_cached_lyrics
     FROM downloads d
     JOIN tracks t ON t.platform = d.platform AND t.id = d.track_id
     LEFT JOIN lyrics ly ON ly.platform = t.platform AND ly.id = t.id
     WHERE d.status = 'done' AND d.path IS NOT NULL
     ORDER BY d.created_at DESC, d.rowid DESC`,
  ).all() as DownloadedRow[];
  const seen = new Set<string>();
  const out: DownloadedRow[] = [];
  for (const row of rows) {
    const key = `${row.platform}:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (!fs.existsSync(row.download_path)) continue;
    } catch {
      continue;
    }
    out.push(row);
  }
  return out;
}

function hasSidecarLyrics(filePath: string): boolean {
  const base = filePath.replace(/\.[^./\\]+$/, '');
  try {
    return fs.existsSync(`${base}.lrc`) || fs.existsSync(`${base}.translation.lrc`);
  } catch {
    return false;
  }
}

function compareDownloadedRows(
  a: DownloadedRow,
  b: DownloadedRow,
  sort: ListDownloadedTracksOptions['sort'],
): number {
  if (sort === 'title') {
    return a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist);
  }
  if (sort === 'artist') {
    return a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
  }
  return b.downloaded_at.localeCompare(a.downloaded_at) || a.title.localeCompare(b.title);
}

export function listDownloadedTracks(
  db: DB,
  options: ListDownloadedTracksOptions = {},
): { items: DownloadedTrackHit[]; total: number } {
  const q = options.q?.trim().toLocaleLowerCase() ?? '';
  const artist = options.artist?.trim().toLocaleLowerCase() ?? '';
  const filtered = loadDownloadedRows(db)
    .filter((row) => {
      if (artist && row.artist.toLocaleLowerCase() !== artist) return false;
      if (!q) return true;
      return (
        row.title.toLocaleLowerCase().includes(q) ||
        row.artist.toLocaleLowerCase().includes(q) ||
        (row.album ?? '').toLocaleLowerCase().includes(q)
      );
    })
    .sort((a, b) => compareDownloadedRows(a, b, options.sort));
  const limit = Math.min(5000, Math.max(1, options.limit ?? 100));
  const offset = Math.max(0, options.offset ?? 0);
  return {
    total: filtered.length,
    items: filtered.slice(offset, offset + limit).map((row) => ({
      item: { ...rowToMusicItem(row), playable: true },
      downloadedAt: row.downloaded_at,
      hasLyrics: row.has_cached_lyrics === 1 || hasSidecarLyrics(row.download_path),
    })),
  };
}

/** 已下载全量曲目（“播放全部”用）；与 listDownloadedTracks 共享去重/失效文件过滤。 */
export function listAllDownloadedItems(db: DB): MusicItem[] {
  return loadDownloadedRows(db).map((row) => ({ ...rowToMusicItem(row), playable: true }));
}

import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { DB } from '../../store.js';
import { rowToMusicItem } from '../rows.js';
import type { LibraryArtistSummary, LocalTrackView, TrackRow } from '../types.js';

/** 本地音乐库 + 已下载曲目的统一曲目集合（UNION 去重同一曲目）。 */
const LIBRARY_TRACKS_CTE = `WITH library_tracks AS (
  SELECT t.* FROM local_files lf
  JOIN tracks t ON t.platform = 'local' AND t.id = lf.track_id
  WHERE lf.missing = 0
  UNION
  SELECT t.* FROM downloads d
  JOIN tracks t ON t.platform = d.platform AND t.id = d.track_id
  WHERE d.status = 'done' AND d.path IS NOT NULL
)`;

export interface ListLocalTracksOptions {
  q?: string;
  artist?: string;
  sort?: 'recent' | 'title' | 'artist';
  limit?: number;
  offset?: number;
  includeMissing?: boolean;
}

export function listLocalTracks(
  db: DB,
  options: ListLocalTracksOptions = {},
): { items: LocalTrackView[]; total: number } {
  const q = options.q?.trim() ?? '';
  const like = `%${q}%`;
  const where = [
    options.includeMissing ? '1=1' : 'lf.missing = 0',
    q ? '(t.title LIKE @like OR t.artist LIKE @like OR t.album LIKE @like)' : '1=1',
    options.artist ? 't.artist = @artist' : '1=1',
  ].join(' AND ');
  const order =
    options.sort === 'title'
      ? 't.title COLLATE NOCASE ASC, t.artist COLLATE NOCASE ASC'
      : options.sort === 'artist'
        ? 't.artist COLLATE NOCASE ASC, t.title COLLATE NOCASE ASC'
        : 'lf.created_at DESC, t.title COLLATE NOCASE ASC';
  const limit = Math.min(5000, Math.max(1, options.limit ?? 100));
  const offset = Math.max(0, options.offset ?? 0);
  const whereParams: Record<string, string | number> = { like };
  if (options.artist) whereParams.artist = options.artist;
  const rows = db
    .prepare(
      `SELECT t.*, lf.path AS lf_path, lf.missing AS lf_missing,
              lf.cover_path AS lf_cover_path, lf.lyrics_path AS lf_lyrics_path,
              lf.created_at AS lf_created_at, lf.scanned_at AS lf_scanned_at,
              ly.source AS ly_source, ly.synced AS ly_synced, ly.lrc AS ly_lrc
       FROM local_files lf
       JOIN tracks t ON t.platform = 'local' AND t.id = lf.track_id
       LEFT JOIN lyrics ly ON ly.platform = 'local' AND ly.id = lf.track_id
       WHERE ${where}
       ORDER BY ${order}
       LIMIT @limit OFFSET @offset`,
    )
    .all({ ...whereParams, limit, offset }) as Array<
    TrackRow & {
      lf_path: string;
      lf_missing: number;
      lf_cover_path: string | null;
      lf_lyrics_path: string | null;
      lf_created_at: string;
      lf_scanned_at: string;
      ly_source: string | null;
      ly_synced: number | null;
      ly_lrc: string | null;
    }
  >;
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM local_files lf
         JOIN tracks t ON t.platform = 'local' AND t.id = lf.track_id
         WHERE ${where}`,
      )
      .get(whereParams) as { count: number }
  ).count;
  return {
    total,
    items: rows.map((row) => ({
      item: rowToMusicItem(row),
      path: row.lf_path,
      missing: row.lf_missing === 1,
      coverPath: row.lf_cover_path,
      lyricsSource: row.ly_source,
      lyricsSynced: row.ly_synced,
      hasLyrics: Boolean(row.ly_lrc) || Boolean(row.lf_lyrics_path),
      addedAt: row.lf_created_at,
      scannedAt: row.lf_scanned_at,
    })),
  };
}

/** 媒体库艺术家聚合：本地音乐 + 已下载曲目，供艺术家卡片页使用。 */
export interface ListLibraryArtistsOptions {
  limit?: number;
  offset?: number;
  /** 艺术家名模糊筛选；分页后仍作用于全库而不是当前页。 */
  q?: string;
}

export function listLibraryArtists(
  db: DB,
  options: ListLibraryArtistsOptions = {},
): { items: LibraryArtistSummary[]; total: number } {
  const limit = Math.min(2000, Math.max(1, options.limit ?? 1000));
  const offset = Math.max(0, options.offset ?? 0);
  const q = options.q?.trim() ?? '';
  const filter = q ? 'AND artist LIKE @like' : '';
  const queryParams: Record<string, string | number> = {
    ...(q ? { like: `%${q}%` } : {}),
    limit,
    offset,
  };
  const totalParams: Record<string, string> = q ? { like: `%${q}%` } : {};
  const rows = db
    .prepare(
      `${LIBRARY_TRACKS_CTE}
       SELECT artist,
              COUNT(*) AS track_count,
              COUNT(DISTINCT NULLIF(album, '')) AS album_count,
              SUM(COALESCE(duration, 0)) AS duration,
              MAX(cover) AS cover
       FROM library_tracks
       WHERE TRIM(artist) <> '' ${filter}
       GROUP BY artist
       ORDER BY artist COLLATE NOCASE ASC
       LIMIT @limit OFFSET @offset`,
    )
    .all(queryParams) as Array<{
    artist: string;
    track_count: number;
    album_count: number;
    duration: number;
    cover: string | null;
  }>;
  const total = (
    db
      .prepare(
        `${LIBRARY_TRACKS_CTE}
         SELECT COUNT(DISTINCT artist) AS count
         FROM library_tracks
         WHERE TRIM(artist) <> '' ${filter}`,
      )
      .get(totalParams) as { count: number }
  ).count;
  return {
    total,
    items: rows.map((row) => ({
      artist: row.artist,
      trackCount: row.track_count,
      albumCount: row.album_count,
      cover: row.cover,
      duration: row.duration ?? 0,
    })),
  };
}

/** 本地音乐全量曲目（“播放全部”用）：不分页，按扫描时间倒序 + 标题。 */
export function listAllLocalItems(db: DB): MusicItem[] {
  const rows = db
    .prepare(
      `SELECT t.* FROM local_files lf
       JOIN tracks t ON t.platform = 'local' AND t.id = lf.track_id
       WHERE lf.missing = 0
       ORDER BY lf.created_at DESC, t.title COLLATE NOCASE ASC`,
    )
    .all() as TrackRow[];
  return rows.map(rowToMusicItem);
}

/** 某个艺术家在本地音乐 + 已下载曲目里的全部曲目。 */
export function listLibraryTracksByArtist(db: DB, artist: string, limit = 5000): MusicItem[] {
  const rows = db
    .prepare(
      `${LIBRARY_TRACKS_CTE}
       SELECT * FROM library_tracks
       WHERE artist = @artist
       ORDER BY title COLLATE NOCASE ASC
       LIMIT @limit`,
    )
    .all({ artist, limit: Math.min(5000, Math.max(1, limit)) }) as TrackRow[];
  return rows.map(rowToMusicItem);
}

export function localStats(db: DB): {
  tracks: number;
  albums: number;
  artists: number;
  missing: number;
} {
  const row = db
    .prepare(
      `SELECT SUM(CASE WHEN lf.missing = 0 THEN 1 ELSE 0 END) AS tracks,
              COUNT(DISTINCT CASE WHEN lf.missing = 0 THEN NULLIF(t.album, '') END) AS albums,
              COUNT(DISTINCT CASE WHEN lf.missing = 0 THEN NULLIF(t.artist, '') END) AS artists,
              SUM(CASE WHEN lf.missing = 1 THEN 1 ELSE 0 END) AS missing
       FROM local_files lf
       JOIN tracks t ON t.platform = 'local' AND t.id = lf.track_id`,
    )
    .get() as { tracks: number; albums: number; artists: number; missing: number | null };
  return {
    tracks: row.tracks ?? 0,
    albums: row.albums ?? 0,
    artists: row.artists ?? 0,
    missing: row.missing ?? 0,
  };
}

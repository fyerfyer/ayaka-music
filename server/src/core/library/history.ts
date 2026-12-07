import type { DB } from '../store.js';
import { prepareCached } from './prepare.js';
import type { HistoryRow } from './types.js';

export function addHistory(db: DB, platform: string, id: string): void {
  prepareCached(db, 'INSERT INTO history (platform, track_id) VALUES (?, ?)').run(platform, id);
}

export function clearHistory(db: DB): void {
  prepareCached(db, 'DELETE FROM history').run();
}

export function recentHistory(db: DB, limit = 50, offset = 0): HistoryRow[] {
  const rows = prepareCached(
    db,
    `SELECT h.id, h.platform, h.track_id, h.played_at,
              t.platform AS t_platform, t.id AS t_id, t.title AS t_title, t.artist AS t_artist,
              t.album AS t_album, t.cover AS t_cover, t.duration AS t_duration, t.type AS t_type,
              t.playable AS t_playable, t.extra AS t_extra, t.created_at AS t_created_at, t.updated_at AS t_updated_at
       FROM history h
       LEFT JOIN tracks t ON t.platform = h.platform AND t.id = h.track_id
       ORDER BY h.played_at DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, Math.max(0, offset)) as Array<{
    id: number;
    platform: string;
    track_id: string;
    played_at: string;
    t_platform: string | null;
    t_id: string | null;
    t_title: string | null;
    t_artist: string | null;
    t_album: string | null;
    t_cover: string | null;
    t_duration: number | null;
    t_type: 'music' | 'podcast' | null;
    t_playable: number | null;
    t_extra: string | null;
    t_created_at: string | null;
    t_updated_at: string | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    platform: row.platform,
    track_id: row.track_id,
    played_at: row.played_at,
    track:
      row.t_platform && row.t_id
        ? {
            platform: row.t_platform,
            id: row.t_id,
            title: row.t_title ?? '',
            artist: row.t_artist ?? '',
            album: row.t_album,
            cover: row.t_cover,
            duration: row.t_duration,
            type: row.t_type,
            playable: row.t_playable,
            extra: row.t_extra,
            created_at: row.t_created_at ?? '',
            updated_at: row.t_updated_at ?? '',
          }
        : null,
  }));
}

export function historyCount(db: DB): number {
  const row = prepareCached(db, 'SELECT COUNT(*) AS count FROM history').get() as {
    count: number;
  };
  return row.count;
}

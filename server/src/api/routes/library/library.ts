import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HistoryRow, Library, TrackRow } from '../../../core/library/index.js';

const querySchema = z.object({
  q: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const artistListQuerySchema = z.object({
  q: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(1000),
  offset: z.coerce.number().int().min(0).default(0),
});

const artistTracksQuerySchema = z.object({
  artist: z.string().min(1),
  limit: z.coerce.number().int().min(1).max(5000).default(5000),
});

function parseExtra(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** 历史行里的 track 来自 JOIN tracks；转成前端 MusicItem 形状（extra 还原为对象）。 */
function historyTrack(track: TrackRow | null) {
  if (!track) return null;
  const extra = parseExtra(track.extra);
  return {
    platform: track.platform,
    id: track.id,
    title: track.title,
    artist: track.artist,
    ...(track.album ? { album: track.album } : {}),
    ...(track.cover ? { cover: track.cover } : {}),
    ...(track.duration !== null ? { duration: track.duration } : {}),
    ...(track.type ? { type: track.type } : {}),
    ...(track.playable !== null ? { playable: track.playable === 1 } : {}),
    ...(extra ? { extra } : {}),
  };
}

function historyItem(row: HistoryRow) {
  const raw = row.played_at.includes('T') ? row.played_at : `${row.played_at.replace(' ', 'T')}Z`;
  return {
    id: row.id,
    platform: row.platform,
    trackId: row.track_id,
    playedAt: new Date(raw).toISOString(),
    track: historyTrack(row.track),
  };
}

export function registerLibraryRoutes(app: FastifyInstance, library: Library): void {
  app.get('/api/library/tracks', async (req) => {
    const { q, limit } = querySchema.parse(req.query);
    return { tracks: library.searchTracks(q, limit) };
  });

  app.get('/api/library/artists', async (req) => {
    const { q, limit, offset } = artistListQuerySchema.parse(req.query);
    return library.listLibraryArtists({ ...(q ? { q } : {}), limit, offset });
  });

  app.get('/api/library/artists/tracks', async (req) => {
    const { artist, limit } = artistTracksQuerySchema.parse(req.query);
    return { items: library.listLibraryTracksByArtist(artist, limit) };
  });

  app.get('/api/history', async (req) => {
    const { limit } = historyQuerySchema.parse(req.query);
    return { items: library.recentHistory(limit).map(historyItem) };
  });

  app.delete('/api/history', async () => {
    library.clearHistory();
    return { ok: true };
  });
}

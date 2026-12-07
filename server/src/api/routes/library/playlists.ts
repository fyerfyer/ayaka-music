import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { musicItemSchema } from '@ayaka-music-pipe/plugin-sdk';
import type { Library } from '../../../core/library/index.js';
import { statusError } from '../../../core/errors.js';

const createBodySchema = z.object({
  name: z.string().min(1),
});

const addItemsBodySchema = z.object({
  items: z.array(musicItemSchema).min(1),
});

const removeItemsBodySchema = z.object({
  items: z
    .array(z.object({ platform: z.string().min(1), id: z.string().min(1) }))
    .min(1)
    .max(2000),
});

const orderBodySchema = z.object({
  keys: z.array(z.string().min(1)).min(1), // ["platform:id", ...]
});

const idParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export function registerPlaylistRoutes(app: FastifyInstance, library: Library): void {
  app.get('/api/playlists', async () => ({ playlists: library.listPlaylists() }));

  app.post('/api/playlists', async (req) => {
    const { name } = createBodySchema.parse(req.body);
    return library.createPlaylist(name);
  });

  app.get('/api/playlists/:id', async (req) => {
    const { id } = idParamsSchema.parse(req.params);
    const playlist = library.getPlaylist(id);
    if (!playlist) throw statusError(404, `歌单不存在: ${id}`);
    return { ...playlist, tracks: library.getPlaylistItems(id) };
  });

  app.delete('/api/playlists/:id', async (req) => {
    const { id } = idParamsSchema.parse(req.params);
    library.deletePlaylist(id);
    return { ok: true };
  });

  app.post('/api/playlists/:id/items', async (req) => {
    const { id } = idParamsSchema.parse(req.params);
    if (!library.getPlaylist(id)) throw statusError(404, `歌单不存在: ${id}`);
    const { items } = addItemsBodySchema.parse(req.body);
    const inserted = library.addPlaylistItems(id, items);
    return { ok: true, inserted, tracks: library.getPlaylistItems(id) };
  });

  app.post('/api/playlists/:id/items/remove', async (req) => {
    const { id } = idParamsSchema.parse(req.params);
    if (!library.getPlaylist(id)) throw statusError(404, `歌单不存在: ${id}`);
    const { items } = removeItemsBodySchema.parse(req.body);
    const removed = library.removePlaylistItems(id, items);
    return { ok: true, removed };
  });

  app.delete('/api/playlists/:id/items/:platform/:trackId', async (req) => {
    const { id, platform, trackId } = req.params as { id: string; platform: string; trackId: string };
    library.removePlaylistItem(Number(id), platform, trackId);
    return { ok: true };
  });

  app.put('/api/playlists/:id/order', async (req) => {
    const { id } = idParamsSchema.parse(req.params);
    if (!library.getPlaylist(id)) throw statusError(404, `歌单不存在: ${id}`);
    const { keys } = orderBodySchema.parse(req.body);
    library.reorderPlaylist(id, keys);
    return { ok: true };
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PluginManager } from '../../../core/plugin-host/index.js';
import { artistItemSchema } from '@ayaka-music-pipe/plugin-sdk';

const bodySchema = z.object({
  artist: artistItemSchema,
  page: z.coerce.number().int().min(1).default(1),
});

const searchBodySchema = bodySchema.extend({
  q: z.string().trim().min(1),
});

export function registerArtistRoutes(app: FastifyInstance, manager: PluginManager): void {
  app.post('/api/artist-works', async (req) => {
    const body = bodySchema.parse(req.body);
    return manager.getArtistWorks(body.artist, body.page);
  });

  app.post('/api/artist-works/search', async (req) => {
    const body = searchBodySchema.parse(req.body);
    return manager.searchArtistWorks(body.artist, body.q, body.page);
  });
}

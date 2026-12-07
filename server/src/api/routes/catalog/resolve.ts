import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PluginManager } from '../../../core/plugin-host/index.js';
import { musicItemSchema, qualitySchema } from '@ayaka-music-pipe/plugin-sdk';

const bodySchema = z.object({
  item: musicItemSchema,
  quality: qualitySchema.optional(),
});

export function registerResolveRoutes(app: FastifyInstance, manager: PluginManager): void {
  app.post('/api/resolve', async (req) => {
    const body = bodySchema.parse(req.body);
    return manager.getMediaSource(body.item, body.quality);
  });
}

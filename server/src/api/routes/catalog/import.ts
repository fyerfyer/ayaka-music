import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PluginManager } from '../../../core/plugin-host/index.js';
import { statusError } from '../../../core/errors.js';

const bodySchema = z.object({
  url: z.string().min(1),
});

export function registerImportRoutes(app: FastifyInstance, manager: PluginManager): void {
  app.post('/api/import', async (req) => {
    const { url } = bodySchema.parse(req.body);
    const result = await manager.importFromUrl(url);
    if (!result) throw statusError(422, '没有插件能处理该链接');
    return result;
  });
}

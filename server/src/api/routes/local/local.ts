import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getConfig } from '../../../config/index.js';
import type { LocalLibraryService } from '../../../core/local/service.js';
import { isPathInside } from '../../../core/fs/paths.js';
import { statusError } from '../../../core/errors.js';

const listQuerySchema = z.object({
  q: z.string().optional(),
  artist: z.string().min(1).optional(),
  sort: z.enum(['recent', 'title', 'artist']).default('recent'),
  limit: z.coerce.number().int().min(1).max(5000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  includeMissing: z.enum(['true', 'false']).default('false'),
});

function assertPathAllowed(filePath: string): void {
  const roots = [...getConfig().local.dirs, getConfig().downloads.dir];
  if (!roots.some((root) => isPathInside(filePath, root))) {
    throw statusError(400, '文件不在已配置的本地目录内，拒绝操作');
  }
}

export function registerLocalRoutes(app: FastifyInstance, local: LocalLibraryService): void {
  app.get('/api/local/roots', async () => ({ roots: local.roots() }));

  app.get('/api/local/stats', async () => local.stats());

  app.get('/api/local/scan', async () => ({ scan: local.status() }));

  app.post('/api/local/scan', async () => local.scan());

  app.post('/api/local/scan/cancel', async () => ({ canceled: local.cancel() }));

  app.get('/api/local/tracks', async (req) => {
    const query = listQuerySchema.parse(req.query);
    return local.list({
      ...(query.q ? { q: query.q } : {}),
      ...(query.artist ? { artist: query.artist } : {}),
      sort: query.sort,
      limit: query.limit,
      offset: query.offset,
      includeMissing: query.includeMissing === 'true',
    });
  });

  app.get('/api/local/covers/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const target = local.coverPath(id);
    if (!target) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '封面不存在' } });
    const ext = path.extname(target).toLowerCase();
    const type =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
            ? 'image/gif'
            : 'image/jpeg';
    reply.header('content-type', type);
    reply.header('cache-control', 'public, max-age=86400');
    return reply.send(fs.createReadStream(target));
  });

  app.post('/api/local/tracks/:id/reveal', async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const file = local.getFile(id);
    if (!file || file.missing) throw statusError(404, '本地曲目不存在或文件缺失');
    assertPathAllowed(file.path);
    const child = spawn('xdg-open', [path.dirname(file.path)], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
    return { ok: true };
  });

  app.delete('/api/local/tracks/:id', async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const query = z.object({ deleteFile: z.enum(['true', 'false']).default('false') }).parse(req.query);
    return local.remove(id, { deleteFile: query.deleteFile === 'true' });
  });
}

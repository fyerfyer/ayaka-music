import type { FastifyInstance } from 'fastify';
import type { CacheMaintenanceService } from '../../../core/maintenance/index.js';

export function registerCacheRoutes(
  app: FastifyInstance,
  maintenance: Pick<CacheMaintenanceService, 'run' | 'snapshot'>,
): void {
  app.get('/api/system/cache', async () => maintenance.snapshot());
  app.post('/api/system/cache/prune', async () => ({
    ok: true,
    snapshot: { lastRunAt: new Date().toISOString(), result: await maintenance.run('manual') },
  }));
}

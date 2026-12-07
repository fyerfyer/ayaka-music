import type { FastifyInstance } from 'fastify';
import type { PluginManager } from '../../../core/plugin-host/index.js';
import type { MprisStatus } from '../../../core/mpris.js';
import type { TaskQueueMode } from '../../../core/tasks/index.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  manager: PluginManager,
  queueStatus: () => Promise<{ mode: TaskQueueMode; ready: boolean }> = async () => ({
    mode: 'inline',
    ready: false,
  }),
  mpris?: { status(): MprisStatus },
): void {
  app.get('/api/health', async () => {
    const searchQueue = await queueStatus();
    const memory = process.memoryUsage();
    return {
      ok: true,
      uptime: process.uptime(),
      memory: {
        rss: memory.rss,
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        external: memory.external,
        arrayBuffers: memory.arrayBuffers,
      },
      searchQueue,
      mpris: mpris?.status() ?? { enabled: false, busName: '', error: 'MPRIS 未初始化' },
      plugins: await manager.health(),
    };
  });
}

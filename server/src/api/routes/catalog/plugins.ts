import type { FastifyInstance } from 'fastify';
import type { PluginManager } from '../../../core/plugin-host/index.js';

export function registerPluginRoutes(app: FastifyInstance, manager: PluginManager): void {
  app.get('/api/plugins', async () => manager.list());
}

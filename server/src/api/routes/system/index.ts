import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerAudioRoutes } from './audio.js';
import { registerCacheRoutes } from './cache.js';
import { registerHealthRoutes } from './health.js';
import { registerSettingsRoutes } from './settings.js';

/** 系统域：健康、设置页 manifest/写回/连通性测试、本地音频画像。 */
export function registerSystemRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerHealthRoutes(app, deps.manager, deps.queueStatus, deps.mpris);
  registerSettingsRoutes(app, deps.configStore, deps.llm, deps.desktopLyrics);
  registerAudioRoutes(app, deps.audio);
  registerCacheRoutes(app, deps.maintenance);
}

import type { FastifyInstance } from 'fastify';
import { registerAgentDomainRoutes } from './agent/index.js';
import { registerCatalogRoutes } from './catalog/index.js';
import { registerDownloadsRoutes } from './downloads/index.js';
import { registerFeedbackRoutes } from './feedback/index.js';
import { registerLibraryDomainRoutes } from './library/index.js';
import { registerLocalDomainRoutes } from './local/index.js';
import { registerLyricsRoutes } from './lyrics/index.js';
import { registerPlaybackRoutes } from './playback/index.js';
import { registerSubscriptionsRoutes } from './subscriptions/index.js';
import { registerSystemRoutes } from './system/index.js';
import type { RouteDeps } from './types.js';

export type { RouteDeps };

/**
 * API 组合根：域内路由只拿自己需要的服务，入口只依赖这一份 deps。
 * 显式注册（不用 autoload），启动顺序与依赖一眼可见；路由 URL 保持不变。
 */
export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerCatalogRoutes(app, deps);
  registerPlaybackRoutes(app, deps);
  registerLibraryDomainRoutes(app, deps);
  registerLocalDomainRoutes(app, deps);
  registerDownloadsRoutes(app, deps);
  registerLyricsRoutes(app, deps);
  registerFeedbackRoutes(app, deps.library);
  registerSubscriptionsRoutes(
    app,
    deps.subscriptions.service,
    deps.subscriptions.discovery,
    deps.subscriptions.browse,
  );
  registerAgentDomainRoutes(app, deps);
  registerSystemRoutes(app, deps);
}

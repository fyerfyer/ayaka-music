import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerArtistRoutes } from './artist.js';
import { registerImportRoutes } from './import.js';
import { registerPluginRoutes } from './plugins.js';
import { registerResolveRoutes } from './resolve.js';
import { registerSearchRoutes, registerSearchStreamRoute } from './search.js';

/** 发现域：搜索、歌手/频道作品、链接导入、取流解析、插件列表。 */
export function registerCatalogRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerPluginRoutes(app, deps.manager);
  registerSearchRoutes(app, deps.search);
  registerSearchStreamRoute(app, deps.search);
  registerResolveRoutes(app, deps.manager);
  registerImportRoutes(app, deps.manager);
  registerArtistRoutes(app, deps.manager);
}

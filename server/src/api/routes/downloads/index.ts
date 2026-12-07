import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerDownloadRoutes } from './downloads.js';

/** 下载域：任务列表、重试、打开目录与取消。 */
export function registerDownloadsRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerDownloadRoutes(app, deps.downloader);
}

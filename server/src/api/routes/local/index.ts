import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerLocalRoutes } from './local.js';

/** 本地音乐库域：扫描、列表、封面、文件操作。 */
export function registerLocalDomainRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerLocalRoutes(app, deps.local);
}

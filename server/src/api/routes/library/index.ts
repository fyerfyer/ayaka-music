import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerLibraryRoutes } from './library.js';
import { registerPlaylistRoutes } from './playlists.js';

/** 媒体库域：歌单与曲目索引。 */
export function registerLibraryDomainRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerPlaylistRoutes(app, deps.library);
  registerLibraryRoutes(app, deps.library);
}

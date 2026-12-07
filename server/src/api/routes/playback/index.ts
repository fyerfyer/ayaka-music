import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerPlayerRoutes } from './player.js';
import { registerQueueRoutes } from './queue.js';

/** 播放域：mpv 播放状态机与播放队列。 */
export function registerPlaybackRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerPlayerRoutes(app, deps.playback, deps.manager, deps.library);
  registerQueueRoutes(app, deps.playback);
}

import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerDesktopLyricsRoutes } from './desktop-lyrics.js';
import { registerLyricRoutes } from './lyrics.js';

/** 歌词域：三轨歌词、AI 补翻、偏移、自动对齐与桌面歌词桥。 */
export function registerLyricsRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerLyricRoutes(app, deps.lyrics, deps.lyricsBatch);
  registerDesktopLyricsRoutes(app, deps.desktopLyrics);
}

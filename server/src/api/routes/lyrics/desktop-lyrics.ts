import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DesktopLyricsBridge } from '../../../core/desktop-lyrics/index.js';

const actionBodySchema = z.object({
  action: z.enum(['reload-theme', 'search-lyric', 'switch-passthrough', 'switch-decoration']),
});

export function registerDesktopLyricsRoutes(app: FastifyInstance, bridge: DesktopLyricsBridge): void {
  app.get('/api/desktop-lyrics/status', async () => bridge.status());

  app.post('/api/desktop-lyrics/sync', async () => {
    await bridge.syncNow();
    return { ok: true };
  });

  app.post('/api/desktop-lyrics/action', async (req) => {
    const { action } = actionBodySchema.parse(req.body ?? {});
    return { ok: await bridge.action(action) };
  });

  app.post('/api/desktop-lyrics/start', async () => bridge.startService());
  app.post('/api/desktop-lyrics/restart', async () => bridge.restartService());
  app.post('/api/desktop-lyrics/stop', async () => bridge.stopService());

  // 显式重新生成/应用字号覆盖（设置页按钮；保存设置时也会自动调用）
  app.post('/api/desktop-lyrics/theme', async () => bridge.applySettings(['desktop_lyrics.base_theme']));
}

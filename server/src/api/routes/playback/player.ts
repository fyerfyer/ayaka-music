import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { artistItemSchema, musicItemSchema } from '@ayaka-music-pipe/plugin-sdk';
import type { PlaybackService } from '../../../core/playback/index.js';
import type { PluginManager } from '../../../core/plugin-host/index.js';
import type { Library } from '../../../core/library/index.js';
import { statusError } from '../../../core/errors.js';

const playBodySchema = z
  .object({
    item: musicItemSchema.optional(),
    queueUid: z.string().optional(),
  })
  .refine((b) => b.item !== undefined || b.queueUid !== undefined, {
    message: '需提供 item 或 queueUid',
  });

const playCollectionBodySchema = z.object({
  items: z.array(musicItemSchema).min(1),
  startIndex: z.number().int().min(0).default(0),
});

const playChannelBodySchema = z.object({
  artist: artistItemSchema,
});

const playLibraryBodySchema = z.object({
  scope: z.enum(['local', 'downloads']),
});

const seekBodySchema = z.object({
  position: z.number().nonnegative(),
});

const volumeBodySchema = z.object({
  volume: z.number().min(0).max(150),
});

export function registerPlayerRoutes(
  app: FastifyInstance,
  playback: PlaybackService,
  manager: PluginManager,
  library: Library,
): void {
  app.get('/api/player', async () => playback.snapshot());

  app.post('/api/player/play', async (req) => {
    const body = playBodySchema.parse(req.body);
    if (body.item) await playback.playItem(body.item);
    else await playback.playQueueUid(body.queueUid!);
    return playback.snapshot();
  });

  app.post('/api/player/play-collection', async (req) => {
    const body = playCollectionBodySchema.parse(req.body);
    await playback.playCollection(body.items, body.startIndex);
    return playback.snapshot();
  });

  // 频道“播放全部”：全量条目在后端取，避免把几百条 MusicItem 经浏览器往返
  app.post('/api/player/play-channel', async (req) => {
    const { artist } = playChannelBodySchema.parse(req.body);
    const items = await manager.getAllWorks(artist);
    if (items.length === 0) throw statusError(400, '该频道没有可播放的内容');
    await playback.playCollection(items, 0);
    return playback.snapshot();
  });

  // 播放整个音乐库：本地/已下载条目由后端一次取全，替换当前队列
  app.post('/api/player/play-library', async (req) => {
    const { scope } = playLibraryBodySchema.parse(req.body);
    const items =
      scope === 'local' ? library.listAllLocalItems() : library.listAllDownloadedItems();
    if (items.length === 0) {
      throw statusError(400, scope === 'local' ? '本地音乐库为空' : '已下载列表为空');
    }
    await playback.playCollection(items, 0);
    return playback.snapshot();
  });

  app.post('/api/player/pause', async () => {
    await playback.pause();
    return playback.snapshot();
  });

  app.post('/api/player/resume', async () => {
    await playback.resume();
    return playback.snapshot();
  });

  app.post('/api/player/toggle', async () => {
    await playback.togglePause();
    return playback.snapshot();
  });

  app.post('/api/player/seek', async (req) => {
    const { position } = seekBodySchema.parse(req.body);
    await playback.seek(position);
    return playback.snapshot();
  });

  app.post('/api/player/volume', async (req) => {
    const { volume } = volumeBodySchema.parse(req.body);
    await playback.setVolume(volume);
    return playback.snapshot();
  });

  app.post('/api/player/next', async () => {
    await playback.next();
    return playback.snapshot();
  });

  app.post('/api/player/prev', async () => {
    await playback.prev();
    return playback.snapshot();
  });

  app.post('/api/player/stop', async () => {
    await playback.stop();
    return playback.snapshot();
  });
}

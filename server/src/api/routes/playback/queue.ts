import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { musicItemSchema } from '@ayaka-music-pipe/plugin-sdk';
import type { PlaybackService } from '../../../core/playback/index.js';
import { statusError } from '../../../core/errors.js';

const addBodySchema = z.object({
  items: z.array(musicItemSchema).min(1),
  playNext: z.boolean().default(false),
});

const moveBodySchema = z.object({
  from: z.number().int().min(0),
  to: z.number().int().min(0),
});

const modeBodySchema = z.object({
  mode: z.enum(['repeat-all', 'repeat-one', 'shuffle']),
});

export function registerQueueRoutes(app: FastifyInstance, playback: PlaybackService): void {
  app.get('/api/queue', async () => playback.queueSnapshot());

  app.post('/api/queue/items', async (req) => {
    const { items, playNext } = addBodySchema.parse(req.body);
    return { entries: playback.addToQueue(items, playNext) };
  });

  app.delete('/api/queue/items/:uid', async (req) => {
    const { uid } = req.params as { uid: string };
    if (!(await playback.removeFromQueue(uid))) {
      throw statusError(404, `队列中不存在该条目: ${uid}`);
    }
    return { ok: true };
  });

  app.post('/api/queue/move', async (req) => {
    const { from, to } = moveBodySchema.parse(req.body);
    if (!playback.moveInQueue(from, to)) throw statusError(400, '移动位置不合法');
    return playback.queueSnapshot();
  });

  app.post('/api/queue/mode', async (req) => {
    const { mode } = modeBodySchema.parse(req.body);
    playback.setMode(mode);
    return playback.queueSnapshot();
  });

  app.post('/api/queue/clear', async () => {
    await playback.clearQueue();
    return playback.queueSnapshot();
  });

  app.post('/api/queue/play/:uid', async (req) => {
    const { uid } = req.params as { uid: string };
    await playback.playQueueUid(uid);
    return playback.snapshot();
  });
}

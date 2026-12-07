import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AudioProfileRecord, AudioProfileService } from '../../../core/audio/index.js';
import { summarizeAudioProfile } from '../../../core/audio/index.js';

const bodySchema = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  force: z.boolean().optional(),
  clipSeconds: z.number().positive().max(600).optional(),
});

function clientRecord(record: AudioProfileRecord) {
  return {
    platform: record.platform,
    id: record.id,
    profile: summarizeAudioProfile(record.profile),
    modelVersion: record.modelVersion,
    clipSeconds: record.clipSeconds,
    analyzedAt: record.analyzedAt,
  };
}

export function registerAudioRoutes(app: FastifyInstance, audio: AudioProfileService): void {
  app.get('/api/audio/status', async () => audio.status());

  // 显式环境探测：绕过 5 分钟缓存重新 import essentia/onnxruntime
  app.post('/api/audio/probe', async () => audio.probeStatus());

  app.get('/api/audio-profile/:platform/:id', async (req, reply) => {
    const { platform, id } = req.params as { platform: string; id: string };
    const record = audio.get(platform, id);
    if (!record) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '尚无音频画像' } });
    return clientRecord(record);
  });

  // 同步分析（一首歌约 5–15s）；工具层直接调 service，不经过这个路由
  app.post('/api/audio-profile/analyze', async (req) => {
    const body = bodySchema.parse(req.body);
    const record = await audio.ensureByKey(body.platform, body.id, {
      force: body.force ?? false,
      ...(body.clipSeconds !== undefined ? { clipSeconds: body.clipSeconds } : {}),
    });
    return clientRecord(record);
  });

  app.delete('/api/audio-profile/:platform/:id', async (req) => {
    const { platform, id } = req.params as { platform: string; id: string };
    return { removed: audio.delete(platform, id) };
  });
}

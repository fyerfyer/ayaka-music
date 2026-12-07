import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getConfig } from '../../../config/index.js';
import { statusError } from '../../../core/errors.js';
import type { Library } from '../../../core/library/index.js';

const feedbackSchema = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  signal: z.enum(['like', 'dislike', 'clear']),
});

/** 显式点赞/踩；隐式 play/complete/skip 由 PlaybackService 记录。 */
export function registerFeedbackRoutes(app: FastifyInstance, library: Library): void {
  app.post('/api/feedback', async (req) => {
    if (!getConfig().agent.taste.feedbackEnabled) {
      throw statusError(409, '反馈采集已关闭（agent.taste.feedback_enabled=false）');
    }
    const body = feedbackSchema.parse(req.body);
    if (body.signal === 'clear') {
      library.deleteFeedback(body.platform, body.id);
      return { platform: body.platform, id: body.id, signal: 'clear' as const };
    }
    const sentiment = body.signal === 'like' ? 1 : -1;
    library.upsertFeedback(body.platform, body.id, sentiment);
    library.recordInteraction({
      platform: body.platform,
      trackId: body.id,
      event: body.signal,
    });
    return { platform: body.platform, id: body.id, signal: body.signal, sentiment };
  });

  app.get('/api/feedback', async (req) => {
    const query = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(100) })
      .parse(req.query);
    return { items: library.listFeedback(query.limit) };
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LyricsBatchService } from '../../../core/lyrics/batch.js';
import type { LyricService } from '../../../core/lyrics/service.js';

const translateBodySchema = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  force: z.boolean().optional(),
});

const offsetBodySchema = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  /** 毫秒，正值=歌词延后，负值=提前；钳到 ±600s 防误传 */
  offsetMs: z.number().int().min(-600_000).max(600_000),
});

const trackBodySchema = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
});

const selectBodySchema = trackBodySchema.extend({
  provider: z.string().min(1),
  providerId: z.string().min(1),
});

const manualSearchBodySchema = trackBodySchema.extend({
  title: z.string().min(1).max(200),
  artist: z.string().max(200).optional(),
});

const webSearchBodySchema = trackBodySchema.extend({
  query: z.string().trim().min(1).max(200).optional(),
});

const identityBodySchema = trackBodySchema.extend({
  titles: z.array(z.string().min(1)).min(1).max(8),
  artists: z.array(z.string().min(1)).max(8).default([]),
  coverArtist: z.string().max(200).optional(),
  isCover: z.boolean().optional(),
});

const feedbackBodySchema = trackBodySchema.extend({
  verdict: z.enum(['wrong', 'correct']),
  provider: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
});

const batchBodySchema = z.object({
  scope: z.enum(['local', 'downloads', 'all']).default('all'),
  ids: z.array(z.string().min(1)).max(500).optional(),
  onlyMissing: z.boolean().default(true),
  refresh: z.boolean().default(false),
  writeSidecar: z.boolean().default(true),
});

export function registerLyricRoutes(
  app: FastifyInstance,
  lyrics: LyricService,
  batch: LyricsBatchService,
): void {
  // 设置页/状态卡：歌词源启用与可达性（不返回密钥）
  app.get('/api/lyrics/sources', async () => ({ sources: await lyrics.sourceStatuses() }));

  // 批量匹配：异步 job（进程内），进度经 WS 'lyrics-batch' 回推
  app.post('/api/lyrics/batch', async (req) => batch.start(batchBodySchema.parse(req.body ?? {})));
  app.get('/api/lyrics/batch/latest', async () => ({ job: batch.latest() }));
  app.get('/api/lyrics/batch/:id', async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    return { job: batch.get(id) };
  });
  app.post('/api/lyrics/batch/:id/cancel', async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    return { canceled: batch.cancel(id) };
  });

  // 候选列表（歌词不对/手动选择）：只评分不落库；?refresh=1 重新 fan-out
  app.get('/api/lyrics/candidates/:platform/:id', async (req) => {
    const { platform, id } = req.params as { platform: string; id: string };
    const query = req.query as { refresh?: string };
    return lyrics.candidates(platform, id, query.refresh === '1');
  });

  // 强制重新匹配：清 plan + 候选缓存，后台走完整链路
  app.post('/api/lyrics/rematch', async (req) => {
    const { platform, id } = trackBodySchema.parse(req.body);
    return lyrics.rematch(platform, id);
  });

  // 手动搜索：用用户输入的原曲名/艺人直接收集候选（不跑 LLM planner，不落库）
  app.post('/api/lyrics/search', async (req) => {
    const { platform, id, title, artist } = manualSearchBodySchema.parse(req.body);
    return lyrics.searchManual(platform, id, title, artist);
  });

  // 手动网页搜索原曲：配置的 web_search provider 搜索 + LLM 提取候选（用户显式触发，不走自动链路）
  app.post('/api/lyrics/web-search', async (req) => {
    const { platform, id, query } = webSearchBodySchema.parse(req.body);
    return lyrics.searchWebOriginal(platform, id, query);
  });

  // 保存手动编辑的身份；旧歌词会被清掉，后台按新身份重取
  app.post('/api/lyrics/identity', async (req) => {
    const { platform, id, titles, artists, coverArtist, isCover } = identityBodySchema.parse(req.body);
    return lyrics.saveIdentity(platform, id, {
      titles,
      artists,
      ...(coverArtist ? { coverArtist } : {}),
      ...(isCover !== undefined ? { isCover } : {}),
      confidence: 'high',
    });
  });

  // 用户手动选择候选：加载该候选歌词并写缓存，source=manual
  app.post('/api/lyrics/select', async (req) => {
    const { platform, id, provider, providerId } = selectBodySchema.parse(req.body);
    return lyrics.selectCandidate(platform, id, provider, providerId);
  });

  // 歌词不对/正确反馈；wrong 会清 plan 缓存，下次重新匹配
  app.post('/api/lyrics/feedback', async (req) => {
    const { platform, id, verdict, provider, providerId } = feedbackBodySchema.parse(req.body);
    return lyrics.feedback(platform, id, verdict, provider, providerId);
  });

  // 有效三轨 + 服务端合并 lines + 对齐元信息；缓存未命中先返回 {loading:true}，
  // 后台完成经 WS 'lyrics' 事件回推；?refresh=1 绕过缓存重取（会清掉旧对齐产物）
  app.get('/api/lyrics/:platform/:id', async (req) => {
    const { platform, id } = req.params as { platform: string; id: string };
    const query = req.query as { refresh?: string };
    return lyrics.getLyricsByKeyAsync(platform, id, query.refresh === '1');
  });

  // AI 补翻：已有译文且未 force 时直接返回缓存；产物写库只翻一次
  app.post('/api/lyrics/translate', async (req) => {
    const { platform, id, force } = translateBodySchema.parse(req.body);
    return lyrics.translate(platform, id, force ?? false);
  });

  // 时间轴偏移微调：展示/点歌词跳转/桌面歌词/下载副产物统一应用（见 LyricService.setOffset）
  app.post('/api/lyrics/offset', async (req) => {
    const { platform, id, offsetMs } = offsetBodySchema.parse(req.body);
    return lyrics.setOffset(platform, id, offsetMs);
  });

  // 自动对齐：202 后台单飞跑常驻 Whisper worker（转写→逐行匹配→原始时间轴稳健映射），
  // 进度经 WS 'lyrics-align' 回推，完成/失败经 WS 'lyrics' 回推；未启用/缺歌词同步 4xx
  app.post('/api/lyrics/align', async (req, reply) => {
    const { platform, id } = offsetBodySchema.pick({ platform: true, id: true }).parse(req.body);
    const result = await lyrics.startAlign(platform, id);
    return reply.code(result.started ? 202 : 200).send(result);
  });

  // 还原原始三轨（删除当前对齐产物）
  app.delete('/api/lyrics/align', async (req) => {
    const { platform, id } = offsetBodySchema.pick({ platform: true, id: true }).parse(req.body);
    return lyrics.revertAlign(platform, id);
  });

  // 对齐状态：只读，不启动 worker（设置页/轮询安全）
  app.get('/api/lyrics/align/status', async () => lyrics.alignStatus());

  // 显式环境探测：只有用户点击「检测环境」时才会启动 Python worker
  app.post('/api/lyrics/align/probe', async () => lyrics.probeAlignStatus());
}

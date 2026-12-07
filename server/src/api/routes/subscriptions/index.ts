import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { statusError } from '../../../core/errors.js';
import type { SubscriptionBrowseService } from '../../../core/subscriptions/browse.js';
import type { SubscriptionDiscoveryService } from '../../../core/subscriptions/discovery/index.js';
import type { SubscriptionService } from '../../../core/subscriptions/service.js';

const kindSchema = z.enum(['podcast_channel', 'artist', 'up', 'rss']);

const addBodySchema = z.object({
  platform: z.string().min(1),
  targetId: z.string().min(1),
  kind: kindSchema.optional(),
  name: z.string().optional(),
  cover: z.string().optional(),
  author: z.string().optional(),
  description: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
  groupId: z.number().int().positive().optional(),
  groupName: z.string().optional(),
});

const updateBodySchema = z.object({
  name: z.string().optional(),
  cover: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  groupId: z.number().int().positive().nullable().optional(),
  groupName: z.string().nullable().optional(),
});

const groupBodySchema = z.object({
  name: z.string().min(1),
  cover: z.string().optional(),
  description: z.string().optional(),
});

const discoverBodySchema = z.object({
  query: z.string().min(1).optional(),
  queries: z.array(z.string().min(1)).max(16).default([]),
  mode: z.enum(['auto', 'name', 'category']).optional(),
  platforms: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(24).optional(),
  previewEpisodes: z.number().int().min(0).max(5).optional(),
  tags: z.array(z.string()).max(3).optional(),
  keywords: z.array(z.string().min(1)).max(8).optional(),
  includeTalk: z.boolean().optional(),
  vocal: z.enum(['female', 'male', 'any']).optional(),
});

const browseBodySchema = z.object({
  query: z.string().trim().min(1).max(200),
  page: z.number().int().min(1).max(100).optional(),
});

const readBodySchema = z.object({
  ids: z.array(z.number().int().positive()).optional(),
  all: z.boolean().optional(),
  groupId: z.number().int().positive().optional(),
  subscriptionId: z.number().int().positive().optional(),
});

const importableQuerySchema = z.object({
  platform: z.string().min(1),
});

const importTargetSchema = z.object({
  platform: z.string().min(1).optional(),
  kind: kindSchema,
  id: z.string().min(1),
  name: z.string().min(1),
  cover: z.string().optional(),
  description: z.string().optional(),
  author: z.string().optional(),
  fans: z.number().optional(),
  worksCount: z.number().optional(),
  categories: z.array(z.string()).optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

const importBodySchema = z.object({
  platform: z.string().min(1),
  targets: z.array(importTargetSchema).min(1).max(200),
});

const resolveBodySchema = z.object({
  platform: z.string().min(1),
  url: z.string().min(1),
});

export function registerSubscriptionsRoutes(
  app: FastifyInstance,
  subscriptions: SubscriptionService,
  discovery: SubscriptionDiscoveryService,
  browse: SubscriptionBrowseService,
): void {
  app.get('/api/subscriptions', async () => subscriptions.overview());

  app.get('/api/subscriptions/updates', async (req) => {
    const query = req.query as {
      unread?: string;
      groupId?: string;
      subscriptionId?: string;
      includeDuplicates?: string;
      limit?: string;
    };
    return {
      updates: subscriptions.updates({
        ...(query.groupId ? { groupId: Number(query.groupId) } : {}),
        ...(query.subscriptionId ? { subscriptionId: Number(query.subscriptionId) } : {}),
        ...(query.unread === '1' || query.unread === 'true' ? { unreadOnly: true } : {}),
        ...(query.includeDuplicates === '1' ? { includeDuplicates: true } : {}),
        ...(query.limit ? { limit: Math.min(500, Math.max(1, Number(query.limit))) } : {}),
      }),
    };
  });

  app.post('/api/subscriptions', async (req) => {
    const body = addBodySchema.parse(req.body);
    return subscriptions.add(body);
  });

  app.patch('/api/subscriptions/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = updateBodySchema.parse(req.body);
    return subscriptions.update(Number(id), body);
  });

  app.delete('/api/subscriptions/:id', async (req) => {
    const { id } = req.params as { id: string };
    return { ok: subscriptions.remove(Number(id)) };
  });

  app.post('/api/subscriptions/:id/check', async (req) => {
    const { id } = req.params as { id: string };
    return subscriptions.checkOne(Number(id));
  });

  app.post('/api/subscriptions/check', async () => subscriptions.checkAll());

  app.post('/api/subscriptions/discover', async (req) => {
    const body = discoverBodySchema.parse(req.body);
    return discovery.discover(body);
  });

  app.post('/api/subscriptions/browse', async (req) => {
    const body = browseBodySchema.parse(req.body);
    return browse.browse(body);
  });

  app.post('/api/subscriptions/discover/stream', async (req, reply) => {
    const body = discoverBodySchema.parse(req.body);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    const abort = new AbortController();
    const onClose = (): void => abort.abort(new Error('客户端已断开'));
    reply.raw.on('close', onClose);
    const write = (value: unknown): void => {
      if (!reply.raw.destroyed) reply.raw.write(`${JSON.stringify(value)}\n`);
    };
    try {
      // discovery 核心尚未声明 signal；这里按可选扩展传入，客户端断连后能中止上游 fan-out。
      const options = {
        onStage: (stage: string, data?: Record<string, unknown>) =>
          write({ type: 'stage', stage, ...(data ?? {}) }),
        signal: abort.signal,
      };
      const result = await discovery.discover(
        body,
        options as Parameters<typeof discovery.discover>[1],
      );
      write({ type: 'done', result });
    } catch (err) {
      write({ type: 'error', error: err instanceof Error ? err.message : String(err) });
    } finally {
      reply.raw.off('close', onClose);
      if (!reply.raw.destroyed) reply.raw.end();
    }
  });

  app.get('/api/subscriptions/importable', async (req) => {
    const query = importableQuerySchema.parse(req.query);
    return { targets: await subscriptions.importable(query.platform) };
  });

  app.post('/api/subscriptions/import', async (req) => {
    const body = importBodySchema.parse(req.body);
    return subscriptions.importTargets(
      body.platform,
      body.targets.map((target) => ({
        ...target,
        platform: target.platform ?? body.platform,
        kind: target.kind,
      })),
    );
  });

  app.post('/api/subscriptions/resolve', async (req) => {
    const body = resolveBodySchema.parse(req.body);
    const target = await subscriptions.resolveTarget(body.platform, body.url);
    if (!target) throw statusError(404, '无法识别该频道链接或 ID');
    return target;
  });

  app.post('/api/subscriptions/updates/read', async (req) => {
    const body = readBodySchema.parse(req.body);
    return { updated: subscriptions.markRead(body) };
  });

  // ---- groups ----

  app.get('/api/subscription-groups', async () => ({ groups: subscriptions.listGroups() }));

  app.post('/api/subscription-groups', async (req) => {
    const body = groupBodySchema.parse(req.body);
    return subscriptions.createGroup(body);
  });

  app.patch('/api/subscription-groups/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = groupBodySchema.partial().parse(req.body);
    return subscriptions.updateGroup(Number(id), body);
  });

  app.delete('/api/subscription-groups/:id', async (req) => {
    const { id } = req.params as { id: string };
    return { ok: subscriptions.deleteGroup(Number(id)) };
  });

  app.post('/api/subscription-groups/:id/items', async (req) => {
    const { id } = req.params as { id: string };
    const body = z.object({ subscriptionId: z.number().int().positive() }).parse(req.body);
    return subscriptions.moveToGroup(body.subscriptionId, Number(id));
  });

  app.delete('/api/subscription-groups/:id/items/:subscriptionId', async (req) => {
    const { subscriptionId } = req.params as { id: string; subscriptionId: string };
    return subscriptions.moveToGroup(Number(subscriptionId), null);
  });
}

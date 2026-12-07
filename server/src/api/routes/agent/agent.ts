import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { UIMessage } from 'ai';
import type { AgentService } from '../../../core/agent/service.js';
import type { ThreadStore } from '../../../core/agent/threads.js';
import type { RunStore } from '../../../core/agent/run/store.js';
import { generateThreadTitle } from '../../../core/agent/threads.js';
import type { LlmChat } from '../../../core/llm/gateway.js';

const messageSchema = z.looseObject({
  id: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  parts: z.array(z.unknown()),
});

const chatBodySchema = z.looseObject({
  /** assistant-ui AssistantChatTransport 默认把线程 id 放在 id；兼容旧客户端 threadId。 */
  id: z.string().nullish(),
  threadId: z.string().nullish(),
  messages: z.array(messageSchema).min(1),
});

const createThreadSchema = z.object({
  title: z.string().max(120).optional(),
  /** 复用已存在的空草稿会话（新会话按钮幂等：最多一个草稿） */
  reuseEmpty: z.boolean().optional(),
});

const messageRowSchema = z.object({
  id: z.string().min(1),
  parent_id: z.string().nullable().optional(),
  format: z.string().min(1).max(50),
  content: z.unknown(),
});

/** 图片 data URL 会随 chat 与历史消息落库请求一起上传；Fastify 默认 1MB 会直接 413。 */
const AGENT_BODY_LIMIT = 32 * 1024 * 1024;

const deleteMessagesSchema = z.object({ ids: z.array(z.string().min(1)).min(1) });

const titleBodySchema = z.object({
  text: z.string().max(2000).optional(),
});

const patchThreadSchema = z
  .object({ title: z.string().max(120).optional(), archived: z.boolean().optional() })
  .refine((v) => v.title !== undefined || v.archived !== undefined, { message: '至少提供一个字段' });

function firstUserText(threads: ThreadStore, threadId: string): string {
  for (const row of threads.listMessages(threadId)) {
    try {
      const parsed = JSON.parse(row.content) as { role?: string; parts?: Array<{ type?: string; text?: string }> };
      if (parsed.role !== 'user') continue;
      for (const part of parsed.parts ?? []) {
        if (part.type === 'text' && part.text?.trim()) return part.text.trim();
      }
    } catch {
      // 损坏行跳过，标题回退为空
    }
  }
  return '';
}

/**
 * Agent 路由：chat 为 UIMessage 流式（assistant-ui 原生消费）；
 * 线程 CRUD + 消息行 CRUD 供 ThreadHistoryAdapter / RemoteThreadListAdapter；
 * 审批不再有 /approve——原生 tool-approval-response 走下一次 chat 请求。
 */
export function registerAgentRoutes(
  app: FastifyInstance,
  deps: { service: AgentService; threads: ThreadStore; runStore: RunStore; llm: LlmChat },
): void {
  app.post('/api/agent/chat', { bodyLimit: AGENT_BODY_LIMIT }, async (req, reply) => {
    const body = chatBodySchema.parse(req.body);
    const response = await deps.service.chat({
      threadId: body.id ?? body.threadId ?? null,
      messages: body.messages as UIMessage[],
    });
    for (const [key, value] of response.headers.entries()) reply.header(key, value);
    return reply.send(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]));
  });

  app.get('/api/agent/chat/resume/:streamId', async (req, reply) => {
    const { streamId } = z.object({ streamId: z.string().min(1) }).parse(req.params);
    const status = await deps.service.resumeStatus(streamId);
    // 完成/失败/不存在的流不再重放：最终回答已经在 agent_messages 里，
    // 重放数 MB 字节流只会和 DB 历史重复。204 会让客户端清掉缓存的 stream id。
    if (status !== 'streaming') return reply.code(204).send();
    const stream = await deps.service.resumeStream(streamId);
    if (!stream) return reply.code(204).send();
    reply.header('content-type', 'text/event-stream');
    reply.header('x-vercel-ai-ui-message-stream', 'v1');
    reply.header('cache-control', 'no-cache');
    return reply.send(Readable.fromWeb(stream as Parameters<typeof Readable.fromWeb>[0]));
  });

  app.post('/api/agent/chat/abort', async (req) => {
    const { threadId, runId } = z
      .object({ threadId: z.string().min(1), runId: z.string().min(1).optional() })
      .parse(req.body);
    return { aborted: deps.service.abort(threadId, runId) };
  });

  app.get('/api/agent/runs/:runId/trace', async (req, reply) => {
    const { runId } = z.object({ runId: z.string().min(1) }).parse(req.params);
    const trace = deps.runStore.getTrace(runId);
    if (!trace) {
      return reply.code(404).send({ error: { code: 'RUN_NOT_FOUND', message: 'run 不存在' } });
    }
    return trace;
  });

  app.get('/api/agent/threads/:id/runs', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    deps.threads.getThread(id);
    return { runs: deps.runStore.listRuns(id) };
  });

  app.get('/api/agent/threads/:id/trace', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const query = z
      .object({ limit: z.coerce.number().int().min(1).max(100).default(50) })
      .parse(req.query);
    deps.threads.getThread(id);
    return { runs: deps.runStore.listThreadTrace(id, query.limit) };
  });

  app.get('/api/agent/threads', async (req) => {
    const query = z
      .object({ includeArchived: z.enum(['true', 'false']).default('true') })
      .parse(req.query);
    const threads = deps.threads
      .listThreads(query.includeArchived === 'true')
      .map((t) => ({ ...t, running: deps.service.isRunning(t.id) }));
    return { threads };
  });

  app.post('/api/agent/threads', async (req) => {
    const body = createThreadSchema.parse(req.body ?? {});
    return deps.threads.createThread(body.title ?? '', body.reuseEmpty ?? false);
  });

  app.get('/api/agent/threads/:id', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    return { thread: deps.threads.getThread(id) };
  });

  app.get('/api/agent/threads/:id/messages', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    return {
      messages: deps.threads.listMessages(id).map((row) => ({
        id: row.id,
        parent_id: row.parent_id,
        format: row.format,
        content: JSON.parse(row.content) as unknown,
        created_at: row.created_at,
      })),
      // 新 tab / 刷新后前端据此把 pending stream id 注入 storage，恢复正在生成的回答。
      activeRun: deps.service.activeRun(id),
    };
  });

  app.post('/api/agent/threads/:id/messages', { bodyLimit: AGENT_BODY_LIMIT }, async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const body = messageRowSchema.parse(req.body);
    deps.threads.upsertMessage(id, {
      id: body.id,
      parentId: body.parent_id ?? null,
      format: body.format,
      content: body.content,
    });
    return { ok: true };
  });

  app.delete('/api/agent/threads/:id/messages', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const body = deleteMessagesSchema.parse(req.body);
    deps.threads.deleteMessages(id, body.ids);
    return { ok: true };
  });

  app.post('/api/agent/threads/:id/title', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const body = titleBodySchema.parse(req.body ?? {});
    const thread = deps.threads.getThread(id);
    if (thread.title) return { title: thread.title };
    const raw = body.text?.trim() || firstUserText(deps.threads, id);
    if (!raw) return { title: '' };
    const title = (await generateThreadTitle(deps.llm, raw)) ?? raw.slice(0, 30);
    deps.threads.renameThread(id, title);
    return { title };
  });

  app.patch('/api/agent/threads/:id', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const body = patchThreadSchema.parse(req.body);
    // 归档会隐藏线程；先中止并等 onEnd 收尾，避免归档后后台 run 又写消息/标题。
    if (body.archived === true) await deps.service.abortAndWait(id);
    if (body.title !== undefined) deps.threads.renameThread(id, body.title);
    if (body.archived !== undefined) deps.threads.setArchived(id, body.archived);
    return { ok: true };
  });

  app.delete('/api/agent/threads/:id', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    // 删除前必须中止活跃 run，否则 onEnd 会尝试向已删除线程落库（并刷 warning）。
    await deps.service.abortAndWait(id);
    deps.threads.deleteThread(id);
    return { ok: true };
  });
}

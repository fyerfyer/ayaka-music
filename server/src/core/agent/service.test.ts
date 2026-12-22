import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertArrayToReadableStream } from 'ai/test';
import type { UIMessage } from 'ai';
import { z } from 'zod';
import { openStore } from '../store.js';
import { AgentService } from './service.js';
import { ThreadStore } from './threads.js';
import { RunStore } from './run/store.js';
import { loadSkills } from './skills.js';
import { TasteService } from './taste/index.js';
import { createMemoryResumableStreams } from './streaming.js';
import { createTool } from './tools/spec.js';
import { clearRecentItems, rememberItems } from './tools/recent-results.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');

function usage(
  input = 100,
  output = 10,
  details: { cacheRead?: number; reasoning?: number } = {},
) {
  const cacheRead = details.cacheRead ?? 0;
  const reasoning = details.reasoning ?? 0;
  return {
    inputTokens: { total: input, noCache: input - cacheRead, cacheRead, cacheWrite: 0 },
    outputTokens: { total: output, text: output - reasoning, reasoning },
  };
}

function textParts(text: string, usageValue = usage()) {
  return [
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: text },
    { type: 'text-end', id: 't1' },
    { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: usageValue },
  ];
}

function toolCallParts(
  toolName: string,
  input: unknown,
  toolCallId = 'c1',
  usageValue = usage(),
) {
  return [
    { type: 'tool-input-start', id: toolCallId, toolName },
    { type: 'tool-input-end', id: toolCallId },
    {
      type: 'tool-call',
      toolCallId,
      toolName,
      input: JSON.stringify(input),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: usageValue },
  ];
}

function textAndToolCallParts(
  text: string,
  toolName: string,
  input: unknown,
  toolCallId = 'c1',
) {
  return [
    { type: 'text-start', id: `t-${toolCallId}` },
    { type: 'text-delta', id: `t-${toolCallId}`, delta: text },
    { type: 'text-end', id: `t-${toolCallId}` },
    { type: 'tool-input-start', id: toolCallId, toolName },
    { type: 'tool-input-end', id: toolCallId },
    {
      type: 'tool-call',
      toolCallId,
      toolName,
      input: JSON.stringify(input),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: usage() },
  ];
}

/** 极简 LanguageModel 替身：按调用顺序返回预先准备的流；Error 项模拟模型调用失败。 */
function scriptedModel(scripts: Array<unknown[] | Error>) {
  let calls = 0;
  const recorded: unknown[] = [];
  return {
    specificationVersion: 'v3' as const,
    provider: 'mock',
    modelId: 'mock',
    supportedUrls: {},
    recorded,
    doGenerate: async () => {
      throw new Error('doGenerate not used');
    },
    doStream: async (options: unknown) => {
      recorded.push(options);
      const script = scripts[calls] ?? textParts('完成');
      calls += 1;
      if (script instanceof Error) throw script;
      return {
        stream: convertArrayToReadableStream(script as never),
      };
    },
  };
}

const userMessage = (id: string, text: string) => ({
  id,
  role: 'user' as const,
  parts: [{ type: 'text' as const, text }],
});

function makeService(options: {
  scripts: Array<unknown[] | Error>;
  tools?: ReturnType<typeof createTool>[];
  maxSteps?: number;
  budgetTokens?: number;
}) {
  const db = openStore(':memory:', MIGRATIONS_DIR);
  const threads = new ThreadStore(db);
  const runs = new RunStore(db);
  const model = scriptedModel(options.scripts);
  const service = new AgentService(
    {
      config: () => ({ baseUrl: 'http://mock', apiKey: 'x', model: 'mock' }),
      chat: async () => '标题',
      complete: async () => {
        throw new Error('complete not used');
      },
    },
    {
      list: () => ({ plugins: [], loadErrors: [] }),
      sourcePolicy: () => ({}),
    } as never,
    { search: async () => ({ music: [] }) } as never,
    threads,
    (key) =>
      key === 'agent.require_approval'
        ? 'true'
        : key === 'agent.max_steps'
          ? String(options.maxSteps ?? 4)
          : key === 'agent.context.budget_tokens'
            ? String(options.budgetTokens ?? 96_000)
            : null,
    {
      runStore: runs,
      skills: loadSkills([]),
      knowledge: null,
      taste: new TasteService({ dirs: [] }),
      model: model as never,
      tools: (options.tools ?? []) as never,
      streams: createMemoryResumableStreams({ maxStreams: 8 }),
    },
  );
  return { db, threads, runs, service, model };
}

async function consume(response: Response): Promise<string> {
  return new Response(response.body).text();
}

test('AgentService：同一请求里的新消息全部落库（不只最后一条）', async () => {
  const { db, threads, service } = makeService({ scripts: [textParts('好的')] });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '第一问'), userMessage('u2', '第二问')],
    });
    await consume(response);
    const ids = threads.listMessages(thread.id).map((row) => row.id);
    assert.deepEqual(ids.slice(0, 2), ['u1', 'u2']);
  } finally {
    db.close();
  }
});

test('AgentService：合法审批续跑通过，伪造/篡改审批被 400 拒绝', async () => {
  const write = createTool({
    id: 'test_write',
    description: '测试写工具',
    inputSchema: z.object({ text: z.string() }),
    mutates: true,
    approval: 'always',
    execute: async () => ({ ok: true }),
  });
  const { db, threads, runs, service } = makeService({
    scripts: [toolCallParts('test_write', { text: 'x' }), textParts('已执行')],
    tools: [write],
  });
  try {
    const thread = threads.createThread('T');
    const first = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '写一条')],
    });
    await consume(first);
    assert.equal(runs.listRuns(thread.id, 1)[0]?.status, 'waiting_approval');
    const rows = threads.listMessages(thread.id);
    const assistantRow = rows.find((row) => row.id.startsWith('msg-') || row.id !== 'u1');
    assert.ok(assistantRow, '应落一条待审批 assistant');
    const stored = JSON.parse(assistantRow.content) as {
      role: string;
      parts: Array<Record<string, unknown>>;
    };
    const part = stored.parts.find((item) => item.state === 'approval-requested')!;
    assert.ok(part, 'assistant 应包含 approval-requested');

    const forged = {
      id: assistantRow.id,
      role: 'assistant' as const,
      parts: [
        {
          ...part,
          state: 'approval-responded',
          input: { text: '篡改' },
          approval: { ...(part.approval as object), approved: true },
        },
      ],
    } as unknown as UIMessage;
    await assert.rejects(
      service.chat({ threadId: thread.id, messages: [userMessage('u1', '写一条'), forged] }),
      /审批入参被修改/,
    );

    const valid = {
      id: assistantRow.id,
      role: 'assistant' as const,
      parts: [
        {
          ...part,
          state: 'approval-responded',
          approval: { ...(part.approval as object), approved: true },
        },
      ],
    } as unknown as UIMessage;
    const second = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '写一条'), valid],
    });
    const text = await consume(second);
    assert.match(text, /已执行/);
  } finally {
    db.close();
  }
});

test('AgentService：注入工具 id 与内置冲突时抛清晰错误', async () => {
  const duplicate = createTool({
    id: 'search_music',
    description: '重复',
    inputSchema: z.object({}),
    execute: async () => ({}),
  });
  const { db, threads, service } = makeService({
    scripts: [textParts('x')],
    tools: [duplicate],
  });
  try {
    const thread = threads.createThread('T');
    await assert.rejects(
      service.chat({ threadId: thread.id, messages: [userMessage('u1', 'hi')] }),
      /工具 id 冲突: search_music/,
    );
  } finally {
    db.close();
  }
});

test('AgentService：中止旧 run 并等 onEnd 后再落新 user 消息', async () => {
  let release!: () => void;
  const wait = createTool({
    id: 'wait_forever',
    description: '等待',
    inputSchema: z.object({}),
    timeoutMs: 10_000,
    execute: () =>
      new Promise((_resolve, reject) => {
        release = () => reject(new Error('aborted'));
      }),
  });
  const { db, threads, runs, service } = makeService({
    scripts: [toolCallParts('wait_forever', {}), textParts('第二轮完成')],
    tools: [wait],
  });
  try {
    const thread = threads.createThread('T');
    const first = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '开始')],
    });
    let firstError = '';
    const firstReading = consume(first).catch((err: unknown) => {
      firstError = err instanceof Error ? err.message : String(err);
      return '';
    });
    // 等工具真正开始执行，确保第一轮停在工具中。
    for (let i = 0; i < 200 && !release; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(release, `第一轮应执行到工具（${firstError}）`);
    const second = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '开始'), userMessage('u2', '换一个')],
    });
    const text = await consume(second);
    await firstReading;
    assert.match(text, /第二轮完成/);
    const statuses = runs.listRuns(thread.id, 10).map((run) => run.status);
    assert.ok(statuses.includes('aborted'), `旧 run 应标记 aborted：${statuses.join(',')}`);
    const rows = threads.listMessages(thread.id);
    const u2Index = rows.findIndex((row) => row.id === 'u2');
    assert.ok(u2Index >= 0, '新 user 消息应落库');
    const oldAssistant = rows.find((row) => {
      if (row.parent_id !== 'u1') return false;
      try {
        return (JSON.parse(row.content) as { role?: string }).role === 'assistant';
      } catch {
        return false;
      }
    });
    if (oldAssistant) {
      assert.ok(
        rows.indexOf(oldAssistant) < u2Index,
        '旧 run 的 partial assistant 不能排在新 user 消息之后',
      );
    }
  } finally {
    db.close();
  }
});

test('AgentService：审批拒绝进入 trace（status=error，不是 ok）', async () => {
  const write = createTool({
    id: 'test_write',
    description: '测试写工具',
    inputSchema: z.object({ text: z.string() }),
    mutates: true,
    approval: 'always',
    execute: async () => ({ ok: true }),
  });
  const { db, threads, runs, service } = makeService({
    scripts: [toolCallParts('test_write', { text: 'x' }), textParts('已取消')],
    tools: [write],
  });
  try {
    const thread = threads.createThread('T');
    const first = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '写一条')],
    });
    await consume(first);
    const assistantRow = threads
      .listMessages(thread.id)
      .find((row) => row.id !== 'u1')!;
    const stored = JSON.parse(assistantRow.content) as {
      parts: Array<Record<string, unknown>>;
    };
    const part = stored.parts.find((item) => item.state === 'approval-requested')!;
    const denied = {
      id: assistantRow.id,
      role: 'assistant' as const,
      parts: [
        {
          ...part,
          state: 'approval-responded',
          approval: {
            ...(part.approval as object),
            approved: false,
            reason: '用户拒绝',
          },
        },
      ],
    } as unknown as UIMessage;
    const second = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '写一条'), denied],
    });
    await consume(second);
    const lastRun = runs.listRuns(thread.id, 1)[0]!;
    const trace = runs.getTrace(lastRun.id)!;
    const deniedStep = trace.steps.find((step) => step.type === 'tool');
    assert.ok(deniedStep, '拒绝也要有 tool step');
    assert.equal(deniedStep.status, 'error');
    assert.match(deniedStep.error ?? '', /审批被拒绝|用户拒绝/);
  } finally {
    db.close();
  }
});

test('AgentService：审批卡输入用服务端索引补全展示元数据', async () => {
  rememberItems([
    {
      platform: 'bilibili',
      id: 'BV1',
      title: '服务端标题',
      artist: '服务端艺人',
      cover: 'cover.jpg',
    },
  ]);
  const write = createTool({
    id: 'test_playlist',
    description: '测试写歌单',
    inputSchema: z.object({
      items: z.array(
        z.object({
          platform: z.string(),
          id: z.string(),
          title: z.string(),
          artist: z.string(),
          cover: z.string().optional(),
        }),
      ),
    }),
    mutates: true,
    approval: 'always',
    execute: async () => ({ ok: true }),
  });
  const { db, threads, service } = makeService({
    scripts: [
      toolCallParts('test_playlist', {
        items: [{ platform: 'bilibili', id: 'BV1', title: '模型标题', artist: '模型艺人' }],
      }),
    ],
    tools: [write],
  });
  try {
    const thread = threads.createThread('T');
    const first = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '存歌单')],
    });
    await consume(first);
    const assistantRow = threads.listMessages(thread.id).find((row) => row.id !== 'u1')!;
    const stored = JSON.parse(assistantRow.content) as {
      parts: Array<{ state?: string; input?: { items?: Array<Record<string, unknown>> } }>;
    };
    const part = stored.parts.find((item) => item.state === 'approval-requested')!;
    assert.equal(part.input?.items?.[0]?.title, '服务端标题');
    assert.equal(part.input?.items?.[0]?.artist, '服务端艺人');
    assert.equal(part.input?.items?.[0]?.cover, 'cover.jpg');
  } finally {
    clearRecentItems();
    db.close();
  }
});

test('AgentService：max_steps 用尽且有过程文本仍强制总结并 completed', async () => {
  const echo = createTool({
    id: 'test_echo',
    description: '测试工具',
    inputSchema: z.object({ step: z.number() }),
    execute: async (input) => ({ ok: true, step: input.step }),
  });
  const { db, threads, runs, service, model } = makeService({
    scripts: [
      textAndToolCallParts('我先查一下', 'test_echo', { step: 1 }, 'c1'),
      textAndToolCallParts('再查一下', 'test_echo', { step: 2 }, 'c2'),
      textParts('总结：已查完'),
    ],
    tools: [echo],
    maxSteps: 2,
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '帮我查全')],
    });
    const streamText = await consume(response);
    assert.match(streamText, /总结：已查完/);
    assert.equal(model.recorded.length, 3, 'maxSteps 用尽后应追加一次收尾总结调用');
    const summaryCall = JSON.stringify(model.recorded[2]);
    assert.match(summaryCall, /本轮收尾/);
    assert.match(summaryCall, /"type":"none"|"toolChoice":"none"/);
    const run = runs.listRuns(thread.id, 1)[0]!;
    assert.equal(run.status, 'completed');
    assert.equal(run.error, null);
    const assistant = [...threads.listMessages(thread.id)].reverse().find((row) => row.id !== 'u1')!;
    const content = JSON.parse(assistant.content) as {
      parts: Array<{ type: string; text?: string }>;
    };
    const assistantText = content.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n');
    assert.match(assistantText, /总结：已查完/);
  } finally {
    db.close();
  }
});

test('AgentService：新一轮 chat 按上一轮 last_input_tokens 做运行前压缩', async () => {
  const echo = createTool({
    id: 'test_echo',
    description: '测试工具',
    inputSchema: z.object({ step: z.number() }),
    execute: async (input) => ({ ok: true, step: input.step, payload: 'z'.repeat(2000) }),
    summarize: (output) => `echo 摘要 step=${(output as { step: number }).step}`,
  });
  const low = usage(10_000, 100);
  const { db, threads, runs, service, model } = makeService({
    scripts: [
      toolCallParts('test_echo', { step: 1 }, 'c1', low),
      toolCallParts('test_echo', { step: 2 }, 'c2', low),
      toolCallParts('test_echo', { step: 3 }, 'c3', low),
      textParts('第一轮完成', usage(97_000, 100)),
      textParts('第二轮完成'),
    ],
    tools: [echo],
    maxSteps: 4,
  });
  try {
    const thread = threads.createThread('T');
    await consume(
      await service.chat({ threadId: thread.id, messages: [userMessage('u1', '先查三首')] }),
    );
    const firstRun = runs.listRuns(thread.id, 1)[0]!;
    assert.equal(firstRun.last_input_tokens, 97_000);
    const history = threads.listMessages(thread.id).map((row) => ({
      id: row.id,
      ...(JSON.parse(row.content) as { role: string; parts: unknown[] }),
    }));
    await consume(
      await service.chat({
        threadId: thread.id,
        messages: [...history, userMessage('u2', '按刚才的继续')] as never,
      }),
    );
    const secondCall = JSON.stringify(model.recorded[4]);
    assert.match(secondCall, /【较早对话摘要】/);
    assert.match(secondCall, /按刚才的继续/);
    const latest = runs.listThreadTrace(thread.id)[0]!;
    assert.ok(
      latest.steps.some(
        (step) =>
          step.type === 'compaction' && (step.detail ?? '').includes('"trigger":"pre-turn"'),
      ),
    );
  } finally {
    db.close();
  }
});

test('AgentService：步数用尽强制总结前同样压缩旧工具结果', async () => {
  const echo = createTool({
    id: 'test_echo',
    description: '测试工具',
    inputSchema: z.object({ step: z.number() }),
    execute: async (input) => ({ ok: true, step: input.step, payload: 'y'.repeat(2000) }),
    summarize: (output) => `echo 摘要 step=${(output as { step: number }).step}`,
  });
  const high = usage(73_000, 100);
  const { db, threads, runs, service, model } = makeService({
    scripts: [
      toolCallParts('test_echo', { step: 1 }, 'c1', high),
      toolCallParts('test_echo', { step: 2 }, 'c2', high),
      toolCallParts('test_echo', { step: 3 }, 'c3', high),
      textParts('总结：已查完'),
    ],
    tools: [echo],
    maxSteps: 3,
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '帮我查三首')],
    });
    await consume(response);
    assert.equal(model.recorded.length, 4);
    const summaryCall = JSON.stringify(model.recorded[3]);
    assert.match(summaryCall, /【较早工具结果已压缩】/);
    assert.equal((summaryCall.match(/y{2000}/g) ?? []).length, 2);
    const trace = runs.listThreadTrace(thread.id)[0]!;
    assert.ok(
      trace.steps.some(
        (step) =>
          step.type === 'compaction' && (step.detail ?? '').includes('"trigger":"summary"'),
      ),
    );
  } finally {
    db.close();
  }
});

test('AgentService：循环内按真实 usage 压缩旧工具结果并记录 cache/compaction trace', async () => {
  const echo = createTool({
    id: 'test_echo',
    description: '测试工具',
    inputSchema: z.object({ step: z.number() }),
    execute: async (input) => ({ ok: true, step: input.step, payload: 'x'.repeat(2000) }),
    summarize: (output) => `echo 摘要 step=${(output as { step: number }).step} [p/id-${(output as { step: number }).step}]`,
  });
  const high = usage(73_000, 100, { cacheRead: 5_000, reasoning: 20 });
  const { db, threads, runs, service, model } = makeService({
    scripts: [
      toolCallParts('test_echo', { step: 1 }, 'c1', high),
      toolCallParts('test_echo', { step: 2 }, 'c2', high),
      toolCallParts('test_echo', { step: 3 }, 'c3', high),
      textParts('完成', usage(12_000, 50, { cacheRead: 1_000, reasoning: 10 })),
    ],
    tools: [echo],
    maxSteps: 4,
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '帮我查三首')],
    });
    await consume(response);
    assert.equal(model.recorded.length, 4);
    const fourthCall = JSON.stringify(model.recorded[3]);
    assert.match(fourthCall, /【较早工具结果已压缩】/);
    assert.match(fourthCall, /echo 摘要 step=1 \[p\/id-1\]/);
    assert.equal(
      (fourthCall.match(/x{2000}/g) ?? []).length,
      2,
      '最早工具的 500 字大字段应被摘要替换，只保留最近两个工具交换原文',
    );

    const trace = runs.listThreadTrace(thread.id);
    const run = trace[0]!.run;
    assert.equal(run.status, 'completed');
    assert.equal(run.context_budget_tokens, 96_000);
    assert.equal(run.context_budget_source, 'setting-budget');
    assert.equal(run.cache_read_tokens, 16_000, '4 次调用的 cacheRead 累计');
    assert.equal(run.reasoning_tokens, 70);
    assert.equal(run.model_calls, 4);
    assert.equal(run.tool_calls, 3);
    assert.ok((run.compaction_count ?? 0) >= 1);
    const compaction = trace[0]!.steps.find((step) => step.type === 'compaction')!;
    assert.equal(compaction.status, 'ok');
    assert.equal(compaction.name, 'trim-tools');
    assert.match(compaction.detail ?? '', /"trigger":"step"/);
    const modelSteps = trace[0]!.steps.filter((step) => step.type === 'model');
    assert.equal(modelSteps[0]!.cache_read_tokens, 5_000);
    assert.equal(modelSteps[0]!.reasoning_tokens, 20);
  } finally {
    db.close();
  }
});

test('AgentService：max_steps 用尽且总结为空 -> incomplete max_steps_exhausted', async () => {
  const echo = createTool({
    id: 'test_echo',
    description: '测试工具',
    inputSchema: z.object({ step: z.number() }),
    execute: async (input) => ({ ok: true, step: input.step }),
  });
  const { db, threads, runs, service, model } = makeService({
    scripts: [
      toolCallParts('test_echo', { step: 1 }, 'c1'),
      toolCallParts('test_echo', { step: 2 }, 'c2'),
      textParts(''),
    ],
    tools: [echo],
    maxSteps: 2,
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '帮我查全')],
    });
    await consume(response);
    assert.equal(model.recorded.length, 3, '仍应尝试一次收尾总结');
    const run = runs.listRuns(thread.id, 1)[0]!;
    assert.equal(run.status, 'incomplete');
    assert.equal(run.error, 'max_steps_exhausted');
  } finally {
    db.close();
  }
});

test('AgentService：收尾总结调用失败 -> incomplete max_steps_summary_failed', async () => {
  const echo = createTool({
    id: 'test_echo',
    description: '测试工具',
    inputSchema: z.object({ step: z.number() }),
    execute: async (input) => ({ ok: true, step: input.step }),
  });
  const { db, threads, runs, service } = makeService({
    scripts: [
      toolCallParts('test_echo', { step: 1 }, 'c1'),
      toolCallParts('test_echo', { step: 2 }, 'c2'),
      new Error('summary failed'),
    ],
    tools: [echo],
    maxSteps: 2,
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '帮我查全')],
    });
    await consume(response);
    const run = runs.listRuns(thread.id, 1)[0]!;
    assert.equal(run.status, 'incomplete', JSON.stringify(run));
    assert.equal(run.error, 'max_steps_summary_failed');
  } finally {
    db.close();
  }
});


test('AgentService：模型流失败 -> failed', async () => {
  const { db, threads, runs, service } = makeService({
    scripts: [new Error('model down')],
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '你好')],
    });
    await consume(response);
    const run = runs.listRuns(thread.id, 1)[0]!;
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'Agent 流式输出失败');
  } finally {
    db.close();
  }
});

test('AgentService：普通 stop 无末步文本 -> incomplete empty_response', async () => {
  const { db, threads, runs, service } = makeService({
    scripts: [textParts('')],
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '你好')],
    });
    await consume(response);
    const run = runs.listRuns(thread.id, 1)[0]!;
    assert.equal(run.status, 'incomplete');
    assert.equal(run.error, 'empty_response');
  } finally {
    db.close();
  }
});

test('AgentService：max_steps=1 且审批挂起不触发总结 -> waiting_approval', async () => {
  const write = createTool({
    id: 'test_write',
    description: '测试写工具',
    inputSchema: z.object({ text: z.string() }),
    mutates: true,
    approval: 'always',
    execute: async () => ({ ok: true }),
  });
  const { db, threads, runs, service, model } = makeService({
    scripts: [toolCallParts('test_write', { text: 'x' })],
    tools: [write],
    maxSteps: 1,
  });
  try {
    const thread = threads.createThread('T');
    const response = await service.chat({
      threadId: thread.id,
      messages: [userMessage('u1', '写一条')],
    });
    await consume(response);
    assert.equal(model.recorded.length, 1, '审批挂起不应触发收尾总结');
    assert.equal(runs.listRuns(thread.id, 1)[0]?.status, 'waiting_approval');
  } finally {
    db.close();
  }
});

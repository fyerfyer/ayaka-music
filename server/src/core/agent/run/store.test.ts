import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../store.js';
import { ThreadStore } from '../threads.js';
import { RunStore } from './store.js';
import { RunRecorder } from './recorder.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../migrations');

function make() {
  const db = openStore(':memory:', MIGRATIONS_DIR);
  const threads = new ThreadStore(db);
  const thread = threads.createThread('T');
  return { db, threads, thread, runs: new RunStore(db) };
}

test('RunStore：start/addStep/finish/listRuns/getTrace', () => {
  const { db, thread, runs } = make();
  try {
    runs.start({
      id: 'run-1',
      threadId: thread.id,
      model: 'test-model',
      promptVersion: 'v1',
      toolsetHash: 't1',
    });
    runs.addStep({
      runId: 'run-1',
      stepIndex: 0,
      type: 'model',
      name: 'test-model',
      status: 'ok',
      latencyMs: 42,
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    runs.addStep({
      runId: 'run-1',
      stepIndex: 1,
      type: 'tool',
      name: 'search_music',
      status: 'ok',
      latencyMs: 8,
      detail: { input: { query: 'x' } },
    });
    runs.addUsage('run-1', { inputTokens: 10, outputTokens: 5 });
    runs.finish('run-1', 'completed');

    const list = runs.listRuns(thread.id);
    assert.equal(list.length, 1);
    assert.equal(list[0]!.status, 'completed');
    assert.equal(list[0]!.prompt_version, 'v1');
    assert.equal(list[0]!.toolset_hash, 't1');
    assert.equal(list[0]!.step_count, 2);
    assert.equal(list[0]!.input_tokens, 10);
    assert.equal(list[0]!.output_tokens, 5);
    assert.equal(list[0]!.total_tokens, 15);

    const trace = runs.getTrace('run-1')!;
    assert.equal(trace.steps.length, 2);
    assert.equal(trace.steps[0]!.type, 'model');
    assert.equal(trace.steps[1]!.name, 'search_music');
    assert.deepEqual(JSON.parse(trace.steps[1]!.detail!), { input: { query: 'x' } });
    assert.equal(runs.getTrace('missing'), null);
  } finally {
    db.close();
  }
});

test('RunStore：last_input_tokens 与累计 input_tokens 分开记录', () => {
  const { db, thread, runs } = make();
  try {
    runs.start({
      id: 'run-usage',
      threadId: thread.id,
      model: 'm',
      promptVersion: 'v1',
      toolsetHash: 't1',
    });
    // AI SDK 7 的 event.usage 是整轮累计（3 个 step 相加），finalStep.usage 只取最后一步。
    runs.addUsage('run-usage', { inputTokens: 30_000, outputTokens: 900 });
    runs.setLastInputTokens('run-usage', 12_000);
    runs.finish('run-usage', 'completed');
    const row = runs.listRuns(thread.id, 1)[0]!;
    assert.equal(row.input_tokens, 30_000, '累计值继续用于成本统计');
    assert.equal(row.last_input_tokens, 12_000, '预算只用最后一个 step');
  } finally {
    db.close();
  }
});

test('RunStore：启动时只把残留 running 标为 aborted，保留 waiting_approval', () => {
  const { db, thread, runs } = make();
  try {
    for (const [id, status] of [
      ['run-running', 'running'],
      ['run-waiting', 'waiting_approval'],
    ] as const) {
      runs.start({ id, threadId: thread.id, model: 'm', promptVersion: 'v1', toolsetHash: 't1' });
      if (status !== 'running') runs.finish(id, status);
    }
    assert.equal(runs.abortStaleRuns(), 1);
    const byId = new Map(runs.listRuns(thread.id).map((row) => [row.id, row]));
    assert.equal(byId.get('run-running')!.status, 'aborted');
    assert.equal(byId.get('run-running')!.error, 'server restarted');
    assert.equal(byId.get('run-waiting')!.status, 'waiting_approval');
  } finally {
    db.close();
  }
});

test('RunRecorder：model/tool step 与 usage 落库，finish 幂等', () => {
  const { db, thread, runs } = make();
  try {
    const recorder = new RunRecorder(runs, {
      runId: 'run-2',
      threadId: thread.id,
      model: 'm',
      promptVersion: 'v1',
      toolsetHash: 't1',
    });
    recorder.start();
    recorder.modelStepStart();
    recorder.modelStepEnd({ usage: { inputTokens: 3, outputTokens: 4 }, text: 'hi', finishReason: 'stop' });
    recorder.toolStart({ toolCall: { toolCallId: 'c1', toolName: 'search_music', input: { query: 'q' } } });
    recorder.toolEnd({
      toolCall: { toolCallId: 'c1', toolName: 'search_music', input: { query: 'q' } },
      toolExecutionMs: 12,
      toolOutput: { type: 'tool-result' },
    });
    recorder.addUsage({ inputTokens: 3, outputTokens: 4 }, { inputTokens: 2, outputTokens: 4 });
    recorder.finish('completed');
    recorder.finish('failed', 'late error'); // 已收尾，不覆盖

    const trace = runs.getTrace('run-2')!;
    assert.equal(trace.run.status, 'completed');
    assert.equal(trace.run.error, null);
    assert.equal(trace.run.input_tokens, 3);
    assert.equal(trace.run.last_input_tokens, 2);
    assert.equal(trace.run.total_tokens, 7);
    assert.equal(trace.steps.length, 2);
    assert.equal(trace.steps[1]!.latency_ms, 12);
  } finally {
    db.close();
  }
});

test('RunStore/Recorder：cache/reasoning/预算字段、工具字节与 compaction step', () => {
  const { db, thread, runs } = make();
  try {
    const recorder = new RunRecorder(runs, {
      runId: 'run-context',
      threadId: thread.id,
      model: 'deepseek-flash',
      promptVersion: 'v1',
      toolsetHash: 't1',
      contextBudget: { workingBudget: 40_000, hardWindow: 1_048_576, source: 'default-budget' },
    });
    recorder.start();
    recorder.modelStepStart();
    recorder.modelStepEnd({
      usage: {
        inputTokens: 31_000,
        outputTokens: 800,
        totalTokens: 31_800,
        inputTokenDetails: { cacheReadTokens: 24_000, noCacheTokens: 7_000 },
        outputTokenDetails: { reasoningTokens: 300, textTokens: 500 },
      },
      text: 'tool call',
      finishReason: 'tool-calls',
    });
    recorder.compaction({
      stage: 'trim-tools',
      trigger: 'step',
      lastInputTokens: 31_000,
      workingBudgetTokens: 40_000,
      triggerTokens: 30_000,
      hardLimitTokens: 891_289,
      compressedToolResults: 2,
      droppedMessages: 0,
      keptRecentExchanges: 2,
      summaryChars: 0,
    });
    recorder.toolStart({ toolCall: { toolCallId: 't-c1', toolName: 'search_music', input: { query: 'q' } } });
    recorder.recordToolMetrics('t-c1', { outputBytes: 8_000, modelOutputBytes: 1_200 });
    recorder.toolEnd({
      toolCall: { toolCallId: 't-c1', toolName: 'search_music', input: { query: 'q' } },
      toolExecutionMs: 10,
      toolOutput: { type: 'tool-result', output: { items: [] } },
    });
    recorder.addUsage(
      {
        inputTokens: 31_000,
        outputTokens: 800,
        totalTokens: 31_800,
        inputTokenDetails: { cacheReadTokens: 24_000 },
        outputTokenDetails: { reasoningTokens: 300 },
      },
      {
        inputTokens: 31_000,
        outputTokens: 800,
        totalTokens: 31_800,
        inputTokenDetails: { cacheReadTokens: 24_000 },
        outputTokenDetails: { reasoningTokens: 300 },
      },
    );
    recorder.finish('completed');

    const trace = runs.getTrace('run-context')!;
    assert.equal(trace.run.context_budget_tokens, 40_000);
    assert.equal(trace.run.context_window_tokens, 1_048_576);
    assert.equal(trace.run.context_budget_source, 'default-budget');
    assert.equal(trace.run.cache_read_tokens, 24_000);
    assert.equal(trace.run.reasoning_tokens, 300);
    assert.equal(trace.run.last_input_tokens, 31_000);
    assert.equal(trace.run.model_calls, 1);
    assert.equal(trace.run.tool_calls, 1);
    assert.equal(trace.run.compaction_count, 1);
    const model = trace.steps.find((step) => step.type === 'model')!;
    assert.equal(model.input_tokens, 31_000);
    assert.equal(model.cache_read_tokens, 24_000);
    assert.equal(model.reasoning_tokens, 300);
    const tool = trace.steps.find((step) => step.type === 'tool')!;
    assert.equal(tool.output_bytes, 8_000);
    assert.equal(tool.model_output_bytes, 1_200);
    const compaction = trace.steps.find((step) => step.type === 'compaction')!;
    assert.equal(compaction.status, 'ok');
    assert.equal(compaction.name, 'trim-tools');
    assert.equal(JSON.parse(compaction.detail!).lastInputTokens, 31_000);
  } finally {
    db.close();
  }
});

test('RunRecorder：tool error 落 status=error 与错误信息', () => {
  const { db, thread, runs } = make();
  try {
    const recorder = new RunRecorder(runs, {
      runId: 'run-3',
      threadId: thread.id,
      model: 'm',
      promptVersion: 'v1',
      toolsetHash: 't1',
    });
    recorder.start();
    recorder.toolStart({ toolCall: { toolCallId: 'c1', toolName: 'x', input: {} } });
    recorder.toolEnd({
      toolCall: { toolCallId: 'c1', toolName: 'x', input: {} },
      toolExecutionMs: 5,
      toolOutput: { type: 'tool-error', error: 'boom' },
    });
    const trace = runs.getTrace('run-3')!;
    assert.equal(trace.steps[0]!.status, 'error');
    assert.equal(trace.steps[0]!.error, 'boom');
  } finally {
    db.close();
  }
});

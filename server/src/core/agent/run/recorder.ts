/**
 * RunRecorder：把 AI SDK 的 step/tool 回调落成 agent_runs / agent_steps。
 * 只做观测，不改变 run 行为；任何写库失败都吞掉，绝不影响对话。
 */
import { getLogger } from '../../logging.js';
import type { CompactionEvent } from '../context/compactor.js';
import type { RunStore, RunStatus, StartRunInput, UsageLike } from './store.js';

const log = getLogger('agent-trace');

interface StepLike {
  usage?: UsageLike;
  text?: string;
  finishReason?: string;
}

interface ToolEventLike {
  toolCall: { toolCallId: string; toolName: string; input?: unknown };
  toolExecutionMs?: number;
  toolOutput?: { type?: string; error?: unknown; output?: unknown };
}

function safeJsonBytes(value: unknown): number | null {
  if (value === undefined) return null;
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return null;
  }
}

export class RunRecorder {
  private stepIndex = 0;
  private modelStartedAt = 0;
  private readonly toolStarts = new Map<string, { at: number; input: unknown }>();
  private readonly toolMetrics = new Map<
    string,
    { outputBytes?: number; modelOutputBytes?: number }
  >();
  private finished = false;

  constructor(
    private readonly store: RunStore | undefined,
    private readonly input: {
      runId: string;
      threadId: string;
      model: string;
      promptVersion: string;
      toolsetHash: string;
      contextBudget?: StartRunInput['contextBudget'];
    },
  ) {}

  start(): void {
    try {
      this.store?.start({
        id: this.input.runId,
        threadId: this.input.threadId,
        model: this.input.model,
        promptVersion: this.input.promptVersion,
        toolsetHash: this.input.toolsetHash,
        ...(this.input.contextBudget ? { contextBudget: this.input.contextBudget } : {}),
      });
    } catch (err) {
      log.warn({ err, runId: this.input.runId }, 'run trace 写入失败');
    }
  }

  modelStepStart(): void {
    this.modelStartedAt = Date.now();
  }

  modelStepEnd(step: StepLike): void {
    try {
      this.store?.addStep({
        runId: this.input.runId,
        stepIndex: this.stepIndex++,
        type: 'model',
        name: this.input.model,
        status: 'ok',
        latencyMs: this.modelStartedAt ? Date.now() - this.modelStartedAt : undefined,
        usage: step.usage,
        detail: { text: step.text?.slice(0, 500), finishReason: step.finishReason },
      });
    } catch (err) {
      log.warn({ err, runId: this.input.runId }, 'model step trace 写入失败');
    }
  }

  toolStart(event: ToolEventLike): void {
    this.toolStarts.set(event.toolCall.toolCallId, { at: Date.now(), input: event.toolCall.input });
  }

  recordToolMetrics(
    toolCallId: string,
    metrics: { outputBytes?: number; modelOutputBytes?: number },
  ): void {
    const prev = this.toolMetrics.get(toolCallId) ?? {};
    this.toolMetrics.set(toolCallId, { ...prev, ...metrics });
  }

  toolEnd(event: ToolEventLike): void {
    const start = this.toolStarts.get(event.toolCall.toolCallId);
    this.toolStarts.delete(event.toolCall.toolCallId);
    const metrics = this.toolMetrics.get(event.toolCall.toolCallId);
    this.toolMetrics.delete(event.toolCall.toolCallId);
    const isError = event.toolOutput?.type === 'tool-error';
    const outputBytes =
      metrics?.outputBytes ?? safeJsonBytes(event.toolOutput?.output) ?? null;
    try {
      this.store?.addStep({
        runId: this.input.runId,
        stepIndex: this.stepIndex++,
        type: 'tool',
        name: event.toolCall.toolName,
        status: isError ? 'error' : 'ok',
        latencyMs: event.toolExecutionMs ?? (start ? Date.now() - start.at : undefined),
        outputBytes,
        modelOutputBytes: metrics?.modelOutputBytes ?? null,
        error: isError && event.toolOutput?.error ? String(event.toolOutput.error) : null,
        detail: { input: start?.input },
      });
    } catch (err) {
      log.warn({ err, runId: this.input.runId }, 'tool step trace 写入失败');
    }
  }

  addUsage(usage: UsageLike | null | undefined, finalStepUsage?: UsageLike | null): void {
    try {
      this.store?.addUsage(this.input.runId, usage);
      this.store?.setLastInputTokens(this.input.runId, finalStepUsage?.inputTokens);
    } catch (err) {
      log.warn({ err, runId: this.input.runId }, 'run usage 写入失败');
    }
  }

  compaction(event: CompactionEvent): void {
    const validationErrors = event.validationErrors ?? [];
    try {
      this.store?.addStep({
        runId: this.input.runId,
        stepIndex: this.stepIndex++,
        type: 'compaction',
        name: event.stage,
        status: validationErrors.length > 0 ? 'error' : 'ok',
        error: validationErrors.length > 0 ? validationErrors.join('; ') : null,
        detail: event,
      });
    } catch (err) {
      log.warn({ err, runId: this.input.runId }, 'compaction step trace 写入失败');
    }
  }

  /** 审批被拒绝：trace 记为 error，不能显示成成功执行。 */
  toolDenied(toolName: string, toolCallId: string, reason?: string): void {
    try {
      this.store?.addStep({
        runId: this.input.runId,
        stepIndex: this.stepIndex++,
        type: 'tool',
        name: toolName,
        status: 'error',
        error: reason?.trim() || '审批被拒绝',
        detail: { toolCallId, denied: true },
      });
    } catch (err) {
      log.warn({ err, runId: this.input.runId }, '审批拒绝 trace 写入失败');
    }
  }

  finish(status: RunStatus, error?: string | null): void {
    if (this.finished) return;
    this.finished = true;
    try {
      this.store?.finish(this.input.runId, status, { error: error ?? null });
    } catch (err) {
      log.warn({ err, runId: this.input.runId }, 'run trace 收尾失败');
    }
  }
}

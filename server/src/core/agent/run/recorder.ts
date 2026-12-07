/**
 * RunRecorder：把 AI SDK 的 step/tool 回调落成 agent_runs / agent_steps。
 * 只做观测，不改变 run 行为；任何写库失败都吞掉，绝不影响对话。
 */
import { getLogger } from '../../logging.js';
import type { RunStore, RunStatus, UsageLike } from './store.js';

const log = getLogger('agent-trace');

interface StepLike {
  usage?: UsageLike;
  text?: string;
  finishReason?: string;
}

interface ToolEventLike {
  toolCall: { toolCallId: string; toolName: string; input?: unknown };
  toolExecutionMs?: number;
  toolOutput?: { type?: string; error?: unknown };
}

export class RunRecorder {
  private stepIndex = 0;
  private modelStartedAt = 0;
  private readonly toolStarts = new Map<string, { at: number; input: unknown }>();
  private finished = false;

  constructor(
    private readonly store: RunStore | undefined,
    private readonly input: {
      runId: string;
      threadId: string;
      model: string;
      promptVersion: string;
      toolsetHash: string;
    },
  ) {}

  start(): void {
    try {
      this.store?.start({ id: this.input.runId, ...this.input });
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

  toolEnd(event: ToolEventLike): void {
    const start = this.toolStarts.get(event.toolCall.toolCallId);
    this.toolStarts.delete(event.toolCall.toolCallId);
    const isError = event.toolOutput?.type === 'tool-error';
    try {
      this.store?.addStep({
        runId: this.input.runId,
        stepIndex: this.stepIndex++,
        type: 'tool',
        name: event.toolCall.toolName,
        status: isError ? 'error' : 'ok',
        latencyMs: event.toolExecutionMs ?? (start ? Date.now() - start.at : undefined),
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

/**
 * Agent run trace 持久化：agent_runs / agent_steps。
 * 只记录观测数据，不参与消息回放；消息仍由 agent_messages 行承载。
 */
import type { DB } from '../../store.js';

export type RunStatus =
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'incomplete'
  | 'aborted'
  | 'failed';
export type StepType = 'model' | 'tool';
export type StepStatus = 'ok' | 'error' | 'pending';

export interface AgentRunRow {
  id: string;
  thread_id: string;
  status: RunStatus;
  model: string | null;
  prompt_version: string | null;
  toolset_hash: string | null;
  started_at: string;
  finished_at: string | null;
  step_count: number;
  /** 整轮 run 所有 step 的累计 input（成本统计）。 */
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  /** 最后一个 step 的 input_tokens（下一轮上下文预算的唯一依据）。 */
  last_input_tokens: number | null;
  error: string | null;
}

export interface AgentStepRow {
  id: number;
  run_id: string;
  step_index: number;
  type: StepType;
  name: string;
  status: StepStatus;
  latency_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  error: string | null;
  detail: string | null;
}

export interface UsageLike {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
}

export interface StartRunInput {
  id: string;
  threadId: string;
  model: string;
  promptVersion: string;
  toolsetHash: string;
}

export class RunStore {
  private readonly stmts: ReturnType<RunStore['prepare']>;

  constructor(private readonly db: DB) {
    this.stmts = this.prepare();
  }

  private prepare() {
    return {
      insertRun: this.db.prepare(
        `INSERT INTO agent_runs (id, thread_id, status, model, prompt_version, toolset_hash)
         VALUES (?, ?, 'running', ?, ?, ?)`,
      ),
      finishRun: this.db.prepare(
        `UPDATE agent_runs SET status = ?, finished_at = datetime('now'),
           input_tokens = COALESCE(?, input_tokens),
           output_tokens = COALESCE(?, output_tokens),
           total_tokens = COALESCE(?, total_tokens),
           error = ?
         WHERE id = ?`,
      ),
      updateUsage: this.db.prepare(
        `UPDATE agent_runs SET
           input_tokens = COALESCE(input_tokens, 0) + ?,
           output_tokens = COALESCE(output_tokens, 0) + ?,
           total_tokens = COALESCE(total_tokens, 0) + ?
         WHERE id = ?`,
      ),
      setLastInputTokens: this.db.prepare(
        `UPDATE agent_runs SET last_input_tokens = ? WHERE id = ?`,
      ),
      bumpStepCount: this.db.prepare(
        `UPDATE agent_runs SET step_count = step_count + 1 WHERE id = ?`,
      ),
      insertStep: this.db.prepare(
        `INSERT INTO agent_steps
           (run_id, step_index, type, name, status, latency_ms, input_tokens, output_tokens, error, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      abortStaleRuns: this.db.prepare(
        `UPDATE agent_runs
         SET status = 'aborted', finished_at = datetime('now'), error = 'server restarted'
         WHERE status = 'running'`,
      ),
      listRuns: this.db.prepare(
        `SELECT * FROM agent_runs WHERE thread_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`,
      ),
      getRun: this.db.prepare(`SELECT * FROM agent_runs WHERE id = ?`),
      listSteps: this.db.prepare(
        `SELECT * FROM agent_steps WHERE run_id = ? ORDER BY step_index, id`,
      ),
    };
  }

  start(input: StartRunInput): void {
    this.stmts.insertRun.run(
      input.id,
      input.threadId,
      input.model,
      input.promptVersion,
      input.toolsetHash,
    );
  }

  addUsage(runId: string, usage: UsageLike | null | undefined): void {
    if (!usage) return;
    const input = usage.inputTokens ?? 0;
    const output = usage.outputTokens ?? 0;
    const total = usage.totalTokens ?? input + output;
    if (input === 0 && output === 0 && total === 0) return;
    this.stmts.updateUsage.run(input, output, total, runId);
  }

  /**
   * 记录最后一个 step 的输入 token。AI SDK 7 的 `event.usage` 是整轮累计值，
   * 不能用于下一轮预算（累计值会随 step 数线性变大，导致过早压缩）。
   */
  setLastInputTokens(runId: string, inputTokens: number | null | undefined): void {
    if (inputTokens === null || inputTokens === undefined) return;
    if (!Number.isFinite(inputTokens) || inputTokens < 0) return;
    this.stmts.setLastInputTokens.run(Math.floor(inputTokens), runId);
  }

  addStep(input: {
    runId: string;
    stepIndex: number;
    type: StepType;
    name: string;
    status: StepStatus;
    latencyMs?: number;
    usage?: UsageLike | null;
    error?: string | null;
    detail?: unknown;
  }): void {
    let detail: string | null = null;
    if (input.detail !== undefined) {
      try {
        detail = JSON.stringify(input.detail).slice(0, 4_000);
      } catch {
        detail = null;
      }
    }
    this.stmts.insertStep.run(
      input.runId,
      input.stepIndex,
      input.type,
      input.name,
      input.status,
      input.latencyMs ?? null,
      input.usage?.inputTokens ?? null,
      input.usage?.outputTokens ?? null,
      input.error ?? null,
      detail,
    );
    this.stmts.bumpStepCount.run(input.runId);
  }

  /** 启动时清理上一次进程留下的 running 行（等待审批的 run 不走这里，审批状态在消息 parts 里）。 */
  abortStaleRuns(): number {
    const info = this.stmts.abortStaleRuns.run();
    return Number(info.changes);
  }

  finish(
    runId: string,
    status: RunStatus,
    options: { usage?: UsageLike | null; error?: string | null } = {},
  ): void {
    this.stmts.finishRun.run(
      status,
      options.usage?.inputTokens ?? null,
      options.usage?.outputTokens ?? null,
      options.usage?.totalTokens ?? null,
      options.error ?? null,
      runId,
    );
  }

  listRuns(threadId: string, limit = 20): AgentRunRow[] {
    return this.stmts.listRuns.all(threadId, limit) as unknown as AgentRunRow[];
  }

  /**
   * 会话级 trace：一次返回该线程所有 run 及其 step。
   * Trace 抽屉以“整段对话”为单位展示，避免用户需要在多个 run 卡之间来回点。
   */
  listThreadTrace(
    threadId: string,
    limit = 50,
  ): Array<{ run: AgentRunRow; steps: AgentStepRow[] }> {
    const runs = this.listRuns(threadId, limit);
    if (runs.length === 0) return [];
    const placeholders = runs.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_steps WHERE run_id IN (${placeholders})
         ORDER BY run_id, step_index, id`,
      )
      .all(...runs.map((run) => run.id)) as AgentStepRow[];
    const byRun = new Map<string, AgentStepRow[]>();
    for (const row of rows) {
      const list = byRun.get(row.run_id);
      if (list) list.push(row);
      else byRun.set(row.run_id, [row]);
    }
    return runs.map((run) => ({ run, steps: byRun.get(run.id) ?? [] }));
  }

  getTrace(runId: string): { run: AgentRunRow; steps: AgentStepRow[] } | null {
    const run = this.stmts.getRun.get(runId) as unknown as AgentRunRow | undefined;
    if (!run) return null;
    return {
      run,
      steps: this.stmts.listSteps.all(runId) as unknown as AgentStepRow[],
    };
  }
}

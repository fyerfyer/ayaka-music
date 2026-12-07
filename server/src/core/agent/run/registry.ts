/**
 * 进程内 run 注册表：同线程互斥/中止、streamId 定位、侧栏"运行中"标志。
 * trace 落库（agent_runs / agent_steps）在 RunRecorder 里。
 */
export interface ActiveRunInput {
  threadId: string;
  runId: string;
  streamId: string;
  controller: AbortController;
  startedAt: number;
}

export interface ActiveRun extends ActiveRunInput {
  /** onEnd/finish 后 resolve；用于「中止旧 run 并等它收尾再落新消息」。 */
  done: Promise<void>;
  resolveDone: () => void;
}

export class RunRegistry {
  private readonly active = new Map<string, ActiveRun>();

  start(input: ActiveRunInput): ActiveRun {
    const previous = this.active.get(input.threadId);
    if (previous && previous.runId !== input.runId) previous.resolveDone();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const run: ActiveRun = { ...input, done, resolveDone };
    this.active.set(input.threadId, run);
    return run;
  }

  get(threadId: string): ActiveRun | undefined {
    return this.active.get(threadId);
  }

  isRunning(threadId: string): boolean {
    return this.active.has(threadId);
  }

  /**
   * 只中止当前注册的 run；已被新 run 顶掉的旧 run 不会再影响新 run。
   * 前端可能带着旧的 runId 迟到提交 abort，因此 runId 不匹配时必须拒绝，
   * 否则会把刚启动的新一轮误杀（表现为新回答只有空的中止块）。
   */
  abort(threadId: string, runId?: string): boolean {
    const run = this.active.get(threadId);
    if (!run) return false;
    if (runId !== undefined && run.runId !== runId) return false;
    run.controller.abort();
    return true;
  }

  /**
   * 中止当前 run 并等待它的 onEnd 收尾（有上限，避免坏掉的 runtime 永久卡住新消息）。
   * 返回是否在超时前收尾；调用方超时后仍可继续，但应记录告警。
   */
  async abortAndWait(threadId: string, timeoutMs = 10_000): Promise<boolean> {
    const run = this.active.get(threadId);
    if (!run) return true;
    run.controller.abort();
    if (timeoutMs <= 0) {
      await run.done;
      return true;
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return await Promise.race([run.done.then(() => true), timedOut]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 收尾：只有仍持有同一 runId 时才注销（旧 run 的延迟 finish 不清新 run）。 */
  finish(threadId: string, runId: string): boolean {
    const run = this.active.get(threadId);
    if (!run || run.runId !== runId) return false;
    this.active.delete(threadId);
    run.resolveDone();
    return true;
  }

  /** 进程退出：中止所有活跃 run，返回中止数量。 */
  abortAll(): number {
    const runs = [...this.active.values()];
    for (const run of runs) run.controller.abort();
    return runs.length;
  }

  /** 进程退出：中止所有 run 并等待 onEnd 收尾（有上限），避免 DB 先关。 */
  async abortAllAndWait(timeoutMs = 5_000): Promise<number> {
    const runs = [...this.active.values()];
    if (runs.length === 0) return 0;
    for (const run of runs) run.controller.abort();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(1, timeoutMs));
    });
    try {
      await Promise.race([Promise.all(runs.map((run) => run.done)), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return runs.length;
  }
}

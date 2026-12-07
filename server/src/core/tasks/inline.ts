/**
 * 进程内任务队列：Redis 不可用/测试环境的回退实现。
 * 提供与 BullMQ 版相同的 add/run/cancel/close 语义（无跨进程持久化）。
 */
import { randomUUID } from 'node:crypto';
import {
  TaskCanceledError,
  TaskQueueAbortedError,
  TaskQueueTimeoutError,
  safeJobId,
  type TaskAddOptions,
  type TaskHandler,
  type TaskQueue,
  type TaskQueueMode,
  type TaskQueueOptions,
} from './types.js';

interface Pending<TData, TResult> {
  id: string;
  data: TData;
  options: TaskAddOptions;
  controller: AbortController;
  resolve: (value: TResult) => void;
  reject: (error: unknown) => void;
  started: boolean;
  /** 从入队时刻开始计时：排队等待也算在 timeout 内。 */
  timer?: NodeJS.Timeout;
}

export class InlineTaskQueue<TData, TResult> implements TaskQueue<TData, TResult> {
  readonly mode: TaskQueueMode = 'inline';
  private readonly pending: Array<Pending<TData, TResult>> = [];
  private readonly items = new Map<string, Pending<TData, TResult>>();
  private readonly handler: TaskHandler<TData, TResult>;
  private readonly concurrency: number;
  private readonly onError?: (error: unknown, jobId: string) => void;
  private active = 0;
  private started = false;

  constructor(options: TaskQueueOptions<TData, TResult>) {
    this.name = options.name;
    this.handler = options.handler;
    this.concurrency = Math.max(1, options.concurrency ?? 2);
    if (options.onError) this.onError = options.onError;
  }

  readonly name: string;

  get ready(): boolean {
    return this.started;
  }

  async ping(): Promise<boolean> {
    return this.started;
  }

  async start(): Promise<boolean> {
    this.started = true;
    return true;
  }

  add(data: TData, options: TaskAddOptions = {}): Promise<string> {
    const item = this.create(data, options);
    this.items.set(item.id, item);
    this.pending.push(item);
    // fire-and-forget：失败交给 onError，避免调用方忘记 catch 造成 unhandled rejection
    void new Promise<TResult>((resolve, reject) => {
      item.resolve = resolve;
      item.reject = reject;
    }).catch((err) => this.onError?.(err, item.id));
    this.pump();
    return Promise.resolve(item.id);
  }

  run(data: TData, options: TaskAddOptions = {}): Promise<TResult> {
    if (options.signal?.aborted) {
      return Promise.reject(new TaskQueueAbortedError(options.jobId ?? 'unknown'));
    }
    return new Promise<TResult>((resolve, reject) => {
      const item = this.create(data, options);
      item.resolve = resolve;
      item.reject = reject;
      this.items.set(item.id, item);
      this.pending.push(item);
      this.pump();
    });
  }

  async cancel(jobId: string): Promise<boolean> {
    const id = safeJobId(jobId);
    const item = this.items.get(id);
    if (!item) return false;
    this.items.delete(id);
    const index = this.pending.indexOf(item);
    if (index !== -1) this.pending.splice(index, 1);
    if (item.timer) clearTimeout(item.timer);
    if (item.started) {
      item.controller.abort(new TaskCanceledError(item.id));
    } else {
      item.reject(new TaskCanceledError(item.id));
    }
    return true;
  }

  async close(_force = false): Promise<void> {
    this.started = false;
    this.pending.length = 0;
    for (const item of [...this.items.values()]) {
      this.items.delete(item.id);
      if (item.timer) clearTimeout(item.timer);
      if (!item.started) item.reject(new TaskCanceledError(item.id));
      else item.controller.abort(new TaskCanceledError(item.id));
    }
  }

  private create(data: TData, options: TaskAddOptions): Pending<TData, TResult> {
    const id = safeJobId(options.jobId ?? randomUUID());
    const controller = new AbortController();
    const item: Pending<TData, TResult> = {
      id,
      data,
      options,
      controller,
      resolve: () => undefined,
      reject: () => undefined,
      started: false,
    };
    if (options.timeoutMs && options.timeoutMs > 0) {
      item.timer = setTimeout(() => this.expire(item), options.timeoutMs);
    }
    return item;
  }

  /** 超时从入队时刻算起：还在排队就直接出队并拒绝，已开始则交给 abort 竞速。 */
  private expire(item: Pending<TData, TResult>): void {
    if (item.controller.signal.aborted) return;
    const error = new TaskQueueTimeoutError(item.id, item.options.timeoutMs ?? 0);
    this.items.delete(item.id);
    const index = this.pending.indexOf(item);
    if (index !== -1) this.pending.splice(index, 1);
    item.controller.abort(error);
    if (!item.started) item.reject(error);
  }

  private pump(): void {
    while (this.started && this.active < this.concurrency && this.pending.length > 0) {
      const item = this.pending.shift()!;
      if (item.controller.signal.aborted) {
        item.reject(new TaskQueueAbortedError(item.id));
        continue;
      }
      item.started = true;
      this.active += 1;
      void this.execute(item).finally(() => {
        this.active -= 1;
        this.items.delete(item.id);
        this.pump();
      });
    }
  }

  private async execute(item: Pending<TData, TResult>): Promise<void> {
    // 超时计时器在 create() 里已经按入队时刻启动；这里只转发取消信号。
    const externalAbort = (): void =>
      item.controller.abort(new TaskQueueAbortedError(item.id));
    if (item.options.signal?.aborted) item.controller.abort(new TaskQueueAbortedError(item.id));
    else item.options.signal?.addEventListener('abort', externalAbort, { once: true });

    const rejectedOnAbort = new Promise<never>((_, reject) => {
      const reason = (): Error =>
        item.controller.signal.reason instanceof Error
          ? item.controller.signal.reason
          : new TaskQueueAbortedError(item.id);
      if (item.controller.signal.aborted) {
        reject(reason());
        return;
      }
      item.controller.signal.addEventListener('abort', () => reject(reason()), { once: true });
    });
    try {
      const result = await Promise.race([
        this.handler(item.data, {
          jobId: item.id,
          signal: item.controller.signal,
          updateProgress: async () => undefined,
        }),
        rejectedOnAbort,
      ]);
      item.resolve(result);
    } catch (err) {
      item.reject(err);
    } finally {
      if (item.timer) clearTimeout(item.timer);
      item.options.signal?.removeEventListener('abort', externalAbort);
    }
  }
}

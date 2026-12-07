/**
 * BullMQ 任务队列：公共 Redis 连接/Worker/QueueEvents 生命周期 + 泛型 job。
 * 业务模块只提供 name/concurrency/handler，不再重复实现连接与等待逻辑。
 */
import { Queue, QueueEvents, Worker, type ConnectionOptions } from 'bullmq';
import { getLogger } from '../logging.js';
import { createDeadline } from './deadline.js';
import {
  TaskCanceledError,
  TaskQueueAbortedError,
  TaskQueueTimeoutError,
  safeJobId,
  type TaskAddOptions,
  type TaskQueue,
  type TaskQueueMode,
  type TaskQueueOptions,
} from './types.js';

const logger = getLogger('tasks');

export interface BullTaskQueueOptions<TData, TResult> extends TaskQueueOptions<TData, TResult> {
  redisUrl: string;
  prefix: string;
}

function connectionFromUrl(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  return {
    host: url.hostname || '127.0.0.1',
    port: url.port ? Number(url.port) : 6379,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(url.pathname && url.pathname !== '/' ? { db: Number(url.pathname.slice(1)) } : {}),
    maxRetriesPerRequest: null,
    connectTimeout: 1_000,
    // 运行期 Redis 重启后继续重连；启动探测由 start() 的 race 超时负责回退。
    retryStrategy: (times) => Math.min(200 * 2 ** Math.min(times, 4), 5_000),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export class BullTaskQueue<TData, TResult> implements TaskQueue<TData, TResult> {
  readonly name: string;
  readonly mode: TaskQueueMode = 'queue';
  private readonly connection: ConnectionOptions;
  private readonly prefix: string;
  private readonly concurrency: number;
  private readonly handler: TaskQueueOptions<TData, TResult>['handler'];
  private readonly startTimeoutMs: number;
  private readonly onError?: (error: unknown, jobId: string) => void;
  private queue: Queue<TData, TResult, any> | null = null;
  private worker: Worker<TData, TResult, any> | null = null;
  private events: QueueEvents | null = null;
  /**
   * 本进程内正在执行的 job → AbortController。run 超时/取消时用它中止 worker handler。
   * 只覆盖同进程（server 既是 producer 也是 worker）；跨进程取消不在支持范围。
   */
  private readonly controllers = new Map<string, AbortController>();
  private started = false;
  private starting = false;
  private startErrorLogged = false;

  constructor(options: BullTaskQueueOptions<TData, TResult>) {
    this.name = options.name;
    this.connection = connectionFromUrl(options.redisUrl);
    this.prefix = options.prefix;
    this.concurrency = Math.max(1, options.concurrency ?? 2);
    this.handler = options.handler;
    this.startTimeoutMs = Math.max(100, options.startTimeoutMs ?? 2_000);
    if (options.onError) this.onError = options.onError;
  }

  get ready(): boolean {
    return this.started;
  }

  /** 真实 Redis 探活；不能用 started（连接断开后它仍为 true）。 */
  async ping(): Promise<boolean> {
    if (!this.queue || !this.started) return false;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.queue.getJobCounts('waiting'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis ping 超时')), 500);
          timer.unref?.();
        }),
      ]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async start(): Promise<boolean> {
    if (this.started) return true;
    this.starting = true;
    this.startErrorLogged = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      this.queue = new Queue<TData, TResult, any>(this.name, {
        connection: this.connection,
        prefix: this.prefix,
      });
      this.events = new QueueEvents(this.name, {
        connection: this.connection,
        prefix: this.prefix,
      });
      this.worker = new Worker<TData, TResult, any>(
        this.name,
        async (job) => {
          const id = String(job.id ?? '');
          const controller = new AbortController();
          this.controllers.set(id, controller);
          try {
            return await this.handler(job.data, {
              jobId: id,
              signal: controller.signal,
              updateProgress: async (progress) => {
                await job.updateProgress(progress);
              },
            });
          } finally {
            controller.abort();
            if (this.controllers.get(id) === controller) this.controllers.delete(id);
          }
        },
        {
          connection: this.connection,
          prefix: this.prefix,
          concurrency: this.concurrency,
        },
      );
      this.worker.on('error', (err) => {
        if (!this.starting || !this.startErrorLogged) {
          this.startErrorLogged = true;
          logger.warn({ queue: this.name, err }, '任务队列 Worker 错误');
        }
      });
      this.worker.on('active', (job) => {
        logger.debug({ queue: this.name, jobId: job.id }, '任务开始');
      });
      this.worker.on('completed', (job) => {
        logger.debug({ queue: this.name, jobId: job.id }, '任务完成');
      });
      this.worker.on('failed', (job, err) => {
        this.onError?.(err, String(job?.id ?? ''));
        logger.warn({ queue: this.name, jobId: job?.id, err }, '任务失败');
      });
      this.events.on('error', (err) => {
        if (!this.starting || !this.startErrorLogged) {
          this.startErrorLogged = true;
          logger.warn({ queue: this.name, err }, '任务队列事件连接错误');
        }
      });

      await Promise.race([
        Promise.all([this.queue.waitUntilReady(), this.worker.waitUntilReady()]),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Redis 连接超时')),
            this.startTimeoutMs,
          );
        }),
      ]);
      this.starting = false;
      this.started = true;
      return true;
    } catch (err) {
      this.starting = false;
      logger.warn({ queue: this.name, err }, '任务队列启动失败，回退到进程内队列');
      await this.close(true);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async add(data: TData, options: TaskAddOptions = {}): Promise<string> {
    if (!this.queue || !this.started) throw new Error(`任务队列 ${this.name} 未就绪`);
    const jobId = options.jobId ? safeJobId(options.jobId) : undefined;
    const job = await this.queue.add('task' as never, data as never, {
      ...(jobId ? { jobId } : {}),
      attempts: 1,
      ...(options.removeOnComplete
        ? { removeOnComplete: true }
        : { removeOnComplete: { age: 300, count: 1_000 } }),
      ...(options.removeOnFail
        ? { removeOnFail: true }
        : { removeOnFail: { age: 300, count: 1_000 } }),
    });
    return String(job.id);
  }

  async run(data: TData, options: TaskAddOptions = {}): Promise<TResult> {
    // fail fast：Redis/队列没就绪时不要先把 deadline 花在 add 上。
    if (!this.queue || !this.events || !this.started) {
      throw new Error(`任务队列 ${this.name} 未就绪`);
    }
    const requestedId = options.jobId ? safeJobId(String(options.jobId)) : undefined;
    const timeoutMs = Math.max(1, options.timeoutMs ?? 30_000);
    const deadline = createDeadline(timeoutMs, () => new TaskQueueTimeoutError(requestedId ?? 'pending', timeoutMs));
    const abort = new AbortController();
    let gaveUp = false;
    let jobId = requestedId ?? '';
    const onExternalAbort = (): void =>
      abort.abort(new TaskQueueAbortedError(jobId || 'pending'));
    if (options.signal?.aborted) abort.abort(new TaskQueueAbortedError(jobId || 'pending'));
    else options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const aborted = new Promise<never>((_, reject) => {
      if (abort.signal.aborted) {
        reject(new TaskQueueAbortedError(jobId || 'pending'));
        return;
      }
      abort.signal.addEventListener(
        'abort',
        () => reject(new TaskQueueAbortedError(jobId || 'pending')),
        { once: true },
      );
    });

    // queue.add 本身也可能卡住（Redis 连接假死）；它必须与同一个 deadline 竞争。
    const adding = this.queue.add('task' as never, data as never, {
      ...(requestedId ? { jobId: requestedId } : {}),
      attempts: 1,
      // run 的返回值只被当前等待者消费，默认完成后立即清理；需要审计时显式传 false。
      ...(options.removeOnComplete === false
        ? { removeOnComplete: { age: 300, count: 1_000 } }
        : { removeOnComplete: true }),
      ...(options.removeOnFail === false
        ? { removeOnFail: { age: 300, count: 1_000 } }
        : { removeOnFail: true }),
    });
    // 超时/取消发生在 add 返回之前时，晚到的 job 必须自行清理，不能留在 waiting 里。
    adding
      .then((created) => {
        const createdId = String(created.id);
        if (!gaveUp) return;
        this.controllers.get(createdId)?.abort(new TaskQueueAbortedError(createdId));
        void created.remove().catch(() => undefined);
      })
      .catch(() => undefined);

    try {
      const job = await Promise.race([adding, deadline.promise, aborted]);
      jobId = String(job.id);
      return (await Promise.race([
        job.waitUntilFinished(this.events),
        deadline.promise,
        aborted,
      ])) as TResult;
    } catch (err) {
      gaveUp = true;
      // 同进程 worker handler 正在跑时先中止它，再尝试移除队列条目。
      if (jobId) {
        const controller = this.controllers.get(jobId);
        if (controller) {
          controller.abort(
            err instanceof Error ? err : new TaskQueueAbortedError(jobId),
          );
        }
      }
      // 清理不能阻塞超时返回：Redis 假死时 getJob/remove 也会挂起，必须 fire-and-forget。
      if (jobId) {
        const queue = this.queue;
        void queue
          .getJob(jobId)
          .then((job) => {
            void job?.remove().catch(() => undefined);
          })
          .catch(() => undefined);
      }
      throw err;
    } finally {
      deadline.clear();
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async cancel(jobId: string): Promise<boolean> {
    if (!this.queue || !this.started) return false;
    const id = safeJobId(jobId);
    // 本进程内的 handler 可以直接中止；其他进程/实例的 job 只能尝试从队列移除。
    const controller = this.controllers.get(id);
    if (controller) controller.abort(new TaskCanceledError(id));
    const job = await this.queue.getJob(id);
    if (!job) return Boolean(controller);
    try {
      await job.remove();
      return true;
    } catch {
      return Boolean(controller);
    }
  }

  async close(force = false): Promise<void> {
    this.started = false;
    this.starting = false;
    for (const controller of this.controllers.values()) {
      controller.abort(new TaskCanceledError('queue closing'));
    }
    this.controllers.clear();
    this.worker?.removeAllListeners('error');
    this.events?.removeAllListeners('error');
    const closeOne = async (fn: (() => Promise<void>) | undefined): Promise<void> => {
      if (!fn) return;
      await Promise.race([fn().catch(() => undefined), delay(750)]);
    };
    await closeOne(this.worker ? () => this.worker!.close(force) : undefined);
    await closeOne(this.events ? () => this.events!.close() : undefined);
    await closeOne(this.queue ? () => this.queue!.close() : undefined);
    this.worker = null;
    this.events = null;
    this.queue = null;
  }
}

/**
 * 公共任务队列协议：search / lyrics-align / downloads 共用同一套 BullMQ/内联实现。
 * 队列只负责调度与并发；业务状态（下载行、歌词缓存）仍由各模块自己的存储维护。
 */
export type TaskQueueMode = 'queue' | 'inline';

export interface TaskContext {
  jobId: string;
  signal: AbortSignal;
  /** BullMQ 投递进度；内联实现为 no-op。 */
  updateProgress(progress: number): Promise<void>;
}

export type TaskHandler<TData, TResult> = (
  data: TData,
  context: TaskContext,
) => Promise<TResult>;

export interface TaskQueueOptions<TData, TResult> {
  /** BullMQ queue name；内联实现仅用于日志。 */
  name: string;
  handler: TaskHandler<TData, TResult>;
  concurrency?: number;
  startTimeoutMs?: number;
  /** add 的 fire-and-forget 任务失败时回调；run 的失败由调用方 catch。 */
  onError?: (error: unknown, jobId: string) => void;
}

export interface TaskQueueConnection {
  redisUrl: string;
  prefix?: string;
  enabled?: boolean;
  startTimeoutMs?: number;
}

export interface TaskAddOptions {
  /** 自定义 job id（下载任务用它做取消/去重）；必须是 BullMQ 安全字符。 */
  jobId?: string;
  /** 完成后立即删除；下载任务重试/恢复需要。 */
  removeOnComplete?: boolean;
  /** 失败后立即删除；下载任务重试需要。 */
  removeOnFail?: boolean;
  /** 等待结果/执行超时；add 只用于 fire-and-forget，不等待。 */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface TaskQueue<TData, TResult> {
  readonly name: string;
  readonly mode: TaskQueueMode;
  readonly ready: boolean;
  /** 真实探活：BullMQ 用 Redis 命令探测；内联队列返回 started。 */
  ping(): Promise<boolean>;
  start(): Promise<boolean>;
  add(data: TData, options?: TaskAddOptions): Promise<string>;
  run(data: TData, options?: TaskAddOptions): Promise<TResult>;
  /**
   * 取消任务。同进程（本服务的 BullMQ worker / 内联 handler）会收到 AbortSignal；
   * 其他进程/实例上的 active job 只能尝试从队列移除，不能跨进程中止 handler。
   */
  cancel(jobId: string): Promise<boolean>;
  close(force?: boolean): Promise<void>;
}

export class TaskQueueTimeoutError extends Error {
  constructor(jobId: string, ms: number) {
    super(`任务 ${jobId} 超时（${ms}ms）`);
    this.name = 'TaskQueueTimeoutError';
  }
}

export class TaskQueueAbortedError extends Error {
  constructor(jobId: string) {
    super(`任务 ${jobId} 已取消`);
    this.name = 'TaskQueueAbortedError';
  }
}

export class TaskCanceledError extends Error {
  constructor(jobId: string) {
    super(`任务 ${jobId} 已取消`);
    this.name = 'TaskCanceledError';
  }
}

export function safeJobId(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 120);
}

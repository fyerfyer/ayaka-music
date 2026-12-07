/**
 * 任务队列注册表：统一 Redis 可用性探测与队列生命周期。
 * 首个队列连接失败后，本次进程内其余队列直接使用内联实现，避免每个模块都等一次 Redis timeout。
 */
import { getLogger } from '../logging.js';
import { BullTaskQueue } from './bull.js';
import { InlineTaskQueue } from './inline.js';
import type { TaskQueue, TaskQueueConnection, TaskQueueOptions } from './types.js';

const logger = getLogger('tasks');

export interface TaskQueueRegistryOptions extends TaskQueueConnection {
  startTimeoutMs: number;
}

export class TaskQueueRegistry {
  private readonly queues = new Set<TaskQueue<unknown, unknown>>();
  private redisDisabled = false;
  private readonly redisUrl: string;
  private readonly prefix: string;
  private readonly enabled: boolean;
  private readonly startTimeoutMs: number;

  constructor(options: TaskQueueRegistryOptions) {
    this.redisUrl = options.redisUrl;
    this.prefix = options.prefix ?? 'ayaka';
    this.enabled = options.enabled !== false;
    this.startTimeoutMs = Math.max(100, options.startTimeoutMs);
  }

  async open<TData, TResult>(
    options: TaskQueueOptions<TData, TResult>,
  ): Promise<TaskQueue<TData, TResult>> {
    if (this.enabled && !this.redisDisabled) {
      const queue = new BullTaskQueue<TData, TResult>({
        ...options,
        redisUrl: this.redisUrl,
        prefix: this.prefix,
        startTimeoutMs: options.startTimeoutMs ?? this.startTimeoutMs,
      });
      if (await queue.start()) {
        this.queues.add(queue as TaskQueue<unknown, unknown>);
        return queue;
      }
      this.redisDisabled = true;
      logger.warn({ queue: options.name }, 'Redis 不可用，后续任务队列使用进程内实现');
      await queue.close(true);
    }
    const inline = new InlineTaskQueue<TData, TResult>(options);
    await inline.start();
    this.queues.add(inline as TaskQueue<unknown, unknown>);
    return inline;
  }

  /** 当前进程是否仍使用 Redis 队列（用于 health）。 */
  get redisEnabled(): boolean {
    return this.enabled && !this.redisDisabled;
  }

  async closeAll(force = false): Promise<void> {
    await Promise.all([...this.queues].map((queue) => queue.close(force)));
    this.queues.clear();
  }
}

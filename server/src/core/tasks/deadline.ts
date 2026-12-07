/**
 * 任务 deadline：从「调用开始」计时，而不是从 work 真正开始执行计时。
 * BullMQ 的 queue.add 可能因为 Redis 卡住一直不返回，deadline 必须同时和 add 竞争。
 */
export interface Deadline {
  /** deadline 到达时 reject；可被多个 race 复用。 */
  readonly promise: Promise<never>;
  readonly ms: number;
  readonly expired: boolean;
  clear(): void;
}

export function createDeadline(ms: number, makeError: () => Error): Deadline {
  const total = Math.max(1, ms);
  let timer: NodeJS.Timeout | undefined;
  let expired = false;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(makeError());
    }, total);
  });
  // 调用方可能先完成并 clear；提前挂 catch 防止无人 await 时产生 unhandled rejection。
  promise.catch(() => undefined);
  return {
    promise,
    ms: total,
    get expired() {
      return expired;
    },
    clear() {
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** 让 work 与 deadline 竞争；返回时不会留下计时器。 */
export async function raceDeadline<T>(work: Promise<T>, deadline: Deadline): Promise<T> {
  try {
    return await Promise.race([work, deadline.promise]);
  } finally {
    deadline.clear();
  }
}

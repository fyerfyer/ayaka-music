/**
 * 总 deadline 内的扇出收敛：所有任务先并行启动，截止时返回已完成/已失败的快照。
 * 调用方负责给未完成的源标记 timeout；晚到的结果不会改变已返回的快照。
 */
export interface DeadlineTask<T> {
  key: string;
  promise: Promise<T>;
}

export interface DeadlineResult<T> {
  /** 截止时已完成的任务（返回的是副本，晚到任务不会改写它）。 */
  settled: Map<string, T>;
  /** 截止时已拒绝的任务；与 settled 分开，调用方才能区分“失败”和“未完成”。 */
  failed: Map<string, unknown>;
  /** 截止时仍未完成的任务 key。 */
  pending: string[];
}

export async function settleWithin<T>(
  tasks: DeadlineTask<T>[],
  timeoutMs: number,
): Promise<DeadlineResult<T>> {
  const results = new Map<string, T>();
  const failures = new Map<string, unknown>();
  if (tasks.length === 0) return { settled: results, failed: failures, pending: [] };

  const all = Promise.all(
    tasks.map(async (task) => {
      try {
        const value = await task.promise;
        results.set(task.key, value);
      } catch (err) {
        // 任务失败必须与“超时未完成”区分；这里记录错误而不是塞一个 undefined 值。
        failures.set(task.key, err);
      }
    }),
  );

  if (timeoutMs <= 0) {
    // 不等待任何任务；已经同步完成的结果仍可通过 settled 读到。
    await Promise.resolve();
  } else {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([all, timeout]);
    if (timer) clearTimeout(timer);
  }

  // 快照：晚到的任务继续写 results/failures，但不能再改变调用方看到的对象。
  const settled = new Map(results);
  const failed = new Map(failures);
  const pending = tasks
    .filter((task) => !settled.has(task.key) && !failed.has(task.key))
    .map((task) => task.key);
  return { settled, failed, pending };
}

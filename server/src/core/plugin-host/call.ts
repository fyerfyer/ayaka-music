/**
 * 单次插件调用的统一包装：超时、外部取消、异常归一、耗时记录。
 * 插件忽略 signal 时，Promise.race 仍会在 deadline 返回；晚到的结果被丢弃。
 */
import { errMessage } from '../errors.js';

export class PluginCallTimeoutError extends Error {
  constructor(platform: string, ms: number) {
    super(`插件 ${platform} 调用超时（${ms}ms）`);
  }
}

export type PluginCallResult<T> =
  | { status: 'ok'; result: T; ms: number }
  | { status: 'error' | 'timeout'; error: string; ms: number };

export interface PluginCallOptions {
  platform: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export async function callPluginWithTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  options: PluginCallOptions,
): Promise<PluginCallResult<T>> {
  const startedAt = Date.now();
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => {
    controller.abort(options.signal?.reason ?? new Error('调用已取消'));
  };
  if (options.signal?.aborted) controller.abort(options.signal.reason);
  else options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  if (controller.signal.aborted) {
    return {
      status: 'error',
      error: errMessage(controller.signal.reason ?? new Error('调用已取消')),
      ms: Date.now() - startedAt,
    };
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new PluginCallTimeoutError(options.platform, options.timeoutMs));
  }, Math.max(1, options.timeoutMs));

  const rejectedOnAbort = (): void => {
    const reason = controller.signal.reason;
    throw reason instanceof Error ? reason : new Error(errMessage(reason));
  };
  const aborted = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) {
      reject(
        controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new Error(errMessage(controller.signal.reason)),
      );
      return;
    }
    controller.signal.addEventListener('abort', () => {
      try {
        rejectedOnAbort();
      } catch (err) {
        reject(err);
      }
    }, { once: true });
  });

  try {
    const result = await Promise.race([fn(controller.signal), aborted]);
    return { status: 'ok', result, ms: Date.now() - startedAt };
  } catch (err) {
    return {
      status: timedOut ? 'timeout' : 'error',
      error: errMessage(err),
      ms: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

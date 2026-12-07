/**
 * Jev 判定公共层：统一并发、超时/取消、概率解析与缓存。
 *
 * 各业务 judge 只提供 state/questions 与结果解释；fail-open 语义保持不变。
 * 不在这里写业务阈值，避免把搜索/订阅的判定规则耦合到协议层。
 */
import type { JevAnswer, JevEvaluateResult, JevEvaluator, JevQuestion } from './jev.js';
import { getLogger } from '../logging.js';

const log = getLogger('llm-judge');

export const JUDGE_CONCURRENCY = 2;

/** 连续失败到阈值后短路一段时间：Jev 上游挂掉时不要再让每次搜索等满预算。 */
const JUDGE_FAILURE_THRESHOLD = 2;
const JUDGE_COOLDOWN_MS = 2 * 60_000;

let active = 0;
const waiters: Array<() => void> = [];
const circuits = new Map<string, { failures: number; openUntil: number }>();

function circuitOpen(key: string, now = Date.now()): boolean {
  const state = circuits.get(key);
  return state !== undefined && state.openUntil > now;
}

function recordJudgeSuccess(key: string): void {
  circuits.delete(key);
}

function recordJudgeFailure(key: string): void {
  const state = circuits.get(key) ?? { failures: 0, openUntil: 0 };
  state.failures += 1;
  if (state.failures >= JUDGE_FAILURE_THRESHOLD && state.openUntil <= Date.now()) {
    state.openUntil = Date.now() + JUDGE_COOLDOWN_MS;
    log.warn(
      { circuitKey: key, failures: state.failures, cooldownMs: JUDGE_COOLDOWN_MS },
      'Jev 连续失败，裁判进入冷却（期间 fail-open）',
    );
  }
  circuits.set(key, state);
}

/** 单测/诊断用：清空指定端点或全部端点的连续失败与冷却状态。 */
export function resetJudgeCircuit(key?: string): void {
  if (key === undefined) circuits.clear();
  else circuits.delete(key);
}

async function acquire(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason ?? new Error('judge 请求已取消');
  if (active < JUDGE_CONCURRENCY) {
    active += 1;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const wake = (): void => {
      active += 1;
      resolve();
    };
    waiters.push(wake);
    signal?.addEventListener(
      'abort',
      () => {
        const index = waiters.indexOf(wake);
        if (index >= 0) waiters.splice(index, 1);
        reject(signal.reason ?? new Error('judge 请求已取消'));
      },
      { once: true },
    );
  });
}

function release(): void {
  active = Math.max(0, active - 1);
  const next = waiters.shift();
  if (next) next();
}

/** 全局限制同时发往 Jev 的请求数；各业务模块不要直接调 jev.evaluate。 */
export async function evaluateJev(
  jev: JevEvaluator,
  state: string,
  questions: Record<string, JevQuestion>,
  options: { signal?: AbortSignal } = {},
): Promise<JevEvaluateResult> {
  const circuitKey = jev.circuitKey;
  if (circuitKey && circuitOpen(circuitKey)) {
    throw new Error('jev circuit open');
  }
  await acquire(options.signal);
  try {
    const result = await jev.evaluate(state, questions, options);
    if (circuitKey) recordJudgeSuccess(circuitKey);
    return result;
  } catch (err) {
    if (circuitKey) recordJudgeFailure(circuitKey);
    throw err;
  } finally {
    release();
  }
}

/** 预算到点/取消返回 null；调用方按 fail-open 处理。 */
export function evaluateWithin<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  budgetMs: number,
  onError?: (err: unknown) => void,
): Promise<T | null> {
  if (budgetMs <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const controller = new AbortController();
    const finish = (value: T | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      controller.abort();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), budgetMs);
    timer.unref?.();
    fn(controller.signal).then(
      (value) => finish(value),
      (err: unknown) => {
        if (settled) return;
        if (onError) onError(err);
        else log.warn({ err: err instanceof Error ? err.message : String(err), budgetMs }, 'judge 请求失败，fail-open');
        finish(null);
      },
    );
  });
}

export function probabilityOf(answer: JevAnswer | undefined): number {
  if (!answer) return 0;
  if ('probability' in answer && typeof answer.probability === 'number') {
    return answer.probability;
  }
  if ('score' in answer && typeof answer.score === 'number') return answer.score;
  return 0;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 通用判定缓存：key 必须包含 rubricVersion，改 prompt 后旧结果自然失效。 */
export class JudgeCache<T> {
  private readonly map = new Map<string, { value: T; at: number }>();

  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 2_000,
  ) {}

  private key(scope: string, key: string): string {
    return `${scope}\n${key}`;
  }

  get(scope: string, key: string): T | undefined {
    const cacheKey = this.key(scope, key);
    const hit = this.map.get(cacheKey);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.map.delete(cacheKey);
      return undefined;
    }
    return hit.value;
  }

  set(scope: string, key: string, value: T): void {
    this.map.set(this.key(scope, key), { value, at: this.now() });
    if (this.map.size > this.maxEntries) {
      const cutoff = this.now() - this.ttlMs;
      for (const [cacheKey, entry] of this.map) {
        if (entry.at < cutoff || this.map.size > this.maxEntries) this.map.delete(cacheKey);
      }
    }
  }

  get size(): number {
    return this.map.size;
  }
}

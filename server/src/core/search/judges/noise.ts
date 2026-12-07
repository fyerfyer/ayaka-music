/**
 * Jev 噪音裁判：对规则层过滤后的搜索结果做语义级 spoken-word 判定（有声书/广播剧/
 * 助眠/故事音频等），输出"是"的校准概率，阈值 0.5。
 *
 * 关键约束（实测）：
 * - 8 问/请求是稳定上限；多个块并行发送，避免串行把 30 条拖到 10s+；
 * - 总预算（默认 1.5s）到点即返回已完成的块，未完成块不阻塞搜索；
 * - 标题归一化后做 hash 缓存（TTL 10 分钟），跨查询复用判定结果；
 * - 任何失败都宽容放过（不剔），裁判层绝不影响搜索可用性。
 * 判定规则在本文件，请求封装见 core/llm/jev.ts。
 */
import { createHash } from 'node:crypto';
import type { JevAnswer, JevEvaluator } from '../../llm/jev.js';
import { evaluateJev, evaluateWithin } from '../../llm/judge.js';

export const JUDGE_THRESHOLD = 0.5;
export const DEFAULT_JUDGE_MAX_ITEMS = 16;
export const DEFAULT_JUDGE_BUDGET_MS = 1_500;
export const DEFAULT_JUDGE_CACHE_TTL_MS = 10 * 60 * 1000;

/** 8 问/请求上限的分块（纯函数）。 */
export function chunkIndices<T>(items: T[], size = 8): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 解析 answers 为 全局下标 → 概率（纯函数，非 boolean 回答忽略）。 */
export function parseAnswers(
  answers: Record<string, JevAnswer>,
  offset: number,
): Array<{ index: number; p: number }> {
  const out: Array<{ index: number; p: number }> = [];
  for (const [k, v] of Object.entries(answers)) {
    const local = Number(k.split('_')[1]);
    if (Number.isInteger(local) && 'probability' in v && typeof v.probability === 'number') {
      out.push({ index: offset + local - 1, p: v.probability });
    }
  }
  return out;
}

/** 标题归一化：NFKC + 小写 + 折叠空白，保证同一条目跨查询命中同一缓存键。 */
export function normalizeJudgeTitle(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** 标题 hash 缓存：只缓存 boolean 概率，失败/超时的块不写。 */
export class JudgeTitleCache {
  private readonly map = new Map<string, { p: number; at: number }>();

  constructor(
    private readonly ttlMs = DEFAULT_JUDGE_CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 2_000,
  ) {}

  private key(title: string): string {
    return createHash('sha1').update(normalizeJudgeTitle(title)).digest('hex');
  }

  get(title: string): number | undefined {
    const key = this.key(title);
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return hit.p;
  }

  set(title: string, p: number): void {
    this.map.set(this.key(title), { p, at: this.now() });
    if (this.map.size > this.maxEntries) {
      const cutoff = this.now() - this.ttlMs;
      for (const [key, value] of this.map) {
        if (value.at < cutoff || this.map.size > this.maxEntries) this.map.delete(key);
      }
    }
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

export interface JudgeOptions {
  /** 只判前 N 条（默认不限，由管理器传 top 16）。 */
  maxItems?: number;
  /** 总预算；到点返回已完成块。 */
  budgetMs?: number;
  cache?: JudgeTitleCache;
}

export interface JudgeResult {
  dropped: number[];
  /** 是否有块在预算内未完成（用于搜索响应标记/日志）。 */
  timedOut: boolean;
  /** 实际拿到判定结果的条目数（含缓存命中）。 */
  judged: number;
}

const INSTRUCTIONS =
  '条目 {i} 是否为"非音乐 spoken-word 内容"？仅以下算"是"：有声书/有声小说/广播剧/听书/助眠/哄睡/ASMR/' +
  '睡前晚安童话等故事音频/讲座课程/有声资讯。明确算"否"（必须保留）：一切歌曲——含影视原声、OST、插曲、翻唱、' +
  '纯乐器演奏乐曲、MV、歌单；教程类视频（学唱歌、动态鼓谱、五线谱教学）也按否处理。判断只依据条目名称本身。';

/**
 * 对条目做语义判定，返回应剔除的全局下标（p ≥ 阈值）。
 * 每个请求带全量 head 列表 state（只问本块）——实测缓解跨块判定漂移。
 */
export async function judgeNoise(
  titles: string[],
  query: string,
  jev: JevEvaluator,
  threshold = JUDGE_THRESHOLD,
  options: JudgeOptions = {},
): Promise<JudgeResult> {
  const maxItems = options.maxItems ?? titles.length;
  const head = titles.slice(0, Math.max(0, maxItems));
  const cache = options.cache;
  const dropped = new Set<number>();
  const pending: number[] = [];

  for (let i = 0; i < head.length; i += 1) {
    const cached = cache?.get(head[i]!);
    if (cached === undefined) {
      pending.push(i);
    } else if (cached >= threshold) {
      dropped.add(i);
    }
  }

  if (pending.length === 0) {
    return {
      dropped: [...dropped].sort((a, b) => a - b),
      timedOut: false,
      judged: head.length,
    };
  }

  const state = `用户正在音乐平台搜索「${query}」，结果列表（【频道】=播客频道）：\n` +
    head.map((t, i) => `${i + 1}. ${t}`).join('\n');
  const budgetMs = options.budgetMs ?? DEFAULT_JUDGE_BUDGET_MS;
  const chunks = chunkIndices(pending);
  let timedOut = false;
  let judged = head.length - pending.length;

  await Promise.all(
    chunks.map(async (chunk) => {
      const questions: Record<string, { type: 'boolean'; instructions: string }> = {};
      for (const idx of chunk) {
        questions[`item_${idx - chunk[0]! + 1}`] = {
          type: 'boolean',
          instructions: INSTRUCTIONS.replace('{i}', String(idx + 1)),
        };
      }
      const body = await evaluateWithin(
        (signal) => evaluateJev(jev, state, questions, { signal }),
        budgetMs,
      );
      if (!body) {
        timedOut = true;
        return;
      }
      for (const { index, p } of parseAnswers(body.answers, chunk[0]!)) {
        if (index < 0 || index >= head.length) continue;
        judged += 1;
        cache?.set(head[index]!, p);
        if (p >= threshold) dropped.add(index);
      }
    }),
  );

  return {
    dropped: [...dropped].sort((a, b) => a - b),
    timedOut,
    judged,
  };
}

/** 兼容旧调用：只返回应剔除的全局下标。 */
export async function judgeNoiseIndices(
  titles: string[],
  query: string,
  jev: JevEvaluator,
  threshold = JUDGE_THRESHOLD,
  options: JudgeOptions = {},
): Promise<number[]> {
  return (await judgeNoise(titles, query, jev, threshold, options)).dropped;
}

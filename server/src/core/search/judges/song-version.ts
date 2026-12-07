/**
 * 版本语义裁判（Jev，第二道）：规则层没识别出来的伴奏/纯音乐/器乐/教学/朗读等，
 * 用布尔判定再过滤一轮。只判规则保留后的 Top N，预算内返回，失败/超时一律放过。
 *
 * 硬约束：Jev 只有标题/艺术家文本，没有音频；它只能补语义线索，不能替代规则，
 * 也不能保证识别出“标题完全没写版本”的伴奏。
 */
import { createHash } from 'node:crypto';
import { chunkIndices, parseAnswers, type JudgeResult } from './noise.js';
import type { JevEvaluator, JevQuestion } from '../../llm/jev.js';
import { evaluateJev, evaluateWithin } from '../../llm/judge.js';

/** 问题问的是“是否为目标演唱版本”：概率低于该阈值才剔除。 */
export const SONG_VERSION_JUDGE_THRESHOLD = 0.5;
export const DEFAULT_SONG_VERSION_JUDGE_MAX_ITEMS = 12;
export const DEFAULT_SONG_VERSION_JUDGE_BUDGET_MS = 2_500;
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface SongVersionJudgeItem {
  title: string;
  artist: string;
  /** 规则层已识别的 flags，只用于展示/缓存，不参与 Jev 提问。 */
  flags?: string[];
}

export interface SongVersionJudgeOptions {
  maxItems?: number;
  budgetMs?: number;
  cache?: SongVersionJudgeCache;
}

/** query + 标题缓存：同一条目在不同查询下的“是否目标版本”结论可能不同。 */
export class SongVersionJudgeCache {
  private readonly map = new Map<string, { p: number; at: number }>();

  constructor(
    private readonly ttlMs = CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 2_000,
  ) {}

  private key(query: string, item: SongVersionJudgeItem): string {
    const raw = `${query.normalize('NFKC').toLowerCase()}|${item.title.normalize('NFKC').toLowerCase()}|${(item.artist ?? '').normalize('NFKC').toLowerCase()}`;
    return createHash('sha1').update(raw).digest('hex');
  }

  get(query: string, item: SongVersionJudgeItem): number | undefined {
    const key = this.key(query, item);
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return hit.p;
  }

  set(query: string, item: SongVersionJudgeItem, p: number): void {
    this.map.set(this.key(query, item), { p, at: this.now() });
    if (this.map.size > this.maxEntries) {
      const cutoff = this.now() - this.ttlMs;
      for (const [key, value] of this.map) {
        if (value.at < cutoff || this.map.size > this.maxEntries) this.map.delete(key);
      }
    }
  }
}

const INSTRUCTIONS =
  '条目 {i} 是否为用户真正想找的“歌曲演唱版本”？只有正式人声演唱（原曲或明确的翻唱）回答“是”；' +
  '伴奏、纯音乐、卡拉OK、钢琴/吉他/口琴等器乐改编、鼓谱/总谱/教学、朗读/有声书/播客朗读一律回答“否”。' +
  '只依据标题与艺术家字段判断；不确定时回答“是”（宁放过，不误杀）。';

/**
 * 返回应剔除的全局下标（p < 阈值：模型判断“不是目标演唱版本”）。
 * 与 noise judge 一样每块最多 8 问、并行发送；总预算到点返回已完成块。
 */
export async function judgeSongVersions(
  items: SongVersionJudgeItem[],
  query: string,
  jev: JevEvaluator,
  options: SongVersionJudgeOptions = {},
): Promise<JudgeResult> {
  const maxItems = options.maxItems ?? items.length;
  const head = items.slice(0, Math.max(0, maxItems));
  const cache = options.cache;
  const dropped = new Set<number>();
  const pending: number[] = [];

  for (let i = 0; i < head.length; i += 1) {
    const cached = cache?.get(query, head[i]!);
    if (cached === undefined) pending.push(i);
    else if (cached < SONG_VERSION_JUDGE_THRESHOLD) dropped.add(i);
  }

  if (pending.length === 0) {
    return {
      dropped: [...dropped].sort((a, b) => a - b),
      timedOut: false,
      judged: head.length,
    };
  }

  const state =
    `用户正在音乐平台搜索「${query}」，请判断以下结果是否为用户真正想找的歌曲演唱版本` +
    '（【频道】=播客频道）：\n' +
    head.map((item, index) => `${index + 1}. ${item.title} — ${item.artist}`).join('\n');
  const budgetMs = options.budgetMs ?? DEFAULT_SONG_VERSION_JUDGE_BUDGET_MS;
  const chunks = chunkIndices(pending);
  let timedOut = false;
  let judged = head.length - pending.length;

  await Promise.all(
    chunks.map(async (chunk) => {
      const questions: Record<string, JevQuestion> = {};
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
        cache?.set(query, head[index]!, p);
        if (p < SONG_VERSION_JUDGE_THRESHOLD) dropped.add(index);
      }
    }),
  );

  return {
    dropped: [...dropped].sort((a, b) => a - b),
    timedOut,
    judged,
  };
}

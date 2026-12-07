import type { JudgeMode } from '../types.js';

/**
 * 语义裁判接口：入口注入 settings 感知的闭包；搜索服务只按预算调用，
 * 失败/超时一律宽容放过。
 */
export interface NoiseJudge {
  mode(): JudgeMode;
  maxItems(): number;
  budgetMs(): number;
  judge(
    titles: string[],
    query: string,
    options: { budgetMs: number },
  ): Promise<{ dropped: number[]; timedOut: boolean }>;
}

export interface SongVersionJudge {
  mode(): JudgeMode;
  maxItems(): number;
  budgetMs(): number;
  judge(
    items: Array<{ title: string; artist: string; flags?: string[] }>,
    query: string,
    options: { budgetMs: number },
  ): Promise<{ dropped: number[]; timedOut: boolean; judged?: number }>;
}

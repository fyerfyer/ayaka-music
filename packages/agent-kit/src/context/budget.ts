/**
 * 上下文预算解析：
 * - 工作预算默认不再是一个固定的经济小上限：0=自动时按模型硬窗口预留 15%（至少 16k）作为压缩启动阈值，
 *   与 OpenCode 等 harness 的“接近窗口上限才压缩”一致；provider /models 探测失败时回退 128k；
 * - agent.context.budget_tokens 显式配置仍可覆盖为更低/更高的经济工作集（硬上限仍钳制）；
 * - window_tokens 覆盖硬窗口；模型硬上限为窗口的 85%，永远不放大工作预算。
 */
export const DEFAULT_WORKING_BUDGET_TOKENS = 128_000;
export const CONTEXT_RESERVE_RATIO = 0.15;
export const MIN_CONTEXT_RESERVE_TOKENS = 16_000;
export const COMPACT_TRIGGER_RATIO = 0.75;
export const HARD_WINDOW_RATIO = 0.85;
const MIN_BUDGET = 2_000;

export type ContextBudgetSource = 'setting-budget' | 'window-derived' | 'fallback';
export type ContextWindowSource = 'setting-window' | 'provider-window' | 'unknown';

export interface ContextBudgetInput {
  /** agent.context.budget_tokens；0/空 = 自动（窗口预留 15% / 至少 16k；未知窗口回退 128k）。 */
  configuredBudget?: number | null;
  /** agent.context.window_tokens；0/空 = 自动探测。 */
  configuredWindow?: number | null;
  /** provider /models 返回的上下文窗口（只作硬上限）。 */
  providerWindow?: number | null;
}

export interface ContextBudgetResult {
  workingBudget: number;
  triggerTokens: number;
  hardWindow: number | null;
  hardLimitTokens: number | null;
  source: ContextBudgetSource;
  windowSource: ContextWindowSource;
}

function positive(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

export function resolveContextBudget(input: ContextBudgetInput = {}): ContextBudgetResult {
  const configuredBudget = positive(input.configuredBudget);
  const configuredWindow = positive(input.configuredWindow);
  const providerWindow = positive(input.providerWindow);

  const hardWindow = configuredWindow ?? providerWindow ?? null;
  const windowSource: ContextWindowSource =
    configuredWindow !== null
      ? 'setting-window'
      : providerWindow !== null
        ? 'provider-window'
        : 'unknown';
  const hardLimitTokens =
    hardWindow !== null ? Math.floor(hardWindow * HARD_WINDOW_RATIO) : null;

  let workingBudget: number;
  let source: ContextBudgetSource;
  if (configuredBudget !== null) {
    workingBudget = configuredBudget;
    source = 'setting-budget';
  } else if (hardWindow !== null) {
    const reserve = Math.max(
      MIN_CONTEXT_RESERVE_TOKENS,
      Math.floor(hardWindow * CONTEXT_RESERVE_RATIO),
    );
    workingBudget = hardWindow - reserve;
    source = 'window-derived';
  } else {
    workingBudget = DEFAULT_WORKING_BUDGET_TOKENS;
    source = 'fallback';
  }
  workingBudget = Math.max(MIN_BUDGET, workingBudget);
  if (hardLimitTokens !== null) workingBudget = Math.min(workingBudget, hardLimitTokens);

  const triggerTokens = Math.min(
    Math.floor(workingBudget * COMPACT_TRIGGER_RATIO),
    hardLimitTokens ?? Number.POSITIVE_INFINITY,
  );

  return {
    workingBudget,
    triggerTokens,
    hardWindow,
    hardLimitTokens,
    source,
    windowSource,
  };
}

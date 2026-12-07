/**
 * 上下文预算解析：优先手动配置，其次 provider /models 元数据，最后回退默认值。
 * 这里的数字是“输入 token 预算”，不是估算；来源会随结果返回，便于日志/设置页展示。
 */
export const DEFAULT_CONTEXT_BUDGET_TOKENS = 24_000;
const MIN_BUDGET = 2_000;
/** 输入预算占模型上下文窗口的比例，给输出/工具 schema 留余量。 */
const WINDOW_BUDGET_RATIO = 0.75;

export type ContextBudgetSource =
  | 'setting-budget'
  | 'setting-window'
  | 'provider-window'
  | 'fallback';

export interface ContextBudgetInput {
  /** settings agent.context.budget_tokens；0/空=自动。 */
  configuredBudget?: number | null;
  /** settings agent.context.window_tokens；0/空=自动探测。 */
  configuredWindow?: number | null;
  /** provider /models 返回的上下文窗口。 */
  providerWindow?: number | null;
  fallback?: number;
}

export interface ContextBudgetResult {
  budget: number;
  source: ContextBudgetSource;
  window: number | null;
}

function positive(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

export function resolveContextBudget(input: ContextBudgetInput = {}): ContextBudgetResult {
  const direct = positive(input.configuredBudget);
  if (direct) {
    return { budget: Math.max(MIN_BUDGET, direct), source: 'setting-budget', window: null };
  }

  const configuredWindow = positive(input.configuredWindow);
  if (configuredWindow) {
    return {
      budget: Math.max(MIN_BUDGET, Math.floor(configuredWindow * WINDOW_BUDGET_RATIO)),
      source: 'setting-window',
      window: configuredWindow,
    };
  }

  const providerWindow = positive(input.providerWindow);
  if (providerWindow) {
    return {
      budget: Math.max(MIN_BUDGET, Math.floor(providerWindow * WINDOW_BUDGET_RATIO)),
      source: 'provider-window',
      window: providerWindow,
    };
  }

  return {
    budget: input.fallback ?? DEFAULT_CONTEXT_BUDGET_TOKENS,
    source: 'fallback',
    window: null,
  };
}

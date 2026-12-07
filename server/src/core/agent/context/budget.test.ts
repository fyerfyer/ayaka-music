import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONTEXT_BUDGET_TOKENS, resolveContextBudget } from './budget.js';

test('resolveContextBudget：显式 budget 优先', () => {
  const out = resolveContextBudget({
    configuredBudget: 50_000,
    configuredWindow: 128_000,
    providerWindow: 256_000,
  });
  assert.deepEqual(out, { budget: 50_000, source: 'setting-budget', window: null });
});

test('resolveContextBudget：手动窗口按 75% 转输入预算', () => {
  const out = resolveContextBudget({ configuredWindow: 128_000 });
  assert.equal(out.source, 'setting-window');
  assert.equal(out.window, 128_000);
  assert.equal(out.budget, 96_000);
});

test('resolveContextBudget：provider 窗口优先于 fallback', () => {
  const out = resolveContextBudget({ providerWindow: 32_000 });
  assert.equal(out.source, 'provider-window');
  assert.equal(out.budget, 24_000);
});

test('resolveContextBudget：全部缺失时回退默认值', () => {
  const out = resolveContextBudget();
  assert.equal(out.source, 'fallback');
  assert.equal(out.budget, DEFAULT_CONTEXT_BUDGET_TOKENS);
});

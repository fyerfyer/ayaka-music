import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_WORKING_BUDGET_TOKENS, resolveContextBudget } from './budget.js';

test('resolveContextBudget：provider 1M 窗口自动预算=预留 15%', () => {
  const out = resolveContextBudget({ providerWindow: 1_048_576 });
  assert.equal(out.workingBudget, 891_289);
  assert.equal(out.triggerTokens, 668_466);
  assert.equal(out.hardWindow, 1_048_576);
  assert.equal(out.hardLimitTokens, 891_289);
  assert.equal(out.source, 'window-derived');
  assert.equal(out.windowSource, 'provider-window');
});

test('resolveContextBudget：显式 budget/window 语义', () => {
  assert.equal(resolveContextBudget({ configuredBudget: 50_000 }).workingBudget, 50_000);
  const windowOnly = resolveContextBudget({ configuredWindow: 128_000 });
  assert.equal(windowOnly.workingBudget, 108_800);
  assert.equal(windowOnly.hardWindow, 128_000);
  assert.equal(windowOnly.windowSource, 'setting-window');
  const missing = resolveContextBudget();
  assert.equal(missing.workingBudget, DEFAULT_WORKING_BUDGET_TOKENS);
  assert.equal(missing.hardWindow, null);
});

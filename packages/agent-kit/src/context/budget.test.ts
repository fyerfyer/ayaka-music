import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WORKING_BUDGET_TOKENS,
  resolveContextBudget,
} from './budget.js';

test('resolveContextBudget：provider 1M 窗口自动预算 = 窗口预留 15%', () => {
  const out = resolveContextBudget({ providerWindow: 1_048_576 });
  assert.equal(out.workingBudget, 891_289);
  assert.equal(out.triggerTokens, 668_466);
  assert.equal(out.hardWindow, 1_048_576);
  assert.equal(out.hardLimitTokens, 891_289);
  assert.equal(out.source, 'window-derived');
  assert.equal(out.windowSource, 'provider-window');
});

test('resolveContextBudget：显式 budget 覆盖工作预算', () => {
  const out = resolveContextBudget({
    configuredBudget: 50_000,
    configuredWindow: 1_000_000,
    providerWindow: 2_000_000,
  });
  assert.equal(out.workingBudget, 50_000);
  assert.equal(out.triggerTokens, 37_500);
  assert.equal(out.hardWindow, 1_000_000);
  assert.equal(out.source, 'setting-budget');
  assert.equal(out.windowSource, 'setting-window');
});

test('resolveContextBudget：显式 window 不放大工作预算', () => {
  const out = resolveContextBudget({ configuredWindow: 128_000 });
  assert.equal(out.workingBudget, 108_800);
  assert.equal(out.hardWindow, 128_000);
  assert.equal(out.hardLimitTokens, 108_800);
  assert.equal(out.source, 'window-derived');
  assert.equal(out.windowSource, 'setting-window');
});

test('resolveContextBudget：工作预算超过硬上限时被钳制', () => {
  const out = resolveContextBudget({ configuredBudget: 200_000, providerWindow: 128_000 });
  assert.equal(out.hardLimitTokens, 108_800);
  assert.equal(out.workingBudget, 108_800);
  assert.equal(out.triggerTokens, 81_600);
});

test('resolveContextBudget：全部缺失时使用默认工作预算且无硬窗口', () => {
  const out = resolveContextBudget();
  assert.equal(out.workingBudget, DEFAULT_WORKING_BUDGET_TOKENS);
  assert.equal(out.triggerTokens, 96_000);
  assert.equal(out.hardWindow, null);
  assert.equal(out.hardLimitTokens, null);
  assert.equal(out.source, 'fallback');
  assert.equal(out.windowSource, 'unknown');
});

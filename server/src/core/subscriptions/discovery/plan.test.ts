import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDiscoveryPlan, detectCategory } from './plan.js';
import type { SubscriptionDiscoveryConfig } from '../types.js';

const config: SubscriptionDiscoveryConfig = {
  maxQueries: 8,
  maxAliases: 8,
  maxKeywords: 4,
  maxTags: 2,
  maxPreviews: 10,
  requestGapMs: 0,
  deadlineMs: 5_000,
  aliasLookup: true,
  aliasLookupTimeoutMs: 1_000,
  maxProviderAliases: 2,
  maxEpisodeSearches: 2,
  episodeLimit: 20,
  llm: {
    enabled: false,
    plannerTimeoutMs: 1_000,
    rankerTimeoutMs: 1_000,
    maxCandidates: 8,
    cacheTtlMs: 0,
  },
};

test('detectCategory：类别词全部剥掉后走 category，不再拿“日本女”当名字', () => {
  const result = detectCategory(['日本女唱见']);
  assert.equal(result.mode, 'category');
  assert.deepEqual(result.queries, []);
  assert.deepEqual(result.tags, ['utaite']);
  assert.ok(result.keywords.includes('歌ってみた'));
});

test('detectCategory：名字 + 类别词保留名字，同时补关键词', () => {
  const result = detectCategory(['Alpha 唱见']);
  assert.equal(result.mode, 'name');
  assert.deepEqual(result.queries, ['Alpha']);
  assert.deepEqual(result.tags, ['utaite']);
  assert.ok(result.keywords.includes('歌ってみた'));
});

test('detectCategory：普通名字不自动加标签/关键词', () => {
  const result = detectCategory(['示例艺人']);
  assert.equal(result.mode, 'name');
  assert.deepEqual(result.queries, ['示例艺人']);
  assert.deepEqual(result.tags, []);
  assert.deepEqual(result.keywords, []);
});

test('buildDiscoveryPlan：类别查询不跑 exact，关键词/标签受预算限制', () => {
  const plan = buildDiscoveryPlan(
    { queries: ['VTuber 女性'] },
    null,
    config,
  );
  assert.equal(plan.mode, 'category');
  assert.deepEqual(plan.exact, []);
  assert.deepEqual(plan.tags, ['vtuber']);
  assert.ok(plan.keywords.length > 0 && plan.keywords.length <= config.maxKeywords);
});

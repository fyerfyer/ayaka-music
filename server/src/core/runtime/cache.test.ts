import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTtlCache } from './cache.js';

test('createTtlCache：命中/过期/重设刷新', () => {
  let t = 1_000;
  const cache = createTtlCache<string>(100, { now: () => t });
  cache.set('a', 'va');
  assert.equal(cache.get('a'), 'va');
  t += 99;
  assert.equal(cache.get('a'), 'va', '未过期仍命中');
  t += 2;
  assert.equal(cache.get('a'), undefined, '过期后失效并剔除');
  assert.equal(cache.size, 0);
  cache.set('a', 'v2');
  t += 50;
  cache.set('a', 'v3'); // 重设刷新写入时刻
  t += 60;
  assert.equal(cache.get('a'), 'v3', '重设后重新计 TTL');
});

test('createTtlCache：超上限按插入序淘汰最旧', () => {
  const cache = createTtlCache<string>(60_000, { maxEntries: 2 });
  cache.set('a', '1');
  cache.set('b', '2');
  cache.set('c', '3');
  assert.equal(cache.size, 2);
  assert.equal(cache.get('a'), undefined, '最旧的 a 被淘汰');
  assert.equal(cache.get('b'), '2');
  assert.equal(cache.get('c'), '3');
});

test('createTtlCache：ttlMs=0 视为不过期（由调用方决定是否启用）', () => {
  let t = 0;
  const cache = createTtlCache<string>(0, { now: () => (t += 10_000) });
  cache.set('a', 'va');
  assert.equal(cache.get('a'), 'va');
});

test('createTtlCache：clear 清空', () => {
  const cache = createTtlCache<string>(60_000);
  cache.set('a', 'va');
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.get('a'), undefined);
});

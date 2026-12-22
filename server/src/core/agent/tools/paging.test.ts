import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slicePage, TtlLruCache } from './paging.js';

test('slicePage：按页切分并给出 hasMore/nextPage/total', () => {
  const items = Array.from({ length: 12 }, (_, i) => i);
  const p1 = slicePage(items, 1, 5);
  assert.deepEqual(p1, { items: [0, 1, 2, 3, 4], page: 1, pageSize: 5, hasMore: true, nextPage: 2, total: 12 });
  const p2 = slicePage(items, 2, 5);
  assert.deepEqual(p2, { items: [5, 6, 7, 8, 9], page: 2, pageSize: 5, hasMore: true, nextPage: 3, total: 12 });
  const p3 = slicePage(items, 3, 5);
  assert.deepEqual(p3, { items: [10, 11], page: 3, pageSize: 5, hasMore: false, total: 12 });
  assert.equal('nextPage' in p3, false);
});

test('slicePage：空列表与越界页返回空 items、hasMore=false，total 保留', () => {
  const empty = slicePage([], 1, 5);
  assert.deepEqual(empty, { items: [], page: 1, pageSize: 5, hasMore: false, total: 0 });

  const items = [1, 2, 3];
  const outOfRange = slicePage(items, 4, 5);
  assert.deepEqual(outOfRange, { items: [], page: 4, pageSize: 5, hasMore: false, total: 3 });
  assert.equal('nextPage' in outOfRange, false);
});

test('slicePage：非法 page/pageSize 安全落到 1', () => {
  assert.deepEqual(slicePage([1, 2, 3], 0, 2).items, [1, 2]);
  assert.equal(slicePage([1, 2, 3], 0, 2).page, 1);
});

test('TtlLruCache：TTL 过期后 get 返回 undefined，重新 set 可访问', () => {
  let now = 1_000;
  const cache = new TtlLruCache<string, number>({ ttlMs: 100, maxEntries: 10, now: () => now });
  cache.set('a', 1);
  now = 1_099;
  assert.equal(cache.get('a'), 1);
  now = 1_100;
  assert.equal(cache.get('a'), undefined);
  cache.set('a', 2);
  assert.equal(cache.get('a'), 2);
});

test('TtlLruCache：命中刷新 LRU，超出 maxEntries 淘汰最旧', () => {
  const cache = new TtlLruCache<string, number>({ ttlMs: 1_000, maxEntries: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  // 访问 a 使其成为最新，随后插入 c 应淘汰 b。
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
  // 覆盖已有 key 不应额外挤掉其他条目。
  cache.set('a', 10);
  assert.equal(cache.get('a'), 10);
  assert.equal(cache.get('c'), 3);
});

test('TtlLruCache：clear 清空所有条目', () => {
  const cache = new TtlLruCache<string, number>({ ttlMs: 1_000, maxEntries: 2 });
  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
  cache.clear();
  assert.equal(cache.get('a'), undefined);
});

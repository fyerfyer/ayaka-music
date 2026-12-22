import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slicePage } from './paging.js';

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
  assert.equal(slicePage([1, 2, 3], 1, Number.NaN).pageSize, 1);
});

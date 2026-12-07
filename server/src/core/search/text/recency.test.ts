import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSearchIntent, publishedAfterForRange, resolveTimeRange } from './recency.js';

const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);

test('detectSearchIntent：最新/最近 → latest + 近一年', () => {
  const intent = detectSearchIntent('最近的术曲翻唱', NOW);
  assert.equal(intent.sort, 'latest');
  assert.equal(intent.timeRange, 'year');
  assert.equal(intent.publishedAfter, publishedAfterForRange('year', NOW));
});

test('detectSearchIntent：显式年份优先，窗口为整年', () => {
  const intent = detectSearchIntent('2026年最新的术曲', NOW);
  assert.equal(intent.sort, 'latest');
  assert.equal(intent.publishedAfter, Math.floor(Date.UTC(2026, 0, 1) / 1000));
  assert.equal(intent.publishedBefore, Math.floor(Date.UTC(2027, 0, 1) / 1000));
});

test('detectSearchIntent：热门 → popular，不设时间窗', () => {
  const intent = detectSearchIntent('最近最火的 JPOP', NOW);
  // “最近”优先于“最火”：同时出现时按最新 + 一年窗处理。
  assert.equal(intent.sort, 'latest');
  assert.equal(detectSearchIntent('热门 JPOP', NOW).sort, 'popular');
  assert.equal(detectSearchIntent('热门 JPOP', NOW).publishedAfter, undefined);
});

test('detectSearchIntent：普通查询不触发时效', () => {
  assert.deepEqual(detectSearchIntent('Snow halation', NOW), {});
});

test('resolveTimeRange：week/month/year/all', () => {
  assert.equal(resolveTimeRange('week', NOW).publishedAfter, publishedAfterForRange('week', NOW));
  assert.equal(resolveTimeRange('all', NOW).publishedAfter, undefined);
});

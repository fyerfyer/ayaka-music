import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearRecentItems, findRecentItem, rememberItems } from './recent-results.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

function item(i: number, extra?: Record<string, unknown>): MusicItem {
  return { platform: 'p', id: String(i), title: `曲${i}`, artist: 'a', ...(extra ? { extra } : {}) };
}

test('rememberItems / findRecentItem：写入后可按 platform:id 取回完整条目', () => {
  clearRecentItems();
  rememberItems([item(1, { bvid: 'BV1' }), item(2)]);
  assert.deepEqual(findRecentItem('p', '1'), item(1, { bvid: 'BV1' }));
  assert.equal(findRecentItem('p', '2')?.title, '曲2');
  assert.equal(findRecentItem('p', '9'), null);
  assert.equal(findRecentItem('other', '1'), null);
});

test('rememberItems：同 key 覆盖（刷新插入序），超上限淘汰最旧', () => {
  clearRecentItems();
  const many = Array.from({ length: 2010 }, (_, i) => item(i));
  rememberItems(many);
  assert.equal(findRecentItem('p', '0'), null, '最旧被淘汰');
  assert.equal(findRecentItem('p', '9'), null, '2000 条之前的都被淘汰');
  assert.ok(findRecentItem('p', '2009'));

  rememberItems([item(2009, { bvid: 'BVX' })]);
  assert.deepEqual(findRecentItem('p', '2009')?.extra, { bvid: 'BVX' }, '重复写入覆盖且移到最新');
});

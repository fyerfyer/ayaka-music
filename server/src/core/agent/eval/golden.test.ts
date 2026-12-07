import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOLDEN_CASES } from './golden.js';

test('golden set：id 唯一', () => {
  const ids = new Set<string>();
  for (const item of GOLDEN_CASES) {
    assert.equal(ids.has(item.id), false, `重复 id: ${item.id}`);
    ids.add(item.id);
  }
});

test('golden set：覆盖搜索、季番与替代', () => {
  const categories = new Set(GOLDEN_CASES.map((item) => item.category));
  for (const category of ['lovelive', 'anime-band', 'vtuber', 'utaite', 'jpop', 'vocaloid', 'anime-season', 'alternative']) {
    assert.ok(categories.has(category as never), `缺少 category: ${category}`);
  }
});

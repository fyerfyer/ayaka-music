import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correctKnownName, uniqueQueries } from './query.js';

test('correctKnownName：只纠正高置信拉丁名字，重复候选不触发 tie', () => {
  assert.equal(correctKnownName('Alpho', ['Alpha', 'Alpha', 'Beta']), 'Alpha');
  assert.equal(correctKnownName('Alph', ['Alpha']), 'Alpha');
  assert.equal(correctKnownName('Ado', ['Ado']), null, '3 字名字不改');
  assert.equal(correctKnownName('Alpha', ['Alpha']), null, '完全一致不算纠正');
  assert.equal(correctKnownName('花譜', ['花譜']), null, 'CJK 不猜');
  assert.equal(correctKnownName('Alpho', ['Alpha', 'Beta']), 'Alpha');
});

test('uniqueQueries：按归一化值去重并限制数量', () => {
  assert.deepEqual(uniqueQueries(['Alpha', ' alpha ', 'Beta'], 5), ['Alpha', 'Beta']);
  assert.deepEqual(uniqueQueries(['A', 'B', 'C'], 2), ['A', 'B']);
});

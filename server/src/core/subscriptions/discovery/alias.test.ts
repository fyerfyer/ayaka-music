import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAliasQueries } from './alias.js';

test('pickAliasQueries：跳过与 query 相同的名字，平台别名优先', () => {
  const aliases = pickAliasQueries(
    'SampleGroup',
    [
      { name: 'SampleGroup', aliases: ['示例组合', 'ヒメヒナ'], source: '平台别名' },
      { name: 'サンプル歌手', aliases: ['SampleArtist'], source: '外部别名' },
    ],
    4,
  );
  assert.deepEqual(aliases.map((entry) => entry.query), [
    '示例组合',
    'ヒメヒナ',
    'サンプル歌手',
    'SampleArtist',
  ]);
  assert.equal(aliases[0]?.source, '平台别名');
});

test('pickAliasQueries：去掉未知值/过短别名并按预算截断', () => {
  const aliases = pickAliasQueries(
    'Alpha',
    [{ name: 'Alpha', aliases: ['[unknown]', 'x', 'ことは', 'Alpha'], source: '平台别名' }],
    2,
  );
  assert.deepEqual(aliases.map((entry) => entry.query), ['ことは']);
});

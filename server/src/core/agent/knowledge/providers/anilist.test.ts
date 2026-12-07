import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapAnilistMedia } from './anilist.js';

test('mapAnilistMedia：标题/别名/idMal/热度映射', () => {
  const items = mapAnilistMedia([
    {
      id: 130003,
      idMal: 47917,
      popularity: 123456,
      siteUrl: 'https://anilist.co/anime/130003',
      genres: ['Music', 'Comedy'],
      synonyms: ['Bocchi the Rock', '孤独摇滚'],
      title: { native: 'ぼっち・ざ・ろっく！', english: 'Bocchi the Rock!', romaji: 'Bocchi za Rokku!' },
    },
    {
      id: 1,
      title: { native: 'タイトル' },
    },
  ]);
  assert.equal(items.length, 2);
  assert.equal(items[0]?.id, 130003);
  assert.equal(items[0]?.idMal, 47917);
  assert.equal(items[0]?.title.ja, 'ぼっち・ざ・ろっく！');
  assert.ok(items[0]?.aliases.includes('孤独摇滚'));
  assert.deepEqual(items[0]?.genres, ['Music', 'Comedy']);
  assert.equal(items[1]?.idMal, undefined);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapUtaitedbArtists, mapUtaitedbSongs } from './utaitedb.js';

test('mapUtaitedbArtists：名称/多语言别名/类型/URL', () => {
  const items = mapUtaitedbArtists(
    {
      items: [
        {
          id: 23215,
          name: 'ヰ世界情緒',
          artistType: 'Utaite',
          names: [
            { language: 'Japanese', value: 'ヰ世界情緒' },
            { language: 'Romaji', value: 'Isekaijoucho' },
            { language: 'Unspecified', value: '이세계정서' },
          ],
        },
      ],
    },
    5,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0]?.name, 'ヰ世界情緒');
  assert.deepEqual(items[0]?.aliases, ['Isekaijoucho', '이세계정서']);
  assert.equal(items[0]?.type, 'Utaite');
  assert.ok(items[0]?.url?.includes('utaitedb.net'));
});

test('mapUtaitedbSongs：标题/artistString/年份/别名', () => {
  const items = mapUtaitedbSongs(
    {
      items: [
        {
          id: 1,
          name: 'カナリア',
          artistString: 'ヰ世界情緒',
          publishDate: '2020-01-01',
          names: [{ value: 'Canaria' }],
        },
      ],
    },
    5,
  );
  assert.deepEqual(items[0], {
    source: 'utaitedb',
    title: 'カナリア',
    artist: 'ヰ世界情緒',
    aliases: ['Canaria'],
    year: 2020,
    url: 'https://utaitedb.net/Song/Details/1',
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapMusicbrainzArtists } from './musicbrainz.js';

test('mapMusicbrainzArtists：别名、排序名、类型/国家/消歧义与 URL', () => {
  const items = mapMusicbrainzArtists(
    {
      artists: [
        {
          id: 'abc',
          name: 'LiSA',
          'sort-name': 'LiSA',
          type: 'Person',
          country: 'JP',
          disambiguation: 'Japanese pop/rock singer',
          score: 100,
          aliases: [{ name: '織部里沙' }, { name: 'lxixsxa' }, { name: 'LiSA' }],
        },
        { name: '' },
        { name: '[unknown]', score: 100 },
        { name: 'Low Score', score: 10 },
      ],
    },
    5,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0]?.name, 'LiSA');
  assert.deepEqual(items[0]?.aliases, ['織部里沙', 'lxixsxa']);
  assert.equal(items[0]?.type, 'Person');
  assert.equal(items[0]?.country, 'JP');
  assert.equal(items[0]?.mbid, 'abc');
  assert.equal(items[0]?.url, 'https://musicbrainz.org/artist/abc');
});

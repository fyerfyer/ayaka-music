import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapAnisongdbSearch, mapAnisongdbSeason } from './anisongdb.js';

test('mapAnisongdbSeason：按 MAL id 聚合动画，去重 OP/ED', () => {
  const songs = [
    {
      annId: 1,
      animeENName: 'Bocchi the Rock!',
      animeJPName: 'ぼっち・ざ・ろっく！',
      animeAltName: ['孤独摇滚'],
      linked_ids: { myanimelist: 47917, anilist: 130003 },
      songType: 'Opening 1',
      songName: '青春コンプレックス',
      songArtist: '結束バンド',
    },
    {
      annId: 1,
      animeENName: 'Bocchi the Rock!',
      animeJPName: 'ぼっち・ざ・ろっく！',
      animeAltName: ['孤独摇滚'],
      linked_ids: { myanimelist: 47917, anilist: 130003 },
      songType: 'Opening 1',
      songName: '青春コンプレックス',
      songArtist: '結束バンド',
    },
    {
      annId: 1,
      animeENName: 'Bocchi the Rock!',
      animeJPName: 'ぼっち・ざ・ろっく！',
      linked_ids: { myanimelist: 47917 },
      songType: 'Ending 1',
      songName: 'Distortion!!',
      songArtist: '結束バンド',
    },
    {
      annId: 2,
      animeENName: 'Some Show',
      animeJPName: 'サムショー',
      linked_ids: {},
      songType: 'Insert 1',
      songName: 'Insert Song',
      songArtist: 'Someone',
    },
  ];
  const anime = mapAnisongdbSeason(songs);
  assert.equal(anime.length, 1);
  assert.equal(anime[0]?.title.ja, 'ぼっち・ざ・ろっく！');
  assert.equal(anime[0]?.malId, 47917);
  assert.equal(anime[0]?.anilistId, 130003);
  assert.deepEqual(anime[0]?.themes.map((theme) => theme.type), ['opening', 'ending']);
});

test('mapAnisongdbSearch：按标题+艺人去重并限制条数', () => {
  const songs = [
    { annId: 1, songName: 'Snow halation', songArtist: "μ's", animeENName: 'Love Live!' },
    { annId: 1, songName: 'Snow halation', songArtist: "μ's", animeENName: 'Love Live!' },
    { annId: 2, songName: 'START:DASH!!', songArtist: "μ's", animeENName: 'Love Live!' },
  ];
  const hits = mapAnisongdbSearch(songs, 10);
  assert.equal(hits.length, 2);
  assert.equal(hits[0]?.title, 'Snow halation');
  assert.equal(hits[0]?.note, 'Love Live!');
  assert.equal(mapAnisongdbSearch(songs, 1).length, 1);
});

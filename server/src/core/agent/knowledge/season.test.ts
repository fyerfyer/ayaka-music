import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProviderAnimeHit, SeasonAnime } from './types.js';
import {
  currentSeason,
  mergeSeasonData,
  parseSeasonLabel,
  previousSeason,
  seasonAnimeFromAnilist,
  seasonLabel,
  seasonOrder,
} from './season.js';

test('季度工具：当前季/标签/解析/先后/上一季', () => {
  assert.deepEqual(currentSeason(new Date('2026-01-15T00:00:00Z')), { year: 2026, season: 'winter' });
  assert.deepEqual(currentSeason(new Date('2026-11-15T00:00:00Z')), { year: 2026, season: 'fall' });
  assert.equal(seasonLabel(2026, 'summer'), 'Summer 2026');
  assert.deepEqual(parseSeasonLabel('Fall 2025'), { year: 2025, season: 'fall' });
  assert.equal(parseSeasonLabel('bad'), null);
  assert.ok(seasonOrder('Fall 2025') > seasonOrder('Summer 2025'));
  assert.deepEqual(previousSeason(2025, 'winter'), { year: 2024, season: 'fall' });
  assert.deepEqual(previousSeason(2025, 'summer'), { year: 2025, season: 'spring' });
});

test('mergeSeasonData：按 MAL id 合并 AniList 热度并排序', () => {
  const anisong: SeasonAnime[] = [
    {
      title: { ja: '低热度番' },
      aliases: ['Low'],
      malId: 1,
      themes: [{ type: 'opening', title: 'Low OP', artist: 'A' }],
    },
    {
      title: { ja: '高热度番' },
      aliases: ['High'],
      malId: 2,
      themes: [{ type: 'ending', title: 'High ED', artist: 'B' }],
    },
  ];
  const anilist: ProviderAnimeHit[] = [
    {
      source: 'anilist',
      id: 100,
      idMal: 2,
      title: { ja: '高热度番', en: 'High' },
      aliases: ['High', '高热度番'],
      popularity: 999,
      genres: [],
    },
    {
      source: 'anilist',
      id: 200,
      idMal: 1,
      title: { ja: '低热度番', en: 'Low' },
      aliases: ['Low'],
      popularity: 10,
      genres: [],
    },
  ];
  const merged = mergeSeasonData(anisong, anilist, 10);
  assert.deepEqual(merged.map((item) => item.malId), [2, 1]);
  assert.equal(merged[0]?.anilistId, 100);
  assert.ok(merged[0]?.searchQueries.includes('High ED B'));
  assert.ok(merged[0]?.searchQueries.includes('高热度番 ED'));
});

test('seasonAnimeFromAnilist：拼装兜底结构', () => {
  const hit: ProviderAnimeHit = {
    source: 'anilist',
    id: 1,
    idMal: 2,
    title: { ja: 'テスト', en: 'Test' },
    aliases: ['Test'],
    popularity: 5,
    genres: ['Music'],
  };
  const anime = seasonAnimeFromAnilist(hit, [{ type: 'opening', title: 'OP', artist: 'Singer' }]);
  assert.equal(anime.themes.length, 1);
  assert.ok(anime.searchQueries.includes('OP Singer'));
  assert.ok(anime.searchQueries.includes('テスト OP'));
});

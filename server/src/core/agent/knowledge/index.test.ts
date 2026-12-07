import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KnowledgeService, type KnowledgeProviders } from './index.js';

function service(providers: Record<string, unknown>, external = true): KnowledgeService {
  return new KnowledgeService({
    external,
    providers: providers as KnowledgeProviders,
  });
}

test('external_search：显式 sources 并行查询，错误进 errors', async () => {
  const svc = service({
    musicbrainz: {
      searchArtists: async () => ({
        items: [{ source: 'musicbrainz', name: 'LiSA', aliases: ['織部里沙'], type: 'Person' }],
      }),
    },
    utaitedb: {
      searchArtists: async () => ({ items: [], error: 'utaitedb down' }),
    },
  });
  const result = await svc.externalSearch({
    mode: 'search',
    query: 'LiSA',
    sources: ['musicbrainz', 'utaitedb'],
    limit: 5,
  });
  assert.ok(result.matches?.some((match) => match.source === 'musicbrainz' && match.name === 'LiSA'));
  assert.equal(result.errors.utaitedb, 'utaitedb down');
  assert.match(result.notes ?? '', /collect_tracks/);
});

test('external_search：anilist 搜索返回动画条目', async () => {
  const svc = service({
    anilist: {
      searchAnime: async () => ({
        items: [
          {
            source: 'anilist',
            id: 1,
            idMal: 2,
            title: { ja: '葬送のフリーレン' },
            aliases: [],
            popularity: 100,
            genres: ['Adventure'],
          },
        ],
      }),
    },
  });
  const result = await svc.externalSearch({
    mode: 'search',
    query: 'Frieren',
    sources: ['anilist'],
    kind: 'anime',
    limit: 5,
  });
  assert.equal(result.matches?.[0]?.type, 'anime');
  assert.equal(result.matches?.[0]?.name, '葬送のフリーレン');
});

test('external_search：关闭外部查询时返回明确错误', async () => {
  const svc = service({}, false);
  const result = await svc.externalSearch({
    mode: 'search',
    query: 'LiSA',
    sources: ['musicbrainz'],
    limit: 5,
  });
  assert.match(result.errors.external ?? '', /外部查询未启用/);
});

test('external_search：season 模式返回 AnisongDB 主题 + AniList 热度，并做季度回退', async () => {
  const svc = service({
    anisongdb: {
      latestSeason: async () => 'Summer 2026',
      season: async () => ({
        items: [
          {
            title: { ja: 'ぼっち・ざ・ろっく！' },
            aliases: [],
            malId: 47917,
            themes: [{ type: 'opening', title: '青春コンプレックス', artist: '結束バンド' }],
          },
        ],
      }),
    },
    anilist: {
      season: async () => ({
        items: [
          {
            source: 'anilist',
            id: 130003,
            idMal: 47917,
            title: { ja: 'ぼっち・ざ・ろっく！' },
            aliases: [],
            popularity: 100,
            genres: [],
          },
        ],
      }),
    },
  });
  const result = await svc.externalSearch({
    mode: 'season',
    sources: ['anisongdb', 'anilist'],
    year: 2026,
    season: 'fall',
    types: ['opening'],
  });
  assert.equal(result.season?.requestedSeason, 'Fall 2026');
  assert.equal(result.season?.resolvedSeason, 'Summer 2026');
  assert.ok(result.season?.note?.includes('回退'));
  assert.equal(result.season?.anisongdb?.[0]?.themes.length, 1);
  assert.equal(result.season?.anilist?.[0]?.popularity, 100);
});

test('external_search：themes 模式取 MAL 主题', async () => {
  const svc = service({
    mal: {
      themes: async () => ({ items: [{ type: 'opening', title: 'OP', artist: 'Singer' }] }),
    },
  });
  const result = await svc.externalSearch({ mode: 'themes', malId: 47917 });
  assert.equal(result.themes?.[0]?.title, 'OP');
  assert.equal(result.sources[0], 'mal');
});

test('discoverSeason：AnisongDB 主源 + 当前季回退', async () => {
  const svc = service({
    anisongdb: {
      latestSeason: async () => 'Summer 2026',
      season: async () => ({
        items: [
          {
            title: { ja: 'ぼっち・ざ・ろっく！' },
            aliases: [],
            malId: 47917,
            themes: [{ type: 'opening', title: '青春コンプレックス', artist: '結束バンド' }],
          },
        ],
      }),
    },
    anilist: {
      season: async () => ({
        items: [
          {
            source: 'anilist',
            id: 130003,
            idMal: 47917,
            title: { ja: 'ぼっち・ざ・ろっく！' },
            aliases: [],
            popularity: 100,
            genres: [],
          },
        ],
      }),
    },
  });
  const result = await svc.discoverSeason({ year: 2026, season: 'fall' });
  assert.equal(result.requestedSeason, 'Fall 2026');
  assert.equal(result.resolvedSeason, 'Summer 2026');
  assert.equal(result.source, 'anisongdb');
  assert.equal(result.anime.length, 1);
  assert.ok(result.note?.includes('回退'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExternalSearchTool } from './external-search.js';
import type { ExternalSearchRequest, ExternalSearchResponse } from '../knowledge/types.js';

function tool(handler: (input: ExternalSearchRequest) => Promise<ExternalSearchResponse>) {
  return createExternalSearchTool({ knowledge: { externalSearch: handler } });
}

test('external_search：search 模式透传 sources/query/kind', async () => {
  let captured: ExternalSearchRequest | null = null;
  const instance = tool(async (input) => {
    captured = input;
    return {
      mode: 'search',
      query: 'LiSA',
      sources: ['musicbrainz'],
      matches: [
        {
          id: 'external/musicbrainz/lisa',
          type: 'artist',
          name: 'LiSA',
          aliases: ['織部里沙'],
          source: 'musicbrainz',
        },
      ],
      errors: {},
    };
  });
  const output = (await instance.execute(
    { mode: 'search', query: 'LiSA', sources: ['musicbrainz'], kind: 'artist', limit: 5 },
    { toolCallId: 't1' },
  )) as ExternalSearchResponse;
  assert.deepEqual(captured, {
    mode: 'search',
    query: 'LiSA',
    sources: ['musicbrainz'],
    kind: 'artist',
    limit: 5,
  });
  assert.equal(output.matches?.[0]?.name, 'LiSA');
  const model = instance.toModelOutput?.({
    input: { mode: 'search', sources: ['musicbrainz'], query: 'LiSA' },
    output,
  }) as { value: string };
  assert.match(model.value, /musicbrainz/);
  assert.match(model.value, /LiSA/);
});

test('external_search：season 模式透传 year/season/types', async () => {
  let captured: ExternalSearchRequest | null = null;
  const instance = tool(async (input) => {
    captured = input;
    return {
      mode: 'season',
      sources: ['anisongdb', 'anilist'],
      season: {
        requestedSeason: 'Fall 2026',
        resolvedSeason: 'Summer 2026',
        anisongdb: [
          {
            title: { ja: 'ぼっち・ざ・ろっく！' },
            aliases: [],
            themes: [{ type: 'opening', title: '青春コンプレックス', artist: '結束バンド' }],
          },
        ],
        anilist: [
          {
            source: 'anilist',
            id: 1,
            title: { ja: 'ぼっち・ざ・ろっく！' },
            aliases: [],
            popularity: 100,
            genres: [],
          },
        ],
        note: '回退',
      },
      errors: {},
    };
  });
  const output = (await instance.execute(
    {
      mode: 'season',
      sources: ['anisongdb', 'anilist'],
      year: 2026,
      season: 'fall',
      types: ['opening'],
      limit: 20,
    },
    { toolCallId: 't2' },
  )) as ExternalSearchResponse;
  assert.deepEqual(captured, {
    mode: 'season',
    sources: ['anisongdb', 'anilist'],
    year: 2026,
    season: 'fall',
    types: ['opening'],
    limit: 20,
  });
  const model = instance.toModelOutput?.({
    input: { mode: 'season', sources: ['anisongdb', 'anilist'] },
    output,
  }) as { value: string };
  assert.match(model.value, /AnisongDB/);
  assert.match(model.value, /青春コンプレックス/);
  assert.match(model.value, /AniList/);
});

test('external_search：themes 模式只接受 mal + malId', async () => {
  let captured: ExternalSearchRequest | null = null;
  const instance = tool(async (input) => {
    captured = input;
    return {
      mode: 'themes',
      sources: ['mal'],
      themes: [{ type: 'opening', title: 'OP', artist: 'Singer' }],
      errors: {},
    };
  });
  const output = (await instance.execute(
    { mode: 'themes', sources: ['mal'], malId: 47917 },
    { toolCallId: 't3' },
  )) as ExternalSearchResponse;
  assert.deepEqual(captured, { mode: 'themes', malId: 47917 });
  assert.equal(output.themes?.[0]?.title, 'OP');
  const model = instance.toModelOutput?.({
    input: { mode: 'themes', sources: ['mal'], malId: 47917 },
    output,
  }) as { value: string };
  assert.match(model.value, /OP/);
});

test('external_search：非法参数归一为 input 错误，不调用 provider', async () => {
  let called = false;
  const instance = tool(async () => {
    called = true;
    return { mode: 'search', sources: [], errors: {} };
  });
  const missingQuery = (await instance.execute(
    { mode: 'search', sources: ['musicbrainz'] },
    { toolCallId: 't4' },
  )) as ExternalSearchResponse;
  assert.match(missingQuery.errors.input ?? '', /query/);

  const seasonWithMal = (await instance.execute(
    { mode: 'season', sources: ['mal'] },
    { toolCallId: 't5' },
  )) as ExternalSearchResponse;
  assert.match(seasonWithMal.errors.input ?? '', /season/);

  const themesWithoutMal = (await instance.execute(
    { mode: 'themes', sources: ['anilist'], malId: 1 },
    { toolCallId: 't6' },
  )) as ExternalSearchResponse;
  assert.match(themesWithoutMal.errors.input ?? '', /themes/);
  assert.equal(called, false);
});

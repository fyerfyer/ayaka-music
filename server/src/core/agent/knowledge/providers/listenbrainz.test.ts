import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProviderArtistHit, ProviderResult } from '../types.js';
import { KnowledgeCache } from '../cache.js';
import type { MusicbrainzClient } from './musicbrainz.js';
import {
  createListenbrainzClient,
  mapListenbrainzSimilarArtists,
  splitArtistNames,
} from './listenbrainz.js';

test('splitArtistNames：拆多艺人，但不拆 MYTH & ROID', () => {
  assert.deepEqual(splitArtistNames('すりぃ/ねね'), ['すりぃ', 'ねね']);
  assert.deepEqual(splitArtistNames('Beta×Alpha'), ['Beta', 'Alpha']);
  assert.deepEqual(splitArtistNames('A feat. B'), ['A', 'B']);
  assert.deepEqual(splitArtistNames('MYTH & ROID'), ['MYTH & ROID']);
});

test('mapListenbrainzSimilarArtists：过滤空名/非正分，归一化 match', () => {
  const mapped = mapListenbrainzSimilarArtists(
    [
      { artist_mbid: 'a', name: 'DECO*27', score: 53, type: 'Person' },
      { artist_mbid: 'b', name: 'syudou', score: 43, comment: 'producer' },
      { artist_mbid: 'c', name: '', score: 99 },
      { artist_mbid: 'd', name: 'zero', score: 0 },
    ],
    5,
  );
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0]?.name, 'DECO*27');
  assert.equal(mapped[0]?.match, 1);
  assert.equal(mapped[1]?.match, 0.811);
  assert.equal(mapped[1]?.comment, 'producer');
});

function artist(name: string, mbid: string, extra: Partial<ProviderArtistHit> = {}): ProviderArtistHit {
  return { source: 'musicbrainz', name, mbid, aliases: [], score: 100, ...extra };
}

function fakeMusicbrainz(map: Record<string, ProviderArtistHit[]>): MusicbrainzClient {
  return {
    async searchArtists(query: string): Promise<ProviderResult<ProviderArtistHit>> {
      return { items: map[query] ?? [] };
    },
  };
}

test('createListenbrainzClient：MBID 解析、上下文消歧、邻居合并', async () => {
  const requested: string[] = [];
  const fetchImpl = async (url: string) => {
    requested.push(url);
    return new Response(
      JSON.stringify([
        { artist_mbid: 'x', name: 'DECO*27', score: 53, type: 'Person' },
        { artist_mbid: 'y', name: 'syudou', score: 43, type: 'Person' },
      ]),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const client = createListenbrainzClient({
    cache: new KnowledgeCache(null, 60_000),
    musicbrainz: fakeMusicbrainz({
      すりぃ: [artist('すりぃ', 'mbid-surii')],
      ねね: [
        artist('ねね', 'wrong-nene', { disambiguation: 'dōjin vocalist' }),
        artist('ねね', 'right-nene', { disambiguation: 'collaborated with すりぃ' }),
      ],
    }),
    fetchImpl,
  });
  const result = await client.similarArtists('すりぃ/ねね', 5);
  assert.deepEqual(
    result.seedArtists.map((seed) => [seed.name, seed.mbid]),
    [
      ['すりぃ', 'mbid-surii'],
      ['ねね', 'right-nene'],
    ],
  );
  assert.equal(result.artists[0]?.name, 'DECO*27');
  assert.equal(result.artists[0]?.from, 'すりぃ / ねね');
  assert.equal(requested.length, 2);
  assert.match(requested[0]!, /artist_mbids=mbid-surii/);
  assert.match(requested[1]!, /artist_mbids=right-nene/);
});

test('createListenbrainzClient：400 时切换算法，空结果不抛错', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: 'unknown dataset' }), { status: 400 });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const client = createListenbrainzClient({
    cache: new KnowledgeCache(null, 60_000),
    musicbrainz: fakeMusicbrainz({ A: [artist('A', 'mbid-a')] }),
    fetchImpl,
  });
  const result = await client.similarArtists('A', 5);
  assert.deepEqual(result.artists, []);
  assert.equal(result.seedArtists[0]?.mbid, 'mbid-a');
  assert.equal(calls, 2);
  assert.equal(result.errors.A, undefined);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LyricsIdentity } from '../match/index.js';
import { LrclibSource, type LrclibFetchResponse } from './lrclib.js';

const config = { enabled: true, baseUrl: 'https://lrclib.net', timeoutMs: 1000 };

const item: MusicItem = {
  platform: 'bilibili',
  id: 'BV1',
  title: 'アイドル',
  artist: 'YOASOBI',
  duration: 213,
};

const identity: LyricsIdentity = {
  titles: ['アイドル'],
  artists: ['YOASOBI'],
  confidence: 'high',
};

function record(partial: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1956170,
    trackName: 'アイドル',
    artistName: 'YOASOBI',
    albumName: 'アイドル',
    duration: 213,
    instrumental: false,
    syncedLyrics: '[00:01.00]無敵の笑顔で荒らすメディア',
    plainLyrics: '無敵の笑顔で荒らすメディア',
    ...partial,
  };
}

function fakeFetch(handler: (url: string) => { status?: number; body?: unknown }) {
  return async (url: string): Promise<LrclibFetchResponse> => {
    const { status = 200, body } = handler(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

test('LrclibSource：/api/get 精确命中并映射成统一候选', async () => {
  const source = new LrclibSource(
    () => config,
    fakeFetch((url) => {
      assert.match(url, /\/api\/get/);
      assert.match(url, /track_name=/);
      return { body: record() };
    }),
  );
  const candidates = await source.search(item, identity);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.provider, 'lrclib');
  assert.equal(candidates[0]!.title, 'アイドル');
  assert.deepEqual(candidates[0]!.artists, ['YOASOBI']);
  assert.equal(candidates[0]!.synced, true);
});

test('LrclibSource：/api/get 404 后走 search；纯文本候选保留', async () => {
  const source = new LrclibSource(
    () => config,
    fakeFetch((url) => {
      if (url.includes('/api/get')) return { status: 404 };
      return {
        body: [
          record({ syncedLyrics: null, plainLyrics: '無敵の笑顔で荒らすメディア', instrumental: false }),
        ],
      };
    }),
  );
  const candidates = await source.search(item, identity);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.synced, false);
  assert.equal(candidates[0]!.lrc, '無敵の笑顔で荒らすメディア');
});

test('LrclibSource：instrumental 跳过；网络错误上抛', async () => {
  const instrumental = new LrclibSource(
    () => config,
    fakeFetch(() => ({ body: record({ instrumental: true, syncedLyrics: null, plainLyrics: null }) })),
  );
  assert.deepEqual(await instrumental.search(item, identity), []);

  const failing = new LrclibSource(
    () => config,
    fakeFetch(() => ({ status: 503 })),
  );
  await assert.rejects(failing.search(item, identity), /LRCLIB HTTP 503/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LyricsIdentity } from '../match/index.js';
import { LrcApiSource, type LrcApiFetchResponse } from './lrcapi.js';

const config = { enabled: true, baseUrl: 'http://127.0.0.1:28883', auth: '', timeoutMs: 1000 };

const item: MusicItem = {
  platform: 'bilibili',
  id: 'BV1Aw4m1i7fU',
  title: '【original anime MV】III【hololive/示例艺人＆可波・卡娜埃露】',
  artist: '示例艺人Official',
  duration: 193,
  extra: { tags: ['サンプルアーティスト', 'Kobo Kanaeru'] },
};

const identity: LyricsIdentity = {
  titles: ['III', 'I I I'],
  artists: ['サンプルアーティスト', '示例艺人', 'Kobo Kanaeru'],
  confidence: 'high',
};

function fakeFetch(body: unknown, onCall?: (url: string, init?: RequestInit) => void) {
  return async (url: string, init?: RequestInit): Promise<LrcApiFetchResponse> => {
    onCall?.(url, init);
    return { ok: true, status: 200, json: async () => body };
  };
}

test('LrcApiSource：只信 LRC tags，不用查询回显当艺人', async () => {
  const source = new LrcApiSource(
    () => config,
    fakeFetch([
      {
        id: 'wrong',
        title: 'III',
        artist: 'サンプルアーティスト',
        lyrics: '[ti:III]\n[ar:Athletics]\n[00:01.00]I read your note',
      },
      {
        id: 'right',
        title: 'III',
        artist: 'サンプルアーティスト',
        lyrics: '[ti:I I I]\n[ar:サンプルアーティスト]\n[00:01.00]はーい 注目',
      },
    ]),
  );
  const candidates = await source.search(item, identity);
  assert.equal(candidates.length, 2);
  const wrong = candidates.find((candidate) => candidate.providerId === 'wrong');
  const right = candidates.find((candidate) => candidate.providerId === 'right');
  assert.deepEqual(wrong!.artists, ['Athletics']);
  assert.equal(wrong!.title, 'III');
  assert.deepEqual(right!.artists, ['サンプルアーティスト']);
  assert.equal(right!.title, 'I I I');
  assert.equal(right!.synced, true);
});

test('LrcApiSource：泛标题不生成 title-only 查询', async () => {
  const seen: string[] = [];
  const source = new LrcApiSource(
    () => config,
    fakeFetch([], (url) => seen.push(new URL(url).searchParams.get('artist') ?? '')),
  );
  await source.search(item, identity);
  assert.ok(seen.length > 0);
  assert.ok(seen.every((artist) => artist.length > 0));
});

test('LrcApiSource：未启用 / 没有 identity 返回空数组；auth 头可配置', async () => {
  const disabled = new LrcApiSource(() => ({ ...config, enabled: false }), fakeFetch([]));
  assert.deepEqual(await disabled.search(item, identity), []);
  const noIdentity = new LrcApiSource(() => config, fakeFetch([]));
  assert.deepEqual(await noIdentity.search(item, null), []);

  let auth = '';
  const source = new LrcApiSource(
    () => ({ ...config, auth: 'secret' }),
    fakeFetch([], (_url, init) => {
      auth = String((init?.headers as Record<string, string> | undefined)?.authorization ?? '');
    }),
  );
  await source.search(item, identity);
  assert.equal(auth, 'secret');
});

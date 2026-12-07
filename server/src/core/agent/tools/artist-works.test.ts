import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGetArtistWorksTool } from './artist-works.js';
import { ARTIST_WORKS_MAX_ITEMS } from './shared.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

function musicItem(i: number): MusicItem {
  return { platform: 'bilibili', id: String(i), title: `稿${i}`, artist: 'UP主' };
}

async function run(deps: Parameters<typeof createGetArtistWorksTool>[0], input: unknown) {
  const tool = createGetArtistWorksTool(deps) as unknown as {
    execute: (inputData: unknown) => Promise<unknown>;
  };
  return tool.execute(input);
}

test('get_artist_works：截断到上限并带 isEnd', async () => {
  const data = Array.from({ length: ARTIST_WORKS_MAX_ITEMS + 3 }, (_, i) => musicItem(i));
  const out = (await run(
    { getArtistWorks: async () => ({ isEnd: false, data }) },
    { platform: 'bilibili', id: '42', name: '某某', page: 1 },
  )) as { items: unknown[]; isEnd: boolean };
  assert.equal(out.items.length, ARTIST_WORKS_MAX_ITEMS);
  assert.equal(out.isEnd, false);
});

test('get_artist_works：插件抛错归一为 error 字段', async () => {
  const out = (await run(
    { getArtistWorks: async () => { throw new Error('未知音源插件: x'); } },
    { platform: 'x', id: '1', name: 'n', page: 1 },
  )) as { items: unknown[]; isEnd: boolean; error?: string };
  assert.deepEqual(out.items, []);
  assert.equal(out.isEnd, true);
  assert.equal(out.error, '未知音源插件: x');
});

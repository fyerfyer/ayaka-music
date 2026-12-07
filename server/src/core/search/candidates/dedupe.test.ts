import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoteUnplayable, dedupeWithPreference } from './dedupe.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

function item(
  platform: string,
  id: string,
  title: string,
  artist: string,
  playable?: boolean,
): MusicItem {
  return { platform, id, title, artist, ...(playable === undefined ? {} : { playable }) };
}

test('dedupeWithPreference：可播放优先于不可播放，保留更好的一条', () => {
  const out = dedupeWithPreference([
    item('bilibili', '1', 'Snow halation', 'μ\'s', false),
    item('netease-music', '2', 'Snow halation', 'μ\'s', true),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.platform, 'netease-music');
});

test('dedupeWithPreference：同为可播放时按来源优先级', () => {
  const out = dedupeWithPreference(
    [
      item('bilibili', '1', 'START:DASH!!', 'μ\'s', true),
      item('netease-music', '2', 'START:DASH!!', 'μ\'s', true),
    ],
    { sourcePriority: ['netease-music', 'bilibili'] },
  );
  assert.equal(out.length, 1);
  assert.equal(out[0]!.platform, 'netease-music');
});

test('dedupeWithPreference：同名不同歌手不误删', () => {
  const out = dedupeWithPreference([
    item('bilibili', '1', '群青', 'YOASOBI'),
    item('netease-music', '2', '群青', '某个唱见'),
  ]);
  assert.equal(out.length, 2);
});

test('dedupeWithPreference：全角/大小写/标点归一后去重', () => {
  const out = dedupeWithPreference([
    item('bilibili', '1', 'Ｓｎｏｗ　halation!', 'μ\'s'),
    item('netease-music', '2', 'snow halation', 'μ\'s'),
  ]);
  assert.equal(out.length, 1);
});

test('demoteUnplayable：不可播放稳定沉底，其余保持相对顺序', () => {
  const items = [
    item('a', '1', 'x', 'a', true),
    item('a', '2', 'y', 'a', false),
    item('a', '3', 'z', 'a'),
  ];
  assert.deepEqual(
    demoteUnplayable(items).map((i) => i.id),
    ['1', '3', '2'],
  );
});

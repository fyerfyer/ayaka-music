import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalWorkTitle,
  sameRecording,
  sameWork,
  workKey,
} from './work.js';

test('canonicalWorkTitle：去掉搬运/字幕/版本词，保留真正歌名', () => {
  assert.equal(canonicalWorkTitle('ヴァンパイア / ナナヲアカリ【歌ってみた】'), 'ヴァンパイア');
  assert.equal(canonicalWorkTitle('【Alpha】サンプル曲 covered by Alpha'), 'サンプル曲');
  assert.equal(canonicalWorkTitle('群青 (Official Video) [4K]'), '群青');
  assert.equal(canonicalWorkTitle('JEWEL SONG'), 'jewel song');
  assert.equal(
    canonicalWorkTitle('すりぃ(THREEE) feat.ねね「あんずの花(杏花)」MV'),
    'あんずの花',
  );
});

test('workKey：短标题带主艺人，避免不同歌误合并', () => {
  assert.equal(workKey({ title: '愛してる', artist: 'A' }), '愛してる|a');
  assert.equal(workKey({ title: 'ヴァンパイア 歌ってみた', artist: 'A' }), 'ヴァンパイア');
  assert.equal(workKey({ title: '愛してる', artist: 'B' }), '愛してる|b');
});

test('sameWork：跨平台/跨翻唱同歌，标题太短不模糊合并', () => {
  assert.equal(
    sameWork(
      { title: 'ヴァンパイア / A【歌ってみた】', artist: 'A' },
      { title: 'ヴァンパイア covered by B', artist: 'B' },
    ),
    true,
  );
  assert.equal(
    sameWork({ title: '愛してる', artist: 'A' }, { title: '愛してる', artist: 'B' }),
    false,
  );
  assert.equal(
    sameWork({ title: '夜に駆ける', artist: 'A' }, { title: '群青', artist: 'B' }),
    false,
  );
});

test('sameRecording：同作品同艺人+时长接近才算同一录音', () => {
  const base = { title: 'ヴァンパイア 歌ってみた', artist: 'Alpha', duration: 180, publishedAt: 1_700_000_000 };
  assert.equal(sameRecording(base, { ...base, title: 'ヴァンパイア covered by Alpha' }), true);
  assert.equal(sameRecording(base, { ...base, duration: 240 }), false);
  assert.equal(sameRecording(base, { ...base, artist: 'Beta' }), false);
  assert.equal(
    sameRecording(base, { ...base, publishedAt: 1_700_000_000 + 200 * 86_400 }, {
      publishedToleranceSec: 90 * 86_400,
    }),
    false,
  );
});

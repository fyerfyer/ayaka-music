import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { rankAlternatives } from './alternative.js';
import type { SourcePolicy } from '../../plugin-host/source-policy.js';

function item(partial: Partial<MusicItem> & Pick<MusicItem, 'platform' | 'id' | 'title' | 'artist'>): MusicItem {
  return { ...partial };
}

const policy: SourcePolicy = {
  'netease-podcast': { role: 'podcast', priority: 12, displayName: '网易云播客' },
  bilibili: { role: 'video', priority: 6, displayName: '哔哩哔哩' },
  'netease-music': { role: 'music', priority: 4, displayName: '网易云音乐' },
};

test('rankAlternatives：普通歌曲优先原曲/完整版，播客来源加分', async () => {
  const result = await rankAlternatives(
    [
      item({ platform: 'netease-music', id: '1', title: 'Snow halation', artist: "μ's", duration: 250 }),
      item({ platform: 'netease-podcast', id: '2', title: 'Snow halation 翻唱', artist: 'Someone', duration: 252 }),
      item({ platform: 'bilibili', id: '3', title: 'Snow halation (instrumental)', artist: "μ's", duration: 250 }),
    ],
    { title: 'Snow halation', artist: "μ's", duration: 250, preference: 'any', sourcePolicy: policy },
  );
  assert.equal(result.candidates[0]?.id, '1');
  assert.equal(result.candidates[0]?.verdict, 'exact');
  assert.ok(!result.candidates.some((candidate) => candidate.id === '3'));
});

test('rankAlternatives：术曲 cover 偏好提升翻唱，原曲只进 originals 不进 candidates', async () => {
  const result = await rankAlternatives(
    [
      item({ platform: 'netease-music', id: 'orig', title: 'ゴーストルール', artist: '初音ミク', duration: 220 }),
      item({ platform: 'bilibili', id: 'cover', title: 'ゴーストルール 歌ってみた', artist: '唱见', duration: 221 }),
    ],
    { title: 'ゴーストルール', artist: 'DECO*27', duration: 220, preference: 'cover', sourcePolicy: policy },
  );
  assert.equal(result.candidates[0]?.id, 'cover');
  assert.equal(result.candidates[0]?.verdict, 'cover');
  assert.ok(result.originals.some((original) => original.id === 'orig'));
  assert.ok(!result.candidates.some((candidate) => candidate.id === 'orig'));
});

test('rankAlternatives：不可播放原曲进入 originals，切片/伴奏被降权', async () => {
  const result = await rankAlternatives(
    [
      item({ platform: 'netease-music', id: 'vip', title: '唱', artist: 'Ado', playable: false, duration: 210 }),
      item({ platform: 'netease-podcast', id: 'pod', title: '唱', artist: 'Ado cover', duration: 211 }),
      item({ platform: 'bilibili', id: 'clip', title: '唱 切片 杂谈', artist: 'up', duration: 60 }),
      item({ platform: 'bilibili', id: 'inst', title: '唱 off vocal', artist: 'up', duration: 210 }),
    ],
    { title: '唱', artist: 'Ado', duration: 210, preference: 'any', sourcePolicy: policy },
  );
  assert.ok(result.originals.some((item) => item.id === 'vip'));
  assert.equal(result.candidates[0]?.id, 'pod');
  assert.ok(!result.candidates.some((candidate) => candidate.id === 'clip'));
  assert.ok(!result.candidates.some((candidate) => candidate.id === 'inst'));
});

test('rankAlternatives：强标题但不可播放的候选不得标成 cover/alternate', async () => {
  const result = await rankAlternatives(
    [
      item({ platform: 'netease-music', id: 'vip-cover', title: 'Snow halation 翻唱', artist: 'Someone', playable: false, duration: 250 }),
    ],
    { title: 'Snow halation', artist: "μ's", duration: 250, preference: 'any', sourcePolicy: policy },
  );
  assert.equal(result.candidates.length, 0);
  assert.ok(result.originals.some((item) => item.id === 'vip-cover'));
});

test('rankAlternatives：Love Live! 企划名不能当 Live 版本扣分', async () => {
  const result = await rankAlternatives(
    [
      item({ platform: 'bilibili', id: 'lovelive', title: 'Snow halation (from Love Live!)', artist: "μ's", duration: 250 }),
      item({ platform: 'bilibili', id: 'live', title: 'Snow halation (Live at Tokyo Dome)', artist: "μ's", duration: 250 }),
    ],
    { title: 'Snow halation', artist: "μ's", duration: 250, preference: 'any' },
  );
  assert.equal(result.candidates[0]?.id, 'lovelive');
  assert.ok(!result.candidates[0]?.reasons.some((reason) => reason.includes('Live')));
  assert.ok(result.candidates.some((candidate) => candidate.id === 'live' && candidate.reasons.some((reason) => reason.includes('Live'))));
});

test('rankAlternatives：播客标题里的「电台」不是切片信号', async () => {
  const result = await rankAlternatives(
    [
      item({
        platform: 'netease-podcast',
        id: 'pod',
        title: 'Snow halation｜第 12 集：深夜电台',
        artist: '某频道',
        type: 'podcast',
        duration: 250,
      }),
    ],
    { title: 'Snow halation', duration: 250, preference: 'any', sourcePolicy: policy },
  );
  assert.equal(result.candidates[0]?.id, 'pod');
  assert.ok(!result.candidates[0]?.reasons.some((reason) => reason.includes('切片')));
});

test('rankAlternatives：Piano Man / 播客频道名 Piano Radio 不误判器乐改编', async () => {
  const song = await rankAlternatives(
    [item({ platform: 'netease-music', id: 'piano-man', title: 'Piano Man', artist: 'Billy Joel' })],
    { title: 'Piano Man', artist: 'Billy Joel', preference: 'any' },
  );
  assert.equal(song.candidates[0]?.id, 'piano-man');
  assert.ok(!song.candidates[0]?.reasons.some((reason) => reason.includes('器乐')));

  const podcast = await rankAlternatives(
    [
      item({
        platform: 'netease-podcast',
        id: 'pod',
        title: 'Snow halation',
        artist: 'Piano Radio',
        type: 'podcast',
      }),
    ],
    { title: 'Snow halation', preference: 'any', sourcePolicy: policy },
  );
  assert.ok(!podcast.candidates[0]?.reasons.some((reason) => reason.includes('器乐')));
});

test('rankAlternatives：Bootleg 开头识别为 Remix，verdict 不能是 exact', async () => {
  const result = await rankAlternatives(
    [item({ platform: 'bilibili', id: 'bootleg', title: 'Bootleg Snow halation', artist: "μ's", duration: 250 })],
    { title: 'Snow halation', artist: "μ's", duration: 250, preference: 'any' },
  );
  assert.equal(result.candidates[0]?.id, 'bootleg');
  assert.notEqual(result.candidates[0]?.verdict, 'exact');
  assert.ok(result.candidates[0]?.reasons.some((reason) => reason.includes('Remix')));
});

test('rankAlternatives：来源加分来自 sourcePolicy，不写平台名', async () => {
  const result = await rankAlternatives(
    [
      item({ platform: 'bilibili', id: 'video', title: 'Snow halation', artist: 'up', duration: 250 }),
      item({ platform: 'netease-podcast', id: 'podcast', title: 'Snow halation', artist: 'channel', duration: 250 }),
    ],
    { title: 'Snow halation', duration: 250, preference: 'any', sourcePolicy: policy },
  );
  assert.equal(result.candidates[0]?.id, 'podcast');
  assert.ok(result.candidates[0]?.reasons.includes('播客来源'));
});

test('rankAlternatives：时长差异过大降分，limit 生效', async () => {
  const result = await rankAlternatives(
    [
      item({ platform: 'bilibili', id: 'long', title: 'Snow halation', artist: "μ's", duration: 600 }),
      item({ platform: 'bilibili', id: 'short', title: 'Snow halation', artist: "μ's", duration: 250 }),
    ],
    { title: 'Snow halation', duration: 250, preference: 'any', limit: 1 },
  );
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.id, 'short');
});

test('rankAlternatives：同名不同艺术家不能标成 exact', async () => {
  const result = await rankAlternatives(
    [item({ platform: 'p', id: 'other', title: 'Snow halation', artist: 'Different Singer', duration: 250 })],
    { title: 'Snow halation', artist: "μ's", duration: 250, preference: 'any' },
  );
  assert.equal(result.candidates[0]?.verdict, 'alternate');
  assert.notEqual(result.candidates[0]?.verdict, 'exact');
});

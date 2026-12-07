import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { AudioProfile } from '../../audio/types.js';
import { buildTrackProfile, canonicalizeTitle } from './similar.js';

function item(partial: Partial<MusicItem>): MusicItem {
  return {
    platform: 'bilibili',
    id: 'BV1',
    title: 'ヴァンパイア',
    artist: '96猫',
    ...partial,
  };
}

test('canonicalizeTitle：去搬运前缀/版本词，保留曲名', () => {
  assert.equal(
    canonicalizeTitle('【96猫 翻唱】ヴァンパイア / DECO*27 covered by 96猫'),
    'ヴァンパイア',
  );
  assert.equal(canonicalizeTitle('ラビットホール 歌ってみた'), 'ラビットホール');
  assert.equal(canonicalizeTitle('Snow halation'), 'snow halation');
  assert.equal(canonicalizeTitle('すりぃ feat.ねね「あんずの花(杏花)」MV'), 'あんずの花');
});

test('buildTrackProfile：平台标签 + 可播代理标签 + 合成音/人声识别', () => {
  const profile = buildTrackProfile({
    seed: item({ extra: { tags: ['日语翻唱', 'COVER'] } }),
    extraTags: ['vocaloid', 'j-pop', 'energetic', 'utaite'],
  });
  assert.deepEqual(profile.genres.sort(), ['j-pop', 'utaite', 'vocaloid'].sort());
  assert.ok(profile.moods.includes('energetic'));
  assert.equal(profile.vocal, 'human');
  assert.equal(profile.confidence, 'medium');
  assert.ok(profile.sources.includes('surrogate-tags'));
  assert.ok(profile.notes.some((note) => note.includes('可播版本')));
});

test('buildTrackProfile：标题里的初音/重音识别为合成音', () => {
  const profile = buildTrackProfile({
    seed: item({ title: 'ヴァンパイア / 初音ミク', artist: 'DECO*27' }),
  });
  assert.equal(profile.vocal, 'synthetic');
});

function audio(partial: Partial<AudioProfile> = {}): AudioProfile {
  return {
    version: 1,
    modelVersion: 'discogs-effnet-bsdynamic-1',
    clipSeconds: 180,
    bpm: 149,
    bpmConfidence: 0.9,
    danceability: 0.95,
    loudness: 3000,
    dynamicComplexity: 2.5,
    onsetRate: 5,
    key: 'A',
    scale: 'minor',
    keyStrength: 0.6,
    genres: [{ label: 'Electronic---Eurobeat', probability: 0.4 }],
    styleTags: ['eurobeat', 'j-pop', 'happy-hardcore'],
    moods: ['energetic', 'party'],
    elapsedMs: 5000,
    ...partial,
  };
}

test('buildTrackProfile：音频画像进入 genres/moods/source/audio', () => {
  const profile = buildTrackProfile({
    seed: item({ title: 'マジェスティック・サディスティック', artist: 'Eye' }),
    audio: audio(),
  });
  assert.equal(profile.source, 'audio');
  assert.ok(profile.genres.includes('eurobeat'));
  assert.ok(profile.moods.includes('party'));
  assert.equal(profile.audio?.bpm, 149);
  assert.ok(profile.notes.some((note) => note.includes('BPM 149')));
});

test('buildTrackProfile：official 不被误判为合成音；AI Cover 按翻唱处理', () => {
  const official = buildTrackProfile({
    seed: item({
      title: 'アルビレオ _ Covered by 獅子神レオナ',
      artist: '狮子神蕾欧娜_official',
    }),
  });
  assert.notEqual(official.vocal, 'synthetic');
  assert.equal(official.aiCover, undefined);

  const ai = buildTrackProfile({
    seed: item({
      title: 'crossing field｜女性ボーカル Ver.｜AI Cover',
      artist: 'uploader',
    }),
  });
  assert.equal(ai.vocal, 'human');
  assert.equal(ai.aiCover, true);
  assert.ok(ai.notes.some((note) => note.includes('AI 翻唱')));
});

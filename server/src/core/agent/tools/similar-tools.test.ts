import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { AudioProfileService } from '../../audio/index.js';
import type { AudioProfileRecord } from '../../audio/index.js';
import type { SearchAllResponse } from '../../search/types.js';
import { createAnalyzeTrackTool, pickAudioSurrogate } from './similar-tools.js';

const seed: MusicItem = {
  platform: 'netease-music',
  id: '1840866984',
  title: 'あんずの花',
  artist: 'すりぃ/ねね',
  duration: 239,
  playable: false,
};

const surrogate: MusicItem = {
  platform: 'bilibili',
  id: 'BV1eLWGzPEz5',
  title: 'すりぃ(THREEE) feat.ねね「あんずの花(杏花)」MV',
  artist: 'すりぃ_THREEE',
  duration: 241,
  extra: { tags: ['原创', '音乐', 'VOCALOID'] },
};

function response(items: MusicItem[], query = 'x'): SearchAllResponse {
  return {
    query,
    page: 1,
    type: 'music',
    head: items,
    merged: items,
    music: items,
    containers: [],
    sourceCounts: { bilibili: items.length },
    availableCount: items.length,
    totalCount: items.length,
    deadlineExceeded: false,
    judgeTimedOut: false,
    songVersionJudgeTimedOut: false,
    filteredCount: 0,
    versionFilteredCount: 0,
    searchMs: 1,
    sources: [{ platform: 'bilibili', status: 'ok', items, ms: 1, isEnd: true }],
  };
}

function audioRecord(item: MusicItem): AudioProfileRecord {
  return {
    platform: item.platform,
    id: item.id,
    profile: {
      version: 1,
      modelVersion: 'discogs-effnet',
      clipSeconds: 180,
      bpm: 132,
      bpmConfidence: 0.8,
      danceability: 0.8,
      loudness: 2000,
      dynamicComplexity: 2,
      onsetRate: 4,
      key: 'C',
      scale: 'minor',
      keyStrength: 0.5,
      genres: [{ label: 'Pop---Japanese', probability: 0.5 }],
      styleTags: ['j-pop', 'city-pop', 'electronic'],
      moods: ['dreamy'],
      elapsedMs: 3000,
    },
    audioHash: null,
    modelVersion: 'discogs-effnet',
    clipSeconds: 180,
    analyzedAt: '2026-12-04T00:00:00Z',
  };
}

test('pickAudioSurrogate：跳过短翻唱/伴奏/VIP，优先同曲原版', () => {
  const shortCover: MusicItem = {
    platform: 'netease-music',
    id: 'short',
    title: 'あんずの花',
    artist: '弦花',
    duration: 91,
  };
  const cover: MusicItem = {
    platform: 'bilibili',
    id: 'cover',
    title: '【紫音】あんずの花 歌ってみた',
    artist: '紫音',
    duration: 241,
  };
  const instrumental: MusicItem = {
    platform: 'bilibili',
    id: 'inst',
    title: 'あんずの花 伴奏',
    artist: 'x',
    duration: 239,
  };
  const vip: MusicItem = { ...surrogate, id: 'vip', platform: 'netease-music', playable: false };
  const picked = pickAudioSurrogate(seed, [shortCover, instrumental, vip, cover, surrogate]);
  assert.equal(picked?.item.id, 'BV1eLWGzPEz5');
  assert.equal(picked?.relation, 'exact');
  assert.ok(picked?.reasons.includes('时长接近'));
});

test('analyze_track：VIP 种子从 recent-results 找同曲代理，不重复搜索', async () => {
  let searches = 0;
  const audio = {
    enabled: () => true,
    get: () => null,
    ensure: async (item: MusicItem) => {
      if (item.platform === seed.platform && item.id === seed.id) {
        throw new Error('解析音频流失败');
      }
      return audioRecord(item);
    },
  } as unknown as AudioProfileService;
  let recent: MusicItem[] = [seed, surrogate];
  const tool = createAnalyzeTrackTool({
    searchAll: async (query) => {
      searches += 1;
      return response([], query);
    },
    audio,
    resolveItem: (platform, id) => (platform === seed.platform && id === seed.id ? seed : null),
    recentItems: () => recent,
    hasLocalAudio: () => false,
  });
  const output = (await tool.execute(
    { platform: seed.platform, id: seed.id },
    { toolCallId: 'surrogate1' },
  )) as {
    audioFrom?: { id: string; relation: string };
    profile?: { confidence: string; audio?: { styleTags: string[] }; notes: string[] };
  };
  assert.equal(searches, 0, 'recent-results 命中时不应再搜');
  assert.equal(output.audioFrom?.id, 'BV1eLWGzPEz5');
  assert.equal(output.audioFrom?.relation, 'exact');
  assert.ok(output.profile?.audio?.styleTags.includes('city-pop'));
  assert.ok(output.profile?.notes.some((note) => note.includes('音频画像来自')));
});

test('analyze_track：无音频时降级为元数据画像并标注低置信度', async () => {
  const tool = createAnalyzeTrackTool({
    searchAll: async (query) => response([], query),
    resolveItem: (platform, id) => (platform === seed.platform && id === seed.id ? seed : null),
    recentItems: () => [seed],
    hasLocalAudio: () => false,
  });
  const output = (await tool.execute(
    { platform: seed.platform, id: seed.id },
    { toolCallId: 'noaudio' },
  )) as { profile?: { confidence: string; notes: string[] } };
  assert.equal(output.profile?.confidence, 'low');
  assert.ok(output.profile?.notes.some((note) => note.includes('音频曲风分析未启用')));
});

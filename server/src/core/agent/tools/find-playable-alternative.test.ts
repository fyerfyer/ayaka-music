import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse } from '../../search/types.js';
import { createFindPlayableAlternativeTool } from './find-playable-alternative.js';

function response(
  type: 'music' | 'podcast',
  merged: MusicItem[],
): SearchAllResponse {
  return {
    query: 'q',
    page: 1,
    type,
    head: merged,
    merged,
    music: merged,
    containers: [],
    sourceCounts: {},
    availableCount: merged.length,
    totalCount: merged.length,
    deadlineExceeded: false,
    judgeTimedOut: false,
    songVersionJudgeTimedOut: false,
    filteredCount: 0,
    versionFilteredCount: 0,
    searchMs: 0,
    sources: [],
  };
}

function item(partial: Partial<MusicItem> & Pick<MusicItem, 'platform' | 'id' | 'title' | 'artist'>): MusicItem {
  return { ...partial };
}

const sourcePolicy = {
  'netease-music': { role: 'music' as const, priority: 4, displayName: '网易云音乐' },
  'netease-podcast': { role: 'podcast' as const, priority: 12, displayName: '网易云播客' },
  bilibili: { role: 'video' as const, priority: 6, displayName: '哔哩哔哩' },
};

test('find_playable_alternative：cover 偏好返回翻唱并列出原曲', async () => {
  const tool = createFindPlayableAlternativeTool({
    vocaloidCoverOnly: true,
    sourcePolicy,
    searchAll: async (_query, _page, type) => {
      if (type === 'podcast') return response('podcast', []);
      return response('music', [
        item({ platform: 'netease-music', id: 'orig', title: 'ゴーストルール', artist: '初音ミク', duration: 220 }),
        item({ platform: 'bilibili', id: 'cover', title: 'ゴーストルール 歌ってみた', artist: '唱见', duration: 221 }),
      ]);
    },
  });
  const output = (await tool.execute(
    { title: 'ゴーストルール', artist: 'DECO*27', duration: 220, preference: 'cover', limit: 10 },
    { toolCallId: 't1' },
  )) as {
    preference: string;
    candidates: Array<{ id: string; verdict: string }>;
    originals: Array<{ id: string }>;
  };
  assert.equal(output.preference, 'cover');
  assert.equal(output.candidates[0]?.id, 'cover');
  assert.equal(output.candidates[0]?.verdict, 'cover');
  assert.ok(output.originals.some((original) => original.id === 'orig'));
});

test('find_playable_alternative：搜索异常归一为 errors + notes', async () => {
  const tool = createFindPlayableAlternativeTool({
    searchAll: async () => {
      throw new Error('search boom');
    },
  });
  const output = (await tool.execute(
    { title: 'x', limit: 5 },
    { toolCallId: 't2' },
  )) as { errors: Record<string, string>; notes?: string };
  assert.equal(output.errors.search, 'search boom');
  assert.ok(output.notes?.includes('检索失败'));
});

test('find_playable_alternative：全局术曲偏好下，显式 preference=any 仍强制 cover', async () => {
  const tool = createFindPlayableAlternativeTool({
    vocaloidCoverOnly: true,
    sourcePolicy,
    searchAll: async (_query, _page, type) => {
      if (type === 'podcast') return response('podcast', []);
      return response('music', [
        item({ platform: 'netease-music', id: 'orig', title: 'ゴーストルール', artist: '初音ミク', duration: 220 }),
        item({ platform: 'bilibili', id: 'cover', title: 'ゴーストルール 歌ってみた', artist: '唱见', duration: 221 }),
      ]);
    },
  });
  const output = (await tool.execute(
    { title: 'ゴーストルール', artist: '初音ミク', preference: 'any', limit: 10 },
    { toolCallId: 't3' },
  )) as { preference: string; candidates: Array<{ id: string; verdict: string }> };
  assert.equal(output.preference, 'cover');
  assert.equal(output.candidates[0]?.id, 'cover');
});

test('find_playable_alternative：播客「第 N 集」不会被听书过滤误杀', async () => {
  const tool = createFindPlayableAlternativeTool({
    sourcePolicy,
    searchAll: async (_query, _page, type) => {
      if (type === 'podcast') {
        return response('podcast', [
          item({
            platform: 'netease-podcast',
            id: 'pod',
            title: 'Snow halation｜第 12 集：深夜电台',
            artist: '某频道',
            type: 'podcast',
            duration: 250,
          }),
        ]);
      }
      return response('music', []);
    },
  });
  const output = (await tool.execute(
    { title: 'Snow halation', duration: 250, limit: 10 },
    { toolCallId: 't4' },
  )) as { candidates: Array<{ id: string; verdict: string }> };
  assert.equal(output.candidates[0]?.id, 'pod');
});

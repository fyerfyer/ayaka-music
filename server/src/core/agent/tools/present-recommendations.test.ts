import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { createPresentRecommendationsTool } from './present-recommendations.js';

const vip: MusicItem = {
  platform: 'netease-music',
  id: 'vip',
  title: 'Snow halation',
  artist: "μ's",
  playable: false,
};
const playable: MusicItem = {
  platform: 'bilibili',
  id: 'bv',
  title: 'Snow halation',
  artist: "μ's",
};

test('present_recommendations：移除未还原条目，并以服务端 playable 警告 VIP 组', async () => {
  const tool = createPresentRecommendationsTool({
    resolveItem: (platform, id) => {
      if (platform === 'netease-music' && id === 'vip') return vip;
      if (platform === 'bilibili' && id === 'bv') return playable;
      return null;
    },
  });
  const output = (await tool.execute(
    {
      intro: '测试',
      groups: [
        {
          title: '可直接播放',
          items: [
            { platform: 'netease-music', id: 'vip', title: 'Snow halation', artist: "μ's" },
            { platform: 'netease-music', id: 'missing', title: '不存在', artist: 'x' },
            { platform: 'bilibili', id: 'bv', title: 'Snow halation', artist: "μ's" },
          ],
        },
      ],
    },
    { toolCallId: 'present1' },
  )) as {
    groups: Array<{ items: Array<{ id: string; playable?: boolean }> }>;
    warnings?: string[];
  };
  assert.deepEqual(output.groups[0]?.items.map((item) => item.id), ['vip', 'bv']);
  assert.equal(output.groups[0]?.items[0]?.playable, false);
  assert.ok(output.warnings?.some((warning) => warning.includes('无法从服务端索引还原')));
  assert.ok(output.warnings?.some((warning) => warning.includes('不能称为可直接播放')));
});

test('present_recommendations：支持最多 20 组，超过 20 组被 schema 拒绝', () => {
  const tool = createPresentRecommendationsTool();
  const groups = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      title: `作品 ${i + 1}`,
      items: [{ platform: 'bilibili', id: `BV${i + 1}`, title: `曲 ${i + 1}`, artist: 'x' }],
    }));
  assert.equal(tool.inputSchema.safeParse({ groups: groups(12) }).success, true);
  assert.equal(tool.inputSchema.safeParse({ groups: groups(20) }).success, true);
  assert.equal(tool.inputSchema.safeParse({ groups: groups(21) }).success, false);
});


test('present_recommendations：12 组实际执行后保留完整分组', async () => {
  const tool = createPresentRecommendationsTool({
    resolveItem: (platform, id) => ({
      platform,
      id,
      title: `曲 ${id}`,
      artist: 'x',
    }),
  });
  const groups = Array.from({ length: 12 }, (_, i) => ({
    title: `作品 ${i + 1}`,
    items: [{ platform: 'bilibili', id: `BV${i + 1}`, title: `曲 ${i + 1}`, artist: 'x' }],
  }));
  const output = (await tool.execute(
    { groups },
    { toolCallId: 'present12' },
  )) as { groups: Array<{ items: Array<{ id: string }> }> };
  assert.equal(output.groups.length, 12);
  assert.equal(output.groups.reduce((sum, group) => sum + group.items.length, 0), 12);
});

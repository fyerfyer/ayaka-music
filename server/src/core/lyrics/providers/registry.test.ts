import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { PluginManager } from '../../plugin-host/index.js';
import type { LlmChat } from '../../llm/gateway.js';
import type { SearchService } from '../../search/sources/service.js';
import { LyricsSourceRegistry } from './registry.js';

const item: MusicItem = {
  platform: 'demo',
  id: 'track-1',
  title: '夜に駆ける',
  artist: '歌手',
  duration: 240,
};

test('registry：plan 为 null 时 attempts 保留 plan 失败（服务端据此不写负缓存）', async () => {
  const registry = new LyricsSourceRegistry({
    manager: {
      getLyric: async () => ({}),
    } as unknown as Pick<PluginManager, 'getLyric'>,
    search: {
      search: async () => {
        throw new Error('不应进入外部搜索');
      },
      lyricsPlatforms: () => [],
    } as unknown as Pick<SearchService, 'search' | 'lyricsPlatforms'>,
    llm: {
      config: () => null,
      chat: async () => '',
      complete: async () => {
        throw new Error('LLM 未配置');
      },
    } as unknown as LlmChat,
  });

  const resolution = await registry.resolve(item);
  assert.equal(resolution.result, null);
  assert.deepEqual(resolution.attempts[0], {
    source: 'direct',
    ok: false,
    error: '未返回歌词',
  });
  assert.deepEqual(
    resolution.attempts.find((attempt) => attempt.source === 'plan'),
    { source: 'plan', ok: false, error: 'LLM 身份抽取失败/熔断' },
  );
});

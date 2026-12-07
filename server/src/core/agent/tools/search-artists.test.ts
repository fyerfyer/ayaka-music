import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SearchAllResponse } from '../../search/types.js';
import { createSearchArtistsTool } from './search-artists.js';

function response(overrides: Partial<SearchAllResponse> = {}): SearchAllResponse {
  return {
    query: '96猫',
    page: 1,
    type: 'artist',
    head: [],
    merged: [],
    music: [],
    containers: [
      {
        platform: 'bilibili',
        id: '392617988',
        name: '96猫-kuroneko',
        fans: 372017,
        worksCount: 120,
      },
    ],
    sourceCounts: { bilibili: 1 },
    availableCount: 1,
    totalCount: 1,
    deadlineExceeded: false,
    judgeTimedOut: false,
    songVersionJudgeTimedOut: false,
    filteredCount: 0,
    versionFilteredCount: 0,
    searchMs: 1,
    sources: [{ platform: 'bilibili', status: 'ok', items: [], ms: 1, isEnd: true }],
    ...overrides,
  };
}

test('search_artists：返回容器并生成紧凑模型输出', async () => {
  const tool = createSearchArtistsTool({
    searchAll: async () => response(),
  });
  const output = (await tool.execute(
    { query: '96猫', page: 1, limit: 10 },
    { toolCallId: 't1' },
  )) as { artists: Array<{ name: string; fans?: number }>; truncated: boolean };
  assert.equal(output.artists[0]?.name, '96猫-kuroneko');
  assert.equal(output.artists[0]?.fans, 372017);
  assert.equal(output.truncated, false);
  const text = tool.toModelOutput?.({
    input: { query: '96猫', page: 1, limit: 10 },
    output: output as never,
  }) as { value: string };
  assert.match(text.value, /96猫-kuroneko/);
});

test('search_artists：搜索异常归一为 error，不抛', async () => {
  const tool = createSearchArtistsTool({
    searchAll: async () => {
      throw new Error('upstream 412');
    },
  });
  const output = (await tool.execute(
    { query: 'x', page: 1, limit: 5 },
    { toolCallId: 't2' },
  )) as { artists: unknown[]; error?: string };
  assert.deepEqual(output.artists, []);
  assert.match(output.error ?? '', /412/);
});

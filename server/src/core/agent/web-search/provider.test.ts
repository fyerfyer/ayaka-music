import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveWebSearchProvider } from './provider.js';
import { createAgentTools } from '../tools/registry.js';

test('resolveWebSearchProvider：从注入设置读取，缺 key 返回 null，支持 tavily/tinyfish', () => {
  assert.equal(resolveWebSearchProvider(() => null), null);
  assert.equal(
    resolveWebSearchProvider((key) => (key === 'agent.websearch.api_key' ? 'setting-key' : null))?.id,
    'tavily',
  );
  assert.equal(
    resolveWebSearchProvider((key) =>
      key === 'agent.websearch.provider'
        ? 'tinyfish'
        : key === 'agent.websearch.api_key'
          ? 'tinyfish-key'
          : null,
    )?.id,
    'tinyfish',
  );
  assert.equal(
    resolveWebSearchProvider((key) => (key === 'agent.websearch.provider' ? 'tinyfish' : null)),
    null,
  );
  assert.throws(
    () =>
      resolveWebSearchProvider((key) =>
        key === 'agent.websearch.provider' ? 'brave' : key === 'agent.websearch.api_key' ? 'k' : null,
      ),
    /未知 agent.websearch.provider/,
  );
});

test('createAgentTools：注册全部只读工具；注入 write 依赖后追加写工具', () => {
  const readOnly = createAgentTools({
    searchAll: async () => ({
      query: '', page: 1, type: 'music', head: [], merged: [], music: [], containers: [],
      sourceCounts: {}, availableCount: 0, totalCount: 0, deadlineExceeded: false,
      judgeTimedOut: false, songVersionJudgeTimedOut: false, filteredCount: 0,
      versionFilteredCount: 0, searchMs: 0, sources: [],
    }),
    getArtistWorks: async () => ({ isEnd: true, data: [] }),
    importFromUrl: async () => null,
    webSearch: null,
  });
  assert.deepEqual(
    Object.keys(readOnly).sort(),
    [
      'analyze_track',
      'collect_tracks',
      'find_playable_alternative',
      'get_artist_works',
      'import_url',
      'present_recommendations',
      'request_clarification',
      'search_artists',
      'search_music',
      'search_music_batch',
      'web_fetch',
      'web_search',
      'web_search_batch',
    ],
  );
  const write = {
    resolveItem: () => null,
    createPlaylist: () => ({ playlistId: 1, name: 'n', count: 0 }),
    addToPlaylist: () => ({ playlistId: 1, name: 'n', count: 0 }),
    enqueueItems: () => ({ count: 0, mode: 'append' }),
    downloadItems: () => ({ count: 0 }),
  };
  const withWrite = createAgentTools({
    searchAll: async () => ({
      query: '', page: 1, type: 'music', head: [], merged: [], music: [], containers: [],
      sourceCounts: {}, availableCount: 0, totalCount: 0, deadlineExceeded: false,
      judgeTimedOut: false, songVersionJudgeTimedOut: false, filteredCount: 0,
      versionFilteredCount: 0, searchMs: 0, sources: [],
    }),
    getArtistWorks: async () => ({ isEnd: true, data: [] }),
    importFromUrl: async () => null,
    webSearch: null,
    write,
  });
  assert.ok('create_playlist' in withWrite);
  assert.ok('download_tracks' in withWrite);
  assert.equal(Object.keys(withWrite).length, 19);
});

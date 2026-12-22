import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentToolSpecs, type AgentToolDeps } from './registry.js';

function baseDeps(overrides: Partial<AgentToolDeps> = {}): AgentToolDeps {
  return {
    searchAll: async () => ({
      query: 'q',
      page: 1,
      type: 'music',
      head: [],
      merged: [],
      music: [],
      containers: [],
      sourceCounts: {},
      availableCount: 0,
      totalCount: 0,
      deadlineExceeded: false,
      judgeTimedOut: false,
      songVersionJudgeTimedOut: false,
      filteredCount: 0,
      versionFilteredCount: 0,
      searchMs: 0,
      sources: [],
    }),
    getArtistWorks: async () => ({ data: [], isEnd: true }),
    importFromUrl: async () => null,
    webSearch: null,
    ...overrides,
  };
}

test('registry：注册单条与批量联网/音乐搜索工具', () => {
  const specs = createAgentToolSpecs({
    searchAll: async () => ({
      query: 'q',
      page: 1,
      type: 'music',
      head: [],
      merged: [],
      music: [],
      containers: [],
      sourceCounts: {},
      availableCount: 0,
      totalCount: 0,
      deadlineExceeded: false,
      judgeTimedOut: false,
      songVersionJudgeTimedOut: false,
      filteredCount: 0,
      versionFilteredCount: 0,
      searchMs: 0,
      sources: [],
    }),
    getArtistWorks: async () => ({ data: [], isEnd: true }),
    importFromUrl: async () => null,
    webSearch: null,
  });
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  for (const id of ['search_music', 'search_music_batch', 'web_search', 'web_search_batch', 'web_fetch']) {
    const spec = byId.get(id);
    assert.ok(spec, `缺少工具 ${id}`);
    assert.equal(spec.mutates, false);
    assert.equal(typeof spec.cacheTtlMs, 'number');
    assert.equal(typeof spec.summarize, 'function');
  }
  assert.equal(byId.get('web_search_batch')?.maxOutputBytes, 48 * 1024);
  assert.equal(byId.get('search_music_batch')?.maxOutputBytes, 24 * 1024);
  assert.equal(byId.get('web_fetch')?.maxOutputBytes, 48 * 1024);
  assert.equal(byId.get('web_fetch')?.timeoutMs, 20_000);
  assert.equal(typeof byId.get('web_search_batch')?.cacheIf, 'function');
  assert.equal(typeof byId.get('search_music_batch')?.cacheIf, 'function');
});

test('registry：web_fetch 优先使用注入的 webFetch provider，其次 fetchPage', async () => {
  const page = {
    url: 'https://example.com',
    finalUrl: 'https://example.com',
    status: 200,
    contentType: 'text/plain',
    title: 'T',
    content: 'provider body',
    totalChars: 13,
    truncated: false,
  };
  let fetchPageCalls = 0;
  const withProvider = createAgentToolSpecs(
    baseDeps({
      fetchPage: async () => {
        fetchPageCalls += 1;
        return { ...page, content: 'fetchPage body' };
      },
      webFetch: {
        id: 'fake',
        fetch: async () => page,
      },
    }),
  );
  const providerTool = withProvider.find((spec) => spec.id === 'web_fetch')!;
  const providerOut = (await providerTool.execute(
    { url: 'https://example.com' },
    { toolCallId: 'wf1' },
  )) as { content: string; error?: string };
  assert.equal(providerOut.error, undefined);
  assert.equal(providerOut.content, 'provider body');
  assert.equal(fetchPageCalls, 0);

  const withFetchPage = createAgentToolSpecs(
    baseDeps({
      fetchPage: async () => {
        fetchPageCalls += 1;
        return { ...page, content: 'fetchPage body' };
      },
    }),
  );
  const fetchTool = withFetchPage.find((spec) => spec.id === 'web_fetch')!;
  const fetchOut = (await fetchTool.execute(
    { url: 'https://example.com' },
    { toolCallId: 'wf2' },
  )) as { content: string; error?: string };
  assert.equal(fetchOut.error, undefined);
  assert.equal(fetchOut.content, 'fetchPage body');
  assert.equal(fetchPageCalls, 1);

  const nullProvider = createAgentToolSpecs(baseDeps({ webFetch: null }));
  const nullTool = nullProvider.find((spec) => spec.id === 'web_fetch')!;
  const nullOut = (await nullTool.execute(
    { url: 'https://example.com' },
    { toolCallId: 'wf3' },
  )) as { content: string; error?: string };
  assert.match(nullOut.error ?? '', /未配置 TinyFish API Key/);

  const defaultDeps = createAgentToolSpecs(baseDeps());
  const defaultTool = defaultDeps.find((spec) => spec.id === 'web_fetch')!;
  assert.equal(defaultTool.id, 'web_fetch');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPluginContract,
  assertSearchPageResult,
  createMockArtist,
  createMockMusicItem,
  createMockPage,
  pluginContractIssues,
} from './testing/index.js';

test('createMockMusicItem and createMockArtist produce valid items', () => {
  const item = createMockMusicItem({ title: 'Custom' });
  assert.equal(item.title, 'Custom');
  assert.equal(item.platform, 'mock');
  assert.equal(item.playable, true);

  const artist = createMockArtist({ name: 'Custom Artist' });
  assert.equal(artist.name, 'Custom Artist');
  assert.equal(artist.platform, 'mock');

  assert.deepEqual(createMockPage([item]), { isEnd: true, data: [item] });
});

test('pluginContractIssues reports structural metadata mismatches', () => {
  const plugin = {
    manifest: {
      platform: 'mock',
      version: '0.1.0',
      supportedSearchType: ['music'],
      subscriptionTarget: { kind: 'rss' },
      lyricsSource: { priority: 1 },
      alternativeSource: { role: 'music', priority: 1 },
    },
    async getTrackDetail() {
      return null;
    },
  };
  const issues = pluginContractIssues(plugin);
  assert.equal(issues.length, 4);
  assert.ok(issues.some((issue) => issue.includes('search()')));
  assert.ok(issues.some((issue) => issue.includes('getLatestItems()')));
  assert.ok(issues.some((issue) => issue.includes('getLyric()')));
  assert.ok(issues.some((issue) => issue.includes('getMediaSource()')));
});

test('pluginContractIssues returns validation errors instead of throwing', () => {
  assert.deepEqual(pluginContractIssues(null), ['Plugin must export an object (module.exports = { ... })']);
});

test('assertPluginContract accepts a coherent plugin and rejects a broken one', () => {
  const plugin = {
    manifest: { platform: 'mock', version: '0.1.0', supportedSearchType: ['music'] },
    async search() {
      return { isEnd: true, data: [createMockMusicItem()] };
    },
  };
  assert.equal(assertPluginContract(plugin).manifest.platform, 'mock');
  assert.throws(
    () =>
      assertPluginContract({
        manifest: { platform: 'mock', version: '0.1.0', lyricsSource: { priority: 1 } },
        async search() {
          return { isEnd: true, data: [] };
        },
      }),
    /lyricsSource is set but getLyric\(\) is missing/,
  );
});

test('assertSearchPageResult validates music and container items', () => {
  const page = assertSearchPageResult({
    isEnd: false,
    data: [createMockMusicItem(), createMockArtist()],
  });
  assert.equal(page.data.length, 2);
  assert.throws(() => assertSearchPageResult({ isEnd: 'no', data: [] } as never), /isEnd/);
  assert.throws(
    () => assertSearchPageResult({ isEnd: true, data: [{ platform: 'mock' }] } as never),
    /Invalid MusicItem/,
  );
});

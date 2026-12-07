import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPluginContract, createMockMusicItem } from '@ayaka-music-pipe/plugin-sdk/testing';
import { rssPlugin } from './index.js';
import defaultPlugin from './index.js';

test('rss exports the same plugin as named and default', () => {
  assert.equal(defaultPlugin, rssPlugin);
  const plugin = assertPluginContract(rssPlugin);
  assert.equal(plugin.manifest.platform, 'rss');
  assert.deepEqual(plugin.manifest.subscriptionTarget, { kind: 'rss', label: 'RSS feed' });
});

test('getMediaSource requires an audio enclosure', async () => {
  const withAudio = createMockMusicItem({
    platform: 'rss',
    id: 'ep-1',
    extra: { audioUrl: 'https://example.com/ep1.mp3' },
  });
  assert.deepEqual(await rssPlugin.getMediaSource!(withAudio), {
    url: 'https://example.com/ep1.mp3',
  });

  const withoutAudio = createMockMusicItem({ platform: 'rss', id: 'ep-2', extra: {} });
  await assert.rejects(() => rssPlugin.getMediaSource!(withoutAudio), /no audio enclosure/);
});

test('getSourceUrl prefers the episode link and falls back to the feed URL', () => {
  const linked = createMockMusicItem({
    platform: 'rss',
    id: 'ep-1',
    extra: { link: 'https://example.com/1', feedUrl: 'https://example.com/feed.xml' },
  });
  assert.equal(rssPlugin.getSourceUrl?.(linked), 'https://example.com/1');

  const feedOnly = createMockMusicItem({
    platform: 'rss',
    id: 'ep-2',
    extra: { feedUrl: 'https://example.com/feed.xml' },
  });
  assert.equal(rssPlugin.getSourceUrl?.(feedOnly), 'https://example.com/feed.xml');
});

test('getLatestItems rejects non-rss targets before fetching', async () => {
  await assert.rejects(
    () =>
      rssPlugin.getLatestItems!(
        { platform: 'rss', kind: 'artist', id: 'x', name: 'x' },
        10,
        {},
      ),
    /only supports rss/,
  );
});

test('fetchFeed rejects private hosts before any network request', async () => {
  await assert.rejects(
    () =>
      rssPlugin.getLatestItems!(
        { platform: 'rss', kind: 'rss', id: 'http://127.0.0.1/feed.xml', name: 'local' },
        10,
        {},
      ),
    /private address/,
  );
});

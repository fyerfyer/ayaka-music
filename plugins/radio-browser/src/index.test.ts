import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPluginContract, createMockMusicItem } from '@ayaka-music-pipe/plugin-sdk/testing';
import { radioBrowserPlugin } from './index.js';
import defaultPlugin from './index.js';

test('radio-browser exports the same plugin as named and default', () => {
  assert.equal(defaultPlugin, radioBrowserPlugin);
  const plugin = assertPluginContract(radioBrowserPlugin);
  assert.equal(plugin.manifest.platform, 'radio-browser');
  assert.deepEqual(plugin.manifest.supportedSearchType, ['music']);
  assert.deepEqual(plugin.manifest.alternativeSource, { role: 'music', priority: 2 });
});

test('search handles empty queries and unsupported types without network calls', async () => {
  assert.deepEqual(await radioBrowserPlugin.search?.('   ', 1, 'music', {}), {
    isEnd: true,
    data: [],
    pageSize: 30,
    total: 0,
  });
  assert.deepEqual(await radioBrowserPlugin.search?.('jazz', 1, 'artist', {}), {
    isEnd: true,
    data: [],
    pageSize: 30,
    total: 0,
  });
});

test('getMediaSource uses the cached resolved stream', async () => {
  const item = createMockMusicItem({
    platform: 'radio-browser',
    id: 'station-1',
    extra: { urlResolved: 'https://example.com/live.mp3' },
  });
  const source = await radioBrowserPlugin.getMediaSource?.(item);
  assert.deepEqual(source, { url: 'https://example.com/live.mp3' });
});

test('getSourceUrl returns the station homepage', async () => {
  const item = createMockMusicItem({
    platform: 'radio-browser',
    id: 'station-1',
    extra: { homepage: 'https://example.com/' },
  });
  assert.equal(await radioBrowserPlugin.getSourceUrl?.(item), 'https://example.com/');
});

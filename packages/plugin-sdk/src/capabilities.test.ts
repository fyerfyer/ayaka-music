import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLUGIN_CAPABILITIES,
  pluginCapabilities,
  pluginSupports,
  type MusicSourcePlugin,
} from './index.js';

/**
 * Compile-time sync check: if `MusicSourcePlugin` gains a method, this object
 * fails to typecheck until the capability is added to the list too.
 */
type PluginMethod = Exclude<keyof MusicSourcePlugin, 'manifest' | 'configure'>;
const INTERFACE_CAPABILITIES = {
  search: true,
  getMediaSource: true,
  getLyric: true,
  getTrackDetail: true,
  getArtistWorks: true,
  getAllWorks: true,
  searchArtistWorks: true,
  getLatestItems: true,
  listSubscriptionTargets: true,
  resolveSubscriptionTarget: true,
  importPlaylist: true,
  resolveUrl: true,
  getSourceUrl: true,
  health: true,
} satisfies Record<PluginMethod, true>;

test('PLUGIN_CAPABILITIES has no duplicates and covers the interface', () => {
  assert.equal(new Set(PLUGIN_CAPABILITIES).size, PLUGIN_CAPABILITIES.length);
  assert.deepEqual([...PLUGIN_CAPABILITIES].sort(), Object.keys(INTERFACE_CAPABILITIES).sort());
});

test('pluginCapabilities and pluginSupports only report implemented functions', () => {
  const plugin: MusicSourcePlugin = {
    manifest: { platform: 'mock', version: '0.1.0' },
    async search() {
      return { isEnd: true, data: [] };
    },
    async health() {
      return { ok: true };
    },
  };
  assert.deepEqual(pluginCapabilities(plugin), ['search', 'health']);
  assert.equal(pluginSupports(plugin, 'search'), true);
  assert.equal(pluginSupports(plugin, 'getMediaSource'), false);
});

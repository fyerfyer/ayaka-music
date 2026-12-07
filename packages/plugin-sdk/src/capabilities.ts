/**
 * The single source of truth for optional plugin capabilities.
 *
 * Keep this list, `MusicSourcePlugin` and `pluginManifestSchema` in sync. The
 * `capabilities.test.ts` suite asserts that the list has no duplicates and
 * covers every method declared by the interface.
 */
import type { MusicSourcePlugin } from './types.js';

export const PLUGIN_CAPABILITIES = [
  'search',
  'getMediaSource',
  'getLyric',
  'getTrackDetail',
  'getArtistWorks',
  'getAllWorks',
  'searchArtistWorks',
  'getLatestItems',
  'listSubscriptionTargets',
  'resolveSubscriptionTarget',
  'importPlaylist',
  'resolveUrl',
  'getSourceUrl',
  'health',
] as const;

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];

export function pluginCapabilities(plugin: MusicSourcePlugin): PluginCapability[] {
  return PLUGIN_CAPABILITIES.filter(
    (capability) => typeof plugin[capability] === 'function',
  );
}

export function pluginSupports(
  plugin: MusicSourcePlugin,
  capability: PluginCapability,
): boolean {
  return typeof plugin[capability] === 'function';
}

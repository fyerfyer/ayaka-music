/**
 * Testing toolkit for plugin authors.
 *
 * Import from `@ayaka-music-pipe/plugin-sdk/testing`. This entry point depends on
 * `node:test`/`node:assert`; it is intentionally not re-exported from the root
 * package so browser bundles never pull it in.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateArtistItem, validateMusicItem, validatePlugin } from '../validate.js';
import type {
  ArtistItem,
  MusicItem,
  MusicSourcePlugin,
  SearchPageResult,
  SearchType,
} from '../types.js';

export function createMockMusicItem(overrides: Partial<MusicItem> = {}): MusicItem {
  const item: MusicItem = {
    platform: 'mock',
    id: 'mock-track-1',
    title: 'Example Track',
    artist: 'Example Artist',
    album: 'Example Album',
    duration: 180,
    type: 'music',
    playable: true,
    ...overrides,
  };
  return validateMusicItem(item);
}

export function createMockArtist(overrides: Partial<ArtistItem> = {}): ArtistItem {
  const artist: ArtistItem = {
    platform: 'mock',
    id: 'mock-artist-1',
    name: 'Example Artist',
    description: 'Mock artist used by plugin tests',
    ...overrides,
  };
  return validateArtistItem(artist);
}

export function createMockPage<T>(data: T[], isEnd = true): { isEnd: boolean; data: T[] } {
  return { isEnd, data };
}

/** Structural issues that cannot be expressed by the manifest schema alone. */
export function pluginContractIssues(raw: unknown): string[] {
  let plugin: MusicSourcePlugin;
  try {
    plugin = validatePlugin(raw);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }

  const issues: string[] = [];
  const has = (capability: keyof MusicSourcePlugin): boolean =>
    typeof plugin[capability] === 'function';

  if (plugin.manifest.supportedSearchType && !has('search')) {
    issues.push('manifest.supportedSearchType is set but search() is missing');
  }
  if (plugin.manifest.subscriptionTarget && !has('getLatestItems')) {
    issues.push('manifest.subscriptionTarget is set but getLatestItems() is missing');
  }
  if (plugin.manifest.lyricsSource && !has('getLyric')) {
    issues.push('manifest.lyricsSource is set but getLyric() is missing');
  }
  if (plugin.manifest.alternativeSource && !has('getMediaSource')) {
    issues.push('manifest.alternativeSource is set but getMediaSource() is missing');
  }
  return issues;
}

/** Throw when a plugin is structurally invalid or declares unreachable metadata. */
export function assertPluginContract(raw: unknown): MusicSourcePlugin {
  const plugin = validatePlugin(raw);
  const issues = pluginContractIssues(plugin);
  if (issues.length > 0) {
    throw new Error(`Plugin contract error: ${issues.join('; ')}`);
  }
  return plugin;
}

/** Validate a search page and each item kind (music vs container). */
export function assertSearchPageResult(
  value: SearchPageResult,
  label = 'search result',
): SearchPageResult {
  assert.ok(value && typeof value === 'object', `${label} must be an object`);
  assert.equal(typeof value.isEnd, 'boolean', `${label}.isEnd must be a boolean`);
  assert.ok(Array.isArray(value.data), `${label}.data must be an array`);
  for (const item of value.data) {
    if (typeof (item as ArtistItem).name === 'string' && !('title' in item)) {
      validateArtistItem(item);
    } else {
      validateMusicItem(item);
    }
  }
  return value;
}

export interface PluginContractOptions {
  /**
   * Optional live search probe. The query is sent to the real upstream service,
   * so only pass it in tests that are allowed to use the network.
   */
  smokeSearch?: {
    query: string;
    type?: SearchType;
    page?: number;
  };
  /** Call health() and validate its result (network may be used). */
  smokeHealth?: boolean;
}

/**
 * Register a couple of node:test cases for a plugin.
 *
 * ```ts
 * import { runPluginContractTests } from '@ayaka-music-pipe/plugin-sdk/testing';
 * runPluginContractTests(plugin);
 * ```
 */
export function runPluginContractTests(
  raw: unknown,
  options: PluginContractOptions = {},
): void {
  const platform =
    raw && typeof raw === 'object' && 'manifest' in raw
      ? String((raw as { manifest?: { platform?: unknown } }).manifest?.platform ?? 'plugin')
      : 'plugin';

  test(`${platform}: plugin contract`, () => {
    assertPluginContract(raw);
  });

  if (options.smokeSearch) {
    const { query, type = 'music', page = 1 } = options.smokeSearch;
    test(`${platform}: search smoke test`, async () => {
      const plugin = assertPluginContract(raw);
      assert.equal(typeof plugin.search, 'function', 'search() is required for a smoke test');
      const result = await plugin.search!(query, page, type, {});
      assertSearchPageResult(result);
    });
  }

  if (options.smokeHealth) {
    test(`${platform}: health smoke test`, async () => {
      const plugin = assertPluginContract(raw);
      assert.equal(typeof plugin.health, 'function', 'health() is required for a smoke test');
      const health = await plugin.health!({});
      assert.equal(typeof health.ok, 'boolean');
    });
  }
}

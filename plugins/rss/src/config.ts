import type { PluginConfig } from '@ayaka-music-pipe/plugin-sdk';

export interface RssConfig {
  /** Opt-in escape hatch for LAN/localhost feeds; disabled by default. */
  allowPrivateHosts: boolean;
}

const DEFAULT_CONFIG: RssConfig = { allowPrivateHosts: false };

let current: RssConfig = DEFAULT_CONFIG;

function booleanValue(value: unknown, key: string): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`sources.rss.${key} must be a boolean`);
  }
  return value;
}

/** Pure parser used by tests and `configure()`. */
export function parseRssConfig(raw: PluginConfig): RssConfig {
  return {
    allowPrivateHosts: booleanValue(raw.allow_private_hosts, 'allow_private_hosts') ?? false,
  };
}

/** Called by the host before registration with YAML `sources.rss`. */
export function configureRss(raw: PluginConfig): void {
  current = parseRssConfig(raw);
}

export function rssConfig(): RssConfig {
  return current;
}

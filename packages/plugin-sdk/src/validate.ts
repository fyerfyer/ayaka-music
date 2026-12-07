/**
 * Plugin loading, definition-time validation and schema helper functions.
 */
import type { z } from 'zod';
import {
  artistItemSchema,
  musicItemSchema,
  pluginHealthSchema,
  pluginManifestSchema,
} from './schemas.js';
import { PLUGIN_CAPABILITIES } from './capabilities.js';
import { isSupportedPluginApiVersion, PLUGIN_API_VERSION } from './version.js';
import type {
  ArtistItem,
  MusicItem,
  MusicSourcePlugin,
  PluginHealth,
  PluginManifest,
} from './types.js';

/** Turn a ZodError into one human-readable line. */
export function formatSchemaError(error: unknown): string {
  if (error && typeof error === 'object' && 'issues' in error) {
    const issues = (error as z.ZodError).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues
        .map((issue) => {
          const path = issue.path.length > 0 ? issue.path.join('.') : '<root>';
          return `${path}: ${issue.message}`;
        })
        .join('; ');
    }
  }
  return error instanceof Error ? error.message : String(error);
}

/** Parse a value with a schema and throw a descriptive error. */
export function parseSchema<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`${label}: ${formatSchemaError(result.error)}`);
  }
  return result.data;
}

export function validateMusicItem(value: unknown): MusicItem {
  return parseSchema(musicItemSchema, value, 'Invalid MusicItem');
}

export function validateArtistItem(value: unknown): ArtistItem {
  return parseSchema(artistItemSchema, value, 'Invalid ArtistItem');
}

export function validatePluginManifest(value: unknown): PluginManifest {
  const manifest = parseSchema(pluginManifestSchema, value, 'Invalid plugin manifest');
  if (!isSupportedPluginApiVersion(manifest.apiVersion)) {
    throw new Error(
      `Unsupported plugin apiVersion "${manifest.apiVersion}"; this SDK implements ${PLUGIN_API_VERSION}`,
    );
  }
  return manifest;
}

export function validatePluginHealth(value: unknown): PluginHealth {
  return parseSchema(pluginHealthSchema, value, 'Invalid plugin health result');
}

function unwrapPluginModule(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Plugin must export an object (module.exports = { ... })');
  }
  const candidate = raw as Record<string, unknown>;
  // Accept `export default plugin` after CJS interop as well as a bare object.
  if (candidate.manifest === undefined && candidate.default !== undefined) {
    const fallback = candidate.default;
    if (typeof fallback === 'object' && fallback !== null && !Array.isArray(fallback)) {
      return fallback as Record<string, unknown>;
    }
  }
  return candidate;
}

/**
 * Validate a plugin object loaded from a user plugin file. Throws on the first
 * structural problem; the host records the message as a load error.
 */
export function validatePlugin(raw: unknown): MusicSourcePlugin {
  const candidate = unwrapPluginModule(raw);
  const manifest = validatePluginManifest(candidate.manifest);

  if (candidate.configure !== undefined && typeof candidate.configure !== 'function') {
    throw new Error('Plugin configure must be a function');
  }
  for (const capability of PLUGIN_CAPABILITIES) {
    if (candidate[capability] !== undefined && typeof candidate[capability] !== 'function') {
      throw new Error(`Plugin capability ${capability} must be a function`);
    }
  }
  if (PLUGIN_CAPABILITIES.every((capability) => candidate[capability] === undefined)) {
    throw new Error('Plugin must implement at least one capability (search / getMediaSource / ...)');
  }

  // Return a copy so frozen plugin objects are accepted and the caller's
  // manifest is not mutated.
  return { ...candidate, manifest } as unknown as MusicSourcePlugin;
}

/**
 * Define a plugin with type checking and runtime validation at definition time.
 *
 * ```ts
 * export const plugin = definePlugin({
 *   manifest: { platform: 'example', version: '0.1.0' },
 *   async search() { ... },
 * });
 * export default plugin;
 * ```
 */
export function definePlugin<T extends MusicSourcePlugin>(plugin: T): T {
  const withVersion: T = {
    ...plugin,
    manifest: {
      ...plugin.manifest,
      apiVersion: plugin.manifest.apiVersion ?? PLUGIN_API_VERSION,
    },
  };
  return validatePlugin(withVersion) as T;
}

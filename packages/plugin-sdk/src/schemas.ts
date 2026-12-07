/**
 * Runtime schemas for the wire protocol.
 *
 * The host uses these to validate items coming from HTTP clients and from
 * plugins. Plugin authors can use the same schemas in their own tests.
 */
import { z } from 'zod';
import { PLUGIN_API_VERSION } from './version.js';
import type {
  ArtistItem,
  MusicItem,
  PluginHealth,
  PluginManifest,
  Quality,
} from './types.js';

export const searchTypeSchema = z.enum(['music', 'album', 'artist', 'podcast']);
export const trackTypeSchema = z.enum(['music', 'podcast']);
export const qualitySchema: z.ZodType<Quality> = z.enum([
  'low',
  'standard',
  'high',
  'super',
]);
export const searchSortSchema = z.enum(['relevance', 'latest', 'popular']);
export const subscriptionTargetKindSchema = z.enum([
  'podcast_channel',
  'artist',
  'up',
  'rss',
]);
export const alternativeSourceRoleSchema = z.enum([
  'music',
  'podcast',
  'video',
  'generic',
]);

export const musicItemSchema: z.ZodType<MusicItem> = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  title: z.string(),
  artist: z.string().default(''),
  album: z.string().optional(),
  cover: z.string().optional(),
  duration: z.number().nonnegative().optional(),
  publishedAt: z.number().nonnegative().optional(),
  type: trackTypeSchema.optional(),
  qualities: z.array(qualitySchema).optional(),
  playable: z.boolean().optional(),
  artistId: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

export const artistItemSchema: z.ZodType<ArtistItem> = z.object({
  platform: z.string().min(1),
  id: z.string().min(1),
  name: z.string(),
  avatar: z.string().optional(),
  fans: z.number().optional(),
  description: z.string().optional(),
  worksCount: z.number().optional(),
  verified: z.boolean().optional(),
  lastPublishedAt: z.number().optional(),
  categories: z.array(z.string()).optional(),
  aliases: z.array(z.string()).optional(),
  ownerName: z.string().optional(),
  kind: subscriptionTargetKindSchema.optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

export const mediaSourceSchema = z.object({
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  quality: qualitySchema.optional(),
  duration: z.number().nonnegative().optional(),
});

export const lyricResultSchema = z.object({
  lrc: z.string().optional(),
  tlyric: z.string().optional(),
  romalrc: z.string().optional(),
});

export const pluginHealthSchema: z.ZodType<PluginHealth> = z.object({
  ok: z.boolean(),
  message: z.string().optional(),
  latencyMs: z.number().nonnegative().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const pluginConfigFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(['string', 'boolean', 'number', 'password']),
  default: z.union([z.string(), z.boolean(), z.number()]).optional(),
  description: z.string().optional(),
});

export const alternativeSourceSchema = z.object({
  role: alternativeSourceRoleSchema,
  priority: z.number(),
});

export const lyricsSourceSchema = z.object({
  priority: z.number(),
});

export const subscriptionTargetSchema = z.object({
  kind: subscriptionTargetKindSchema,
  label: z.string().optional(),
});

/**
 * Accepts both `1` and `1.x`; the major version is what compatibility checks
 * compare. Put the version in new plugin manifests via `definePlugin()`.
 */
export const pluginApiVersionSchema = z
  .string()
  .regex(/^\d+(?:\.\d+)*$/, 'apiVersion must look like "1" or "1.0"');

export const pluginManifestSchema: z.ZodType<PluginManifest> = z.object({
  apiVersion: pluginApiVersionSchema.default(PLUGIN_API_VERSION),
  platform: z.string().min(1),
  version: z.string().min(1),
  displayName: z.string().optional(),
  author: z.string().optional(),
  description: z.string().optional(),
  supportedSearchType: z.array(searchTypeSchema).optional(),
  alternativeSource: alternativeSourceSchema.optional(),
  lyricsSource: lyricsSourceSchema.optional(),
  subscriptionTarget: subscriptionTargetSchema.optional(),
  configSchema: z.array(pluginConfigFieldSchema).optional(),
});

export const subscriptionTargetSchemaFull = z.object({
  platform: z.string().min(1),
  kind: subscriptionTargetKindSchema,
  id: z.string().min(1),
  name: z.string(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

export const subscriptionTargetDetailSchema = subscriptionTargetSchemaFull.extend({
  cover: z.string().optional(),
  description: z.string().optional(),
  author: z.string().optional(),
  fans: z.number().optional(),
  worksCount: z.number().optional(),
  categories: z.array(z.string()).optional(),
});

/** Build a page schema for a concrete item schema. */
export function pageResultSchema<T extends z.ZodType>(
  itemSchema: T,
): z.ZodType<{ isEnd: boolean; data: z.output<T>[]; total?: number; pageSize?: number }> {
  return z.object({
    isEnd: z.boolean(),
    data: z.array(itemSchema),
    total: z.number().nonnegative().optional(),
    pageSize: z.number().positive().optional(),
  });
}

export const musicPageSchema = pageResultSchema(musicItemSchema);
export const artistPageSchema = pageResultSchema(artistItemSchema);

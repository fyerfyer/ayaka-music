import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  artistItemSchema,
  artistPageSchema,
  musicItemSchema,
  musicPageSchema,
  pluginHealthSchema,
  pluginManifestSchema,
  PLUGIN_API_VERSION,
} from './index.js';

test('musicItemSchema applies the artist default and keeps optional fields', () => {
  const item = musicItemSchema.parse({ platform: 'mock', id: '1', title: 'Song' });
  assert.equal(item.artist, '');
  assert.equal(item.title, 'Song');
  assert.equal(item.type, undefined);
});

test('musicItemSchema rejects negative durations and empty ids', () => {
  assert.equal(
    musicItemSchema.safeParse({ platform: 'mock', id: '1', title: 'x', duration: -1 }).success,
    false,
  );
  assert.equal(musicItemSchema.safeParse({ platform: '', id: '1', title: 'x' }).success, false);
  assert.equal(musicItemSchema.safeParse({ platform: 'mock', id: '', title: 'x' }).success, false);
});

test('artistItemSchema accepts container metadata', () => {
  const artist = artistItemSchema.parse({
    platform: 'mock',
    id: 'a1',
    name: 'Example',
    aliases: ['Example alias'],
    categories: ['music'],
    kind: 'artist',
  });
  assert.deepEqual(artist.aliases, ['Example alias']);
  assert.equal(artist.kind, 'artist');
});

test('pluginManifestSchema fills the current apiVersion and validates metadata', () => {
  const manifest = pluginManifestSchema.parse({
    platform: 'mock',
    version: '0.1.0',
    supportedSearchType: ['music'],
    alternativeSource: { role: 'music', priority: 2 },
  });
  assert.equal(manifest.apiVersion, PLUGIN_API_VERSION);
  assert.deepEqual(manifest.supportedSearchType, ['music']);
  assert.equal(
    pluginManifestSchema.safeParse({ platform: 'mock', version: '0.1.0', apiVersion: 'x' })
      .success,
    false,
  );
});

test('pluginHealthSchema validates health results', () => {
  assert.equal(pluginHealthSchema.safeParse({ ok: true, latencyMs: 12 }).success, true);
  assert.equal(pluginHealthSchema.safeParse({ ok: 'yes' }).success, false);
  assert.equal(pluginHealthSchema.safeParse({ ok: false, latencyMs: -1 }).success, false);
});

test('page schemas require isEnd/data and validate items', () => {
  assert.equal(musicPageSchema.safeParse({ isEnd: false, data: [] }).success, true);
  assert.equal(musicPageSchema.safeParse({ data: [] }).success, false);
  assert.equal(artistPageSchema.safeParse({ isEnd: true, data: [{ id: 'missing' }] }).success, false);
});

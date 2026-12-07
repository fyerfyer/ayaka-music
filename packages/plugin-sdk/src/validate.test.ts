import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  definePlugin,
  formatSchemaError,
  PLUGIN_API_VERSION,
  validateArtistItem,
  validateMusicItem,
  validatePlugin,
  validatePluginHealth,
  validatePluginManifest,
  type MusicSourcePlugin,
} from './index.js';

function validPlugin(): MusicSourcePlugin {
  return {
    manifest: {
      platform: 'mock',
      version: '0.1.0',
      displayName: 'Mock',
    },
    async search() {
      return { isEnd: true, data: [] };
    },
  };
}

test('validatePlugin accepts a minimal valid plugin', () => {
  const plugin = validatePlugin(validPlugin());
  assert.equal(plugin.manifest.platform, 'mock');
  assert.equal(plugin.manifest.apiVersion, PLUGIN_API_VERSION);
});

test('validatePlugin unwraps a CJS default export', () => {
  const plugin = validatePlugin({ default: validPlugin(), __esModule: true });
  assert.equal(plugin.manifest.platform, 'mock');
});

test('validatePlugin accepts a frozen plugin object', () => {
  const plugin = Object.freeze(validPlugin());
  const validated = validatePlugin(plugin);
  assert.equal(validated.manifest.platform, 'mock');
  assert.notEqual(validated, plugin);
});

test('validatePlugin rejects non-objects and missing manifests', () => {
  assert.throws(() => validatePlugin(null), /must export an object/);
  assert.throws(() => validatePlugin([]), /must export an object/);
  assert.throws(() => validatePlugin({}), /Invalid plugin manifest/);
  assert.throws(
    () => validatePlugin({ manifest: { platform: '', version: '' } }),
    /Invalid plugin manifest/,
  );
});

test('validatePlugin rejects non-function capabilities and configure', () => {
  assert.throws(
    () => validatePlugin({ ...validPlugin(), getMediaSource: 'nope' }),
    /getMediaSource must be a function/,
  );
  assert.throws(
    () => validatePlugin({ ...validPlugin(), configure: {} }),
    /configure must be a function/,
  );
});

test('validatePlugin requires at least one capability', () => {
  assert.throws(
    () => validatePlugin({ manifest: { platform: 'mock', version: '0.1.0' } }),
    /at least one capability/,
  );
});

test('validatePlugin rejects an unsupported API major version', () => {
  const plugin = validPlugin();
  plugin.manifest = { ...plugin.manifest, apiVersion: '2' };
  assert.throws(() => validatePlugin(plugin), /Unsupported plugin apiVersion/);
});

test('definePlugin validates eagerly and fills apiVersion', () => {
  const plugin = definePlugin(validPlugin());
  assert.equal(plugin.manifest.apiVersion, PLUGIN_API_VERSION);
  assert.equal(typeof plugin.search, 'function');
});

test('schema helper functions wrap validation errors with paths', () => {
  assert.equal(validateMusicItem({ platform: 'mock', id: '1', title: 'Song' }).artist, '');
  assert.equal(validateArtistItem({ platform: 'mock', id: 'a', name: 'Artist' }).name, 'Artist');
  assert.equal(validatePluginHealth({ ok: true }).ok, true);
  assert.equal(validatePluginManifest({ platform: 'mock', version: '1' }).platform, 'mock');

  try {
    validateMusicItem({ platform: 'mock', id: '', title: 'Song' });
    assert.fail('expected validation to throw');
  } catch (error) {
    assert.match(formatSchemaError(error), /id/);
  }
});

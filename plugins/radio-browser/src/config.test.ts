import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSearchUrl,
  configureRadioBrowser,
  DEFAULT_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  parseRadioBrowserConfig,
  radioBrowserConfig,
} from './api.js';

test('parseRadioBrowserConfig applies defaults', () => {
  const config = parseRadioBrowserConfig({});
  assert.equal(config.baseUrl, DEFAULT_BASE_URL);
  assert.equal(config.timeoutMs, DEFAULT_TIMEOUT_MS);
});

test('parseRadioBrowserConfig normalizes the base URL and timeout', () => {
  const config = parseRadioBrowserConfig({
    base_url: 'https://fi1.api.radio-browser.info///',
    timeout_ms: '15000',
  });
  assert.equal(config.baseUrl, 'https://fi1.api.radio-browser.info');
  assert.equal(config.timeoutMs, 15_000);
});

test('parseRadioBrowserConfig rejects non-http schemes and bad timeouts', () => {
  assert.throws(() => parseRadioBrowserConfig({ base_url: 'ftp://example.com' }), /http\(s\)/);
  assert.throws(() => parseRadioBrowserConfig({ base_url: 42 }), /http\(s\)/);
  assert.throws(() => parseRadioBrowserConfig({ timeout_ms: 500 }), /timeout_ms/);
  assert.throws(() => parseRadioBrowserConfig({ timeout_ms: 90_000 }), /timeout_ms/);
  assert.throws(() => parseRadioBrowserConfig({ timeout_ms: 1.5 }), /timeout_ms/);
});

test('configureRadioBrowser updates module config and can be reset', () => {
  try {
    configureRadioBrowser({ base_url: 'https://de2.api.radio-browser.info', timeout_ms: 5000 });
    assert.equal(radioBrowserConfig().baseUrl, 'https://de2.api.radio-browser.info');
    assert.equal(radioBrowserConfig().timeoutMs, 5000);
  } finally {
    configureRadioBrowser({});
  }
  assert.equal(radioBrowserConfig().baseUrl, DEFAULT_BASE_URL);
});

test('buildSearchUrl encodes query, page offset and stable ordering', () => {
  const url = new URL(
    buildSearchUrl('https://de1.api.radio-browser.info', ' smooth jazz ', 3),
  );
  assert.equal(url.pathname, '/json/stations/search');
  assert.equal(url.searchParams.get('name'), 'smooth jazz');
  assert.equal(url.searchParams.get('limit'), '30');
  assert.equal(url.searchParams.get('offset'), '60');
  assert.equal(url.searchParams.get('hidebroken'), 'true');
  assert.equal(url.searchParams.get('order'), 'clickcount');
  assert.equal(url.searchParams.get('reverse'), 'true');
});

test('buildSearchUrl clamps non-positive pages to offset zero', () => {
  const url = new URL(buildSearchUrl('https://de1.api.radio-browser.info', 'jazz', 0));
  assert.equal(url.searchParams.get('offset'), '0');
});

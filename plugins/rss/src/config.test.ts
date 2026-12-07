import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configureRss, parseRssConfig, rssConfig } from './config.js';

test('parseRssConfig defaults to blocking private hosts', () => {
  assert.deepEqual(parseRssConfig({}), { allowPrivateHosts: false });
  assert.deepEqual(parseRssConfig({ allow_private_hosts: true }), {
    allowPrivateHosts: true,
  });
});

test('parseRssConfig rejects non-boolean values', () => {
  assert.throws(
    () => parseRssConfig({ allow_private_hosts: 'true' }),
    /must be a boolean/,
  );
  assert.throws(() => parseRssConfig({ allow_private_hosts: 1 }), /must be a boolean/);
});

test('configureRss updates module config and can be reset', () => {
  try {
    configureRss({ allow_private_hosts: true });
    assert.equal(rssConfig().allowPrivateHosts, true);
  } finally {
    configureRss({});
  }
  assert.equal(rssConfig().allowPrivateHosts, false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertAllowedFeedUrl,
  FeedSizeError,
  isPrivateHostname,
  isPrivateIp,
  MAX_FEED_BYTES,
  normalizeHost,
  readBodyLimited,
  validateFeedUrl,
} from './url-policy.js';

test('validateFeedUrl only accepts http(s) without credentials', () => {
  assert.equal(validateFeedUrl('https://example.com/feed.xml').hostname, 'example.com');
  assert.equal(validateFeedUrl('http://example.com/feed.xml').protocol, 'http:');
  for (const url of [
    'ftp://example.com/feed.xml',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/xml,<rss/>',
    'https://user:pass@example.com/feed.xml',
    'not a url',
  ]) {
    assert.throws(() => validateFeedUrl(url), /feed URL|http|credentials/i, url);
  }
});

test('normalizeHost strips brackets, case and trailing dots', () => {
  assert.equal(normalizeHost('[::1]'), '::1');
  assert.equal(normalizeHost('LOCALHOST.'), 'localhost');
});

test('isPrivateHostname blocks localhost and reserved internal suffixes', () => {
  for (const host of [
    'localhost',
    'app.localhost',
    'printer.local',
    'metadata.google.internal',
    'router.home.arpa',
    'nas.lan',
    'example.test',
    'bad.invalid',
    'abcdef.onion',
  ]) {
    assert.equal(isPrivateHostname(host), true, host);
  }
  assert.equal(isPrivateHostname('example.com'), false);
  assert.equal(isPrivateHostname('radio-browser.info'), false);
});

test('isPrivateIp blocks loopback, private, link-local and reserved IPv4', () => {
  for (const address of [
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '192.0.0.1',
    '192.0.2.10',
    '198.18.0.1',
    '198.51.100.10',
    '203.0.113.10',
    '224.0.0.1',
    '255.255.255.255',
  ]) {
    assert.equal(isPrivateIp(address), true, address);
  }
  for (const address of ['1.1.1.1', '8.8.8.8', '172.32.0.1', '192.169.0.1', '100.63.255.255']) {
    assert.equal(isPrivateIp(address), false, address);
  }
});

test('isPrivateIp handles IPv6 loopback, ULA, link-local and mapped IPv4', () => {
  for (const address of [
    '::',
    '::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '2001::1',
    '2002:7f00:1::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a00:1',
  ]) {
    assert.equal(isPrivateIp(address), true, address);
  }
  for (const address of ['2606:4700:4700::1111', '2001:4860:4860::8888', '64:ff9b::808:808']) {
    assert.equal(isPrivateIp(address), false, address);
  }
});

test('assertAllowedFeedUrl rejects private literals unless opted in', async () => {
  await assert.rejects(
    () => assertAllowedFeedUrl('http://127.0.0.1/feed.xml'),
    /private address/,
  );
  await assert.rejects(
    () => assertAllowedFeedUrl('http://[::1]/feed.xml'),
    /private address/,
  );
  await assert.rejects(
    () => assertAllowedFeedUrl('http://localhost/feed.xml'),
    /private or local/,
  );
  await assert.rejects(
    () => assertAllowedFeedUrl('file:///etc/passwd'),
    /http\(s\)/,
  );

  const allowed = await assertAllowedFeedUrl('http://127.0.0.1/feed.xml', {
    allowPrivateHosts: true,
  });
  assert.equal(allowed.hostname, '127.0.0.1');
  assert.equal((await assertAllowedFeedUrl('https://1.1.1.1/feed.xml')).hostname, '1.1.1.1');
});

test('readBodyLimited returns text below the limit', async () => {
  const response = new Response('<rss>ok</rss>');
  assert.equal(await readBodyLimited(response, 1024), '<rss>ok</rss>');
  assert.equal(MAX_FEED_BYTES, 10 * 1024 * 1024);
});

test('readBodyLimited enforces content-length and streamed size limits', async () => {
  await assert.rejects(
    () =>
      readBodyLimited(
        new Response('x', { headers: { 'content-length': '999999' } }),
        32,
      ),
    FeedSizeError,
  );
  await assert.rejects(
    () => readBodyLimited(new Response('x'.repeat(64)), 32),
    /exceeds the 32 byte limit/,
  );
});

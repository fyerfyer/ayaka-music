import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapStation, parseTags } from './mapping.js';

const stationFixture = {
  stationuuid: 'd28420a4-eccf-47a2-ace1-088c7e7cb7e0',
  name: '101 SMOOTH JAZZ',
  url: 'http://www.101smoothjazz.com/101-smoothjazz.m3u',
  url_resolved: 'http://jking.cdnstream1.com/b22139_128mp3',
  homepage: 'http://101smoothjazz.com/',
  favicon: 'http://101smoothjazz.com/favicon.ico',
  tags: 'easy listening, jazz, smooth jazz, Jazz',
  country: 'The United States Of America',
  countrycode: 'US',
  codec: 'MP3',
  bitrate: 192,
  lastcheckok: 1,
};

test('mapStation maps a full station payload', () => {
  const item = mapStation(stationFixture);
  assert.ok(item);
  assert.equal(item.platform, 'radio-browser');
  assert.equal(item.id, stationFixture.stationuuid);
  assert.equal(item.title, '101 SMOOTH JAZZ');
  assert.equal(item.artist, 'The United States Of America');
  assert.equal(item.cover, 'http://101smoothjazz.com/favicon.ico');
  assert.equal(item.type, 'music');
  assert.equal(item.playable, true);
  assert.equal(item.duration, undefined);
  assert.deepEqual(item.extra, {
    urlResolved: 'http://jking.cdnstream1.com/b22139_128mp3',
    homepage: 'http://101smoothjazz.com/',
    tags: ['easy listening', 'jazz', 'smooth jazz'],
    country: 'The United States Of America',
    codec: 'MP3',
    bitrate: 192,
  });
});

test('mapStation falls back to the original url and tags when resolved data is missing', () => {
  const item = mapStation({
    stationuuid: 'abc',
    name: 'Tag Only',
    url: 'https://example.com/live.ogg',
    tags: 'lofi, chill',
    bitrate: 0,
    favicon: 'data:image/png;base64,AAAA',
    homepage: 'not-a-url',
  });
  assert.ok(item);
  assert.equal(item.artist, 'lofi, chill');
  assert.equal(item.cover, undefined);
  assert.equal(item.playable, true);
  assert.equal(item.extra?.urlResolved, 'https://example.com/live.ogg');
  assert.equal(item.extra?.homepage, undefined);
  assert.equal(item.extra?.bitrate, undefined);
});

test('mapStation marks stations without a stream as unplayable', () => {
  const item = mapStation({ stationuuid: 'abc', name: 'Broken' });
  assert.ok(item);
  assert.equal(item.playable, false);
  assert.deepEqual(item.extra, { tags: [] });
});

test('mapStation skips rows without a stable id or name', () => {
  assert.equal(mapStation(null), null);
  assert.equal(mapStation('nope'), null);
  assert.equal(mapStation({ name: 'No id' }), null);
  assert.equal(mapStation({ stationuuid: 'id-only' }), null);
  assert.equal(mapStation({ stationuuid: '  ', name: 'Blank id' }), null);
});

test('parseTags trims, deduplicates case-insensitively and accepts arrays', () => {
  assert.deepEqual(parseTags('Jazz, jazz,  Chill ,,JAZZ '), ['Jazz', 'Chill']);
  assert.deepEqual(parseTags(['Jazz', 'jazz', 'Pop']), ['Jazz', 'Pop']);
  assert.deepEqual(parseTags(undefined), []);
});

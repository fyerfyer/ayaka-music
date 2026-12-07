import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import {
  buildMprisMetadata,
  coverCachePath,
  toMprisPlaybackStatus,
} from './mpris.js';
import type { PlayerSnapshot } from './player/index.js';

function snapshot(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    state: 'playing',
    track: {
      platform: 'netease-music',
      id: '123',
      title: 'ラプラスショコラ',
      artist: '瀬戸島灿八',
      cover: 'https://example.com/cover.jpg',
      duration: 240,
      source: 'stream',
      type: 'music',
    },
    position: 42,
    duration: 240,
    volume: 80,
    error: null,
    ...overrides,
  };
}

const libraryTrack: MusicItem = {
  platform: 'netease-music',
  id: '123',
  title: 'ラプラスショコラ',
  artist: '瀬戸島灿八',
  album: 'Test Album',
  cover: 'https://example.com/cover.jpg',
  duration: 240,
};

test('toMprisPlaybackStatus 把 loading 归入 Paused，空闲归入 Stopped', () => {
  assert.equal(toMprisPlaybackStatus('playing'), 'Playing');
  assert.equal(toMprisPlaybackStatus('paused'), 'Paused');
  assert.equal(toMprisPlaybackStatus('loading'), 'Paused');
  assert.equal(toMprisPlaybackStatus('idle'), 'Stopped');
  assert.equal(toMprisPlaybackStatus('stopped'), 'Stopped');
  assert.equal(toMprisPlaybackStatus('error'), 'Stopped');
});

test('buildMprisMetadata 输出 GNOME 需要的 title/artist 数组/时长/封面', () => {
  const metadata = buildMprisMetadata({
    snapshot: snapshot(),
    track: libraryTrack,
    trackId: '/org/node/mediaplayer/ayaka/track/abc',
    artUrl: 'file:///tmp/cover.img',
  });

  assert.equal(metadata['mpris:trackid'], '/org/node/mediaplayer/ayaka/track/abc');
  assert.equal(metadata['xesam:title'], 'ラプラスショコラ');
  assert.deepEqual(metadata['xesam:artist'], ['瀬戸島灿八']);
  assert.equal(metadata['xesam:album'], 'Test Album');
  assert.equal(metadata['mpris:length'], 240_000_000);
  assert.equal(metadata['mpris:artUrl'], 'file:///tmp/cover.img');
});

test('buildMprisMetadata 优先使用 player 实际时长，缺失时不写 length', () => {
  const withActual = buildMprisMetadata({
    snapshot: snapshot({ duration: 123.4 }),
    track: libraryTrack,
    trackId: '/track/a',
  });
  assert.equal(withActual['mpris:length'], 123_400_000);

  const noDuration = buildMprisMetadata({
    snapshot: snapshot({ duration: null, track: { ...snapshot().track!, duration: undefined } }),
    track: undefined,
    trackId: '/track/b',
  });
  assert.equal(noDuration['mpris:length'], undefined);
  assert.equal(noDuration['xesam:album'], undefined);
});

test('buildMprisMetadata 无当前曲目时返回空对象', () => {
  assert.deepEqual(
    buildMprisMetadata({ snapshot: snapshot({ track: null }), trackId: '/track/a' }),
    {},
  );
});

test('coverCachePath 按 platform/id 稳定且在 dataDir 下', () => {
  const a = coverCachePath('/repo/data', 'bilibili', 'BV1xx');
  const b = coverCachePath('/repo/data', 'bilibili', 'BV1xx');
  const c = coverCachePath('/repo/data', 'bilibili', 'BV1yy');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(a.startsWith('/repo/data/cache/mpris/'));
  assert.ok(a.endsWith('.img'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TasteService } from './index.js';
import { buildAutoProfile, type AutoProfileLibrary } from './auto.js';

function tempTaste(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-taste-'));
  fs.writeFileSync(
    path.join(dir, 'profile.md'),
    [
      '# 我的音乐口味',
      '',
      '## 核心偏好',
      '- 女声术曲翻唱，高能电子',
      '',
      '## 不喜欢 / 排除',
      '- 不要合成音原曲',
      '- 不要伴奏、卡拉OK',
      '- 男声例外：男声例外',
      '',
      '## 发现倾向',
      '- 每次 30% 新艺人，同一艺人最多 2 首',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(dir, 'artists.md'),
    ['# 喜欢', '', '## Alpha', '- 为什么：清亮', '', '## Beta', '- 为什么：甜'].join('\n'),
  );
  fs.writeFileSync(path.join(dir, 'scenes.md'), '# 场景\n\n## 术力口\n- 歌ってみた');
  return dir;
}

test('TasteService：解析喜欢艺人、男声例外、排除项与探索比例', () => {
  const svc = new TasteService({ dirs: [tempTaste()] });
  const profile = svc.get();
  assert.deepEqual(profile.favoriteArtists, ['Alpha', 'Beta']);
  assert.deepEqual(profile.maleExceptions, ['男声例外']);
  assert.equal(profile.exclusions.synthetic, true);
  assert.equal(profile.exclusions.instrumental, true);
  assert.equal(profile.exclusions.male, false);
  assert.equal(profile.explorationRatio, 0.3);
  assert.equal(profile.maxPerArtist, 2);
  assert.ok(svc.isFavorite('Alpha'));
  assert.ok(svc.isMaleException('男声例外'));
  const prompt = svc.renderPrompt().join('\n');
  assert.match(prompt, /Alpha/);
  assert.match(prompt, /30%/);
  assert.match(prompt, /合成音原曲/);
});

test('buildAutoProfile：时间衰减 + 歌单/下载/反馈加权', () => {
  const library: AutoProfileLibrary = {
    recentHistory: () => [
      { platform: 'p', track_id: '1', played_at: '2026-11-25 00:00:00', track: { title: 'a', artist: 'Alpha' } },
      { platform: 'p', track_id: '2', played_at: '2026-01-01 00:00:00', track: { title: 'b', artist: 'Beta' } },
    ],
    listPlaylists: () => [{ id: 1, name: 'x' }],
    getPlaylistItems: () => [{ platform: 'p', id: '3', title: 'c', artist: 'Alpha' }],
    listDownloads: () => [{ platform: 'p', track_id: '4', status: 'done' }],
    getTrack: () => ({ platform: 'p', id: '4', title: 'd', artist: 'おもちぇ' }),
    getAudioProfile: () => ({
      profile_json: JSON.stringify({ bpm: 150, styleTags: ['eurobeat'], moods: ['energetic'] }),
    }),
    listFeedback: () => [{ platform: 'p', track_id: '5', sentiment: 1 }],
  };
  const profile = buildAutoProfile(library, Date.parse('2026-11-25T00:00:00Z'));
  assert.equal(profile.topArtists[0]?.name, 'おもちぇ');
  assert.ok(profile.topArtists.some((artist) => artist.name === 'おもちぇ'));
  assert.equal(profile.audio.bpmMedian, 150);
  assert.deepEqual(profile.audio.styles, ['eurobeat']);
  assert.deepEqual(profile.audio.likedStyles, ['eurobeat']);
  assert.equal(profile.liked[0]?.platform, 'p');
  assert.equal(profile.liked[0]?.id, '5');
  assert.deepEqual(profile.liked[0]?.styles, ['eurobeat']);
  assert.equal(profile.recentTracks[0]?.platform, 'p');
});

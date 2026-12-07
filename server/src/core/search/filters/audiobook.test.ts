import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterAudiobookNoise, isAudiobookNoise } from './audiobook.js';
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';

test('isAudiobookNoise：命中听书/广播剧/章节类标题', () => {
  assert.equal(isAudiobookNoise('《三体》有声书 全集'), true);
  assert.equal(isAudiobookNoise('三体 广播剧 第一季'), true);
  assert.equal(isAudiobookNoise('某某小说 第12章'), true);
  assert.equal(isAudiobookNoise('睡前故事 助眠电台'), true);
  assert.equal(isAudiobookNoise('【ASMR】耳语哄睡'), true);
});

test('isAudiobookNoise：正常歌曲/歌手名不误伤', () => {
  assert.equal(isAudiobookNoise('夜に駆ける'), false);
  assert.equal(isAudiobookNoise('回る空うさぎ'), false);
  assert.equal(isAudiobookNoise('「名前のない怪物」English ver.'), false);
  assert.equal(isAudiobookNoise('第六感'), false);
});

test('isAudiobookNoise：播客的「第 N 集」不按听书章节过滤，强噪音仍命中', () => {
  assert.equal(isAudiobookNoise('第 12 集：深夜电台', { podcast: true }), false);
  assert.equal(isAudiobookNoise('第 12 集：深夜电台'), true);
  assert.equal(isAudiobookNoise('第 12 集：有声书 演播', { podcast: true }), true);
});

test('filterAudiobookNoise：MusicItem 与 ArtistItem 通用（频道/歌手名同样过滤），计数准确', () => {
  const songs: MusicItem[] = [
    { platform: 'p', id: '1', title: '夜に駆ける', artist: 'a' },
    { platform: 'p', id: '2', title: '《三体》有声书 全集', artist: 'a' },
  ];
  const artists: ArtistItem[] = [
    { platform: 'p', id: '9', name: '日文翻唱电台' },
    { platform: 'p', id: '8', name: '某某广播剧社' },
  ];
  const r1 = filterAudiobookNoise(songs);
  assert.deepEqual(
    r1.items.map((i) => i.id),
    ['1'],
  );
  assert.equal(r1.filteredCount, 1);
  const r2 = filterAudiobookNoise(artists);
  assert.deepEqual(
    r2.items.map((i) => i.id),
    ['9'],
  );
  assert.equal(r2.filteredCount, 1);
});

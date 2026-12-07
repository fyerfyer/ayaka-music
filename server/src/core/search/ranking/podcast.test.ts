import { test } from 'node:test';
import assert from 'node:assert/strict';
import { podcastIntentScore } from './podcast.js';

const item = (title: string, album?: string, artist = '') => ({
  platform: 'netease-podcast',
  id: title,
  title,
  artist,
  ...(album ? { album } : {}),
});

test('podcastIntentScore：儿童/睡前/有声书降权', () => {
  assert.ok(podcastIntentScore(item('金灿灿的向日葵', '儿童故事|童话|陪伴|安抚|哄睡')) < 0);
  assert.ok(podcastIntentScore(item('睡前故事：向日葵')) < 0);
  assert.ok(podcastIntentScore(item('三体', '有声书')) < 0);
});

test('podcastIntentScore：歌ってみた/cover/歌枠/歌曲合集加分', () => {
  assert.ok(podcastIntentScore(item('Aliceを歌ってみた', '日本唱见向日葵')) > 0);
  assert.ok(podcastIntentScore(item('Snow halation (Cover)', 'vtuber相关歌曲合集')) > 0);
  assert.ok(podcastIntentScore(item('歌枠 2026', '歌枠')) > 0);
});

test('podcastIntentScore：普通节目保持中性', () => {
  assert.equal(podcastIntentScore(item('向日葵', '粽有千言万语')), 0);
});

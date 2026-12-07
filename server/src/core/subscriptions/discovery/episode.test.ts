import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { collectEpisodeChannels } from './episode.js';

function episode(
  id: string,
  title: string,
  album: string,
  artist = '上传者',
  artistId = album,
): MusicItem {
  return {
    platform: 'netease-podcast',
    id,
    title,
    artist,
    album,
    artistId,
    type: 'podcast',
  };
}

test('collectEpisodeChannels：频道名命中 + 多条单集证据进入结果', () => {
  const out = collectEpisodeChannels('向日葵', [], [
    episode('1', 'Aliceを歌ってみた by向日葵', '日本唱见向日葵', '蛯沢真东'),
    episode('2', 'OVERを歌ってみた by向日葵', '日本唱见向日葵', '蛯沢真东'),
    episode('3', '向日葵 Free 歌ってみた', '初心者', '今天吃墨西哥咖啡包'),
    episode('4', '向日葵 cover', '初心者', '今天吃墨西哥咖啡包'),
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0]?.name, '日本唱见向日葵');
  assert.equal(out[0]?.matchCount, 2);
  assert.equal(out[0]?.albumHit, true);
  assert.equal(out[0]?.ownerName, '蛯沢真东');
  assert.equal(out[1]?.name, '初心者');
  assert.equal(out[1]?.albumHit, false);
});

test('collectEpisodeChannels：频道名去【自用】后精确匹配，即使标题不含名字也保留', () => {
  const out = collectEpisodeChannels('示例企划', [], [
    episode('1', '[歌枠]10.示例曲 - 示例歌手 covered by 示例唱见', '【自用】示例企劃', '示例上传者'),
    episode('2', 'プレイ covered by 示例唱见', '【自用】示例企劃', '示例上传者'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.name, '【自用】示例企劃');
  assert.equal(out[0]?.albumStrongHit, true);
  assert.equal(out[0]?.matchCount, 0);
});

test('collectEpisodeChannels：只提到一次的综合频道不算证据', () => {
  const out = collectEpisodeChannels('サンプルアーティスト', [], [
    episode('1', '【サンプルアーティスト】I am Your Treasure Box', '【日语丨ACG音乐】来世愿生二次元', 'Sakura雫'),
  ]);
  assert.equal(out.length, 0);
});

test('collectEpisodeChannels：别名参与匹配', () => {
  const out = collectEpisodeChannels('示例艺人', ['サンプルアーティスト'], [
    episode('1', 'サンプルアーティスト - Ahoy', 'vtuber相关歌曲合集', '衣衣衣衣衣酱'),
    episode('2', 'サンプルアーティスト - ミュージック・アワー', 'vtuber相关歌曲合集', '衣衣衣衣衣酱'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.name, 'vtuber相关歌曲合集');
  assert.equal(out[0]?.matchCount, 2);
});

test('collectEpisodeChannels：单字别名不做 albumHit，避免「听见花开」这类误命中', () => {
  const out = collectEpisodeChannels('向日葵', ['花'], [
    episode('1', '向日葵的温度.', '米莉.听见花开', '米莉姑娘'),
  ]);
  assert.equal(out.length, 0);
});

test('collectEpisodeChannels：缺少频道字段的单集跳过', () => {
  const out = collectEpisodeChannels('向日葵', [], [
    { platform: 'netease-podcast', id: '1', title: '向日葵', artist: '', type: 'podcast' },
  ]);
  assert.equal(out.length, 0);
});

test('collectEpisodeChannels：活动时间只用 publishedAt，忽略插件私有 extra', () => {
  const items: MusicItem[] = [
    {
      ...episode('1', 'Aliceを歌ってみた by向日葵', '日本唱见向日葵'),
      publishedAt: 1_700_000_000,
      extra: {
        radioLastProgramCreateTime: 1_800_000_000_000,
        radioProgramCount: 1023,
        radioSubCount: 868,
      },
    },
    {
      ...episode('2', 'OVERを歌ってみた by向日葵', '日本唱见向日葵'),
      publishedAt: 1_700_000_100,
    },
  ];
  const out = collectEpisodeChannels('向日葵', [], items);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.lastPublishedAt, 1_700_000_100);
  assert.equal(out[0]?.worksCount, undefined);
  assert.equal(out[0]?.fans, undefined);
});

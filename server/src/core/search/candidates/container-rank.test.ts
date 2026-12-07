import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import { rankContainers } from './container-rank.js';

function artist(partial: Partial<ArtistItem> & Pick<ArtistItem, 'platform' | 'id' | 'name'>): ArtistItem {
  return partial;
}

test('rankContainers：同名时作品数更高的官方歌手排前，且不丢小号', () => {
  const official = artist({ platform: 'netease-music', id: 'n', name: 'Alpha', worksCount: 266 });
  const small = artist({ platform: 'bilibili', id: 'b', name: 'Alpha', worksCount: 3 });
  const ranked = rankContainers([small, official], 'Alpha');
  assert.deepEqual(ranked.map((item) => item.id), ['n', 'b']);
});

test('rankContainers：精确名优先于“前缀 + 另一个名字”的高粉号', () => {
  const exact = artist({ platform: 'netease-music', id: 'exact', name: '向日葵', worksCount: 65 });
  const prefix = artist({
    platform: 'bilibili',
    id: 'prefix',
    name: '向日葵なっつofficial',
    fans: 64_803,
    worksCount: 435,
  });
  const ranked = rankContainers([prefix, exact], '向日葵');
  assert.deepEqual(ranked.map((item) => item.id), ['exact', 'prefix']);
});

test('rankContainers：别名精确命中可排到同名小号前', () => {
  const official = artist({
    platform: 'netease-music',
    id: 'marine',
    name: 'サンプルアーティスト',
    aliases: ['示例艺人'],
    worksCount: 83,
  });
  const small = artist({ platform: 'bilibili', id: 'small', name: '示例艺人', worksCount: 0, fans: 19 });
  const ranked = rankContainers([small, official], '示例艺人');
  assert.equal(ranked[0]?.id, 'marine');
  assert.equal(ranked[1]?.id, 'small');
});

test('rankContainers：上传者与账号名不一致的粉丝电台被降权', () => {
  const official = artist({
    platform: 'netease-music',
    id: 'marine',
    name: 'サンプルアーティスト',
    aliases: ['示例艺人'],
    worksCount: 83,
  });
  const fanRadio = artist({
    platform: 'netease-podcast',
    id: 'fan',
    name: '示例艺人Marine',
    ownerName: '帕里s',
    worksCount: 4,
    fans: 1015,
  });
  const ranked = rankContainers([fanRadio, official], '示例艺人');
  assert.equal(ranked[0]?.id, 'marine');
  assert.equal(ranked[1]?.id, 'fan');
});

test('rankContainers：Official 后缀按频道后缀处理，不被普通同名小号压过', () => {
  const official = artist({
    platform: 'bilibili',
    id: 'official',
    name: '示例频道_Official',
    worksCount: 329,
    fans: 2_050_597,
  });
  const small = artist({
    platform: 'bilibili',
    id: 'small',
    name: '示例频道',
    worksCount: 0,
    fans: 19,
  });
  const ranked = rankContainers([small, official], '示例频道');
  assert.equal(ranked[0]?.id, 'official');
});

test('rankContainers：类别查询没有明显名字命中时保持原顺序', () => {
  const first = artist({ platform: 'bilibili', id: 'a', name: 'A频道', fans: 1 });
  const second = artist({ platform: 'bilibili', id: 'b', name: 'B频道', fans: 100_000 });
  const ranked = rankContainers([first, second], '歌ってみた');
  assert.deepEqual(ranked.map((item) => item.id), ['a', 'b']);
});

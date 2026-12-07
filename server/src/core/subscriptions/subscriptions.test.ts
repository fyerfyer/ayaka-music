import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.js';
import { SubscriptionStore } from './store.js';
import { SubscriptionPoller } from './poller.js';
import { SubscriptionService } from './service.js';
import { Library } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

function item(id: string, title: string, publishedAt: number, artist = 'Alpha'): MusicItem {
  return {
    platform: 'netease-podcast',
    id,
    title,
    artist,
    duration: 200,
    publishedAt,
    type: 'podcast',
  };
}

function fakeManager(items: Record<string, MusicItem[]>): PluginManager {
  return {
    subscriptionTargetKind: () => 'podcast_channel',
    getLatestItems: async (target: { platform: string; id: string }, limit: number) => ({
      isEnd: true,
      data: (items[target.id] ?? []).slice(0, limit),
    }),
  } as unknown as PluginManager;
}

function fakeLibrary(): Library {
  return {
    upsertTrack: () => undefined,
    upsertTracks: () => undefined,
    getTrack: () => null,
    getTracks: (keys: Array<{ platform: string; id: string }>) => keys.map(() => null),
  } as unknown as Library;
}

const config = {
  enabled: true,
  pollIntervalMin: 30,
  bootstrapLimit: 20,
  fetchLimit: 50,
  retentionDays: 180,
  requestGapMs: 0,
};

test('SubscriptionStore/Service：人物组、订阅与更新流', () => {
  const db = openStore(':memory:');
  const store = new SubscriptionStore(db);
  const service = new SubscriptionService({
    store,
    manager: fakeManager({}),
    library: fakeLibrary(),
  });
  const group = service.createGroup({ name: 'Alpha' });
  const sub = store.addSubscription({
    groupId: group.id,
    platform: 'netease-podcast',
    kind: 'podcast_channel',
    targetId: '123',
    name: 'Alpha 电台',
    nextCheckAt: new Date(0).toISOString(),
  });
  store.insertUpdate({
    subscription_id: sub.id,
    group_id: group.id,
    platform: 'netease-podcast',
    track_id: 'p1',
    published_at: 1_700_000_000,
    title: 'サンプル曲 歌ってみた',
    artist: 'Alpha',
    cover: null,
    duration: 200,
    work_key: 'サンプル曲',
    duplicate_of: null,
    content_kind: 'music',
    music_score: 0.9,
    read_at: null,
  });
  const overview = service.overview();
  assert.equal(overview.groups.length, 1);
  assert.equal(overview.groups[0]!.unreadCount, 1);
  assert.equal(overview.groups[0]!.targets[0]!.unreadCount, 1);
  assert.equal(overview.unreadTotal, 1);
  assert.equal(service.updates().length, 1);
  service.markRead({ all: true, groupId: group.id });
  assert.equal(service.overview().unreadTotal, 0);
  db.close();
});

test('SubscriptionService.overview：未分组来源也带自己的 unreadCount', () => {
  const db = openStore(':memory:');
  const store = new SubscriptionStore(db);
  const service = new SubscriptionService({
    store,
    manager: fakeManager({}),
    library: fakeLibrary(),
  });
  const sub = store.addSubscription({
    groupId: null,
    platform: 'bilibili',
    kind: 'up',
    targetId: '42',
    name: '示例频道',
  });
  store.insertUpdate({
    subscription_id: sub.id,
    group_id: null,
    platform: 'bilibili',
    track_id: 'BV1',
    published_at: 1_700_000_000,
    title: '新投稿',
    artist: '示例频道',
    cover: null,
    duration: 200,
    work_key: '新投稿',
    duplicate_of: null,
    content_kind: 'music',
    music_score: 0.9,
    read_at: null,
  });
  const overview = service.overview();
  assert.equal(overview.standalone.length, 1);
  assert.equal(overview.standalone[0]!.unreadCount, 1);
  assert.equal(overview.unreadTotal, 1);
  db.close();
});

test('SubscriptionPoller：首次 bootstrap 已读，新条目未读，旧补录已读', async () => {
  const db = openStore(':memory:');
  const store = new SubscriptionStore(db);
  const data = {
    '100': [item('p1', 'ヴァンパイア 歌ってみた', 1_700_000_000)],
  };
  const poller = new SubscriptionPoller({
    store,
    manager: fakeManager(data),
    library: fakeLibrary(),
    config: () => config,
  });
  const group = store.createGroup({ name: 'Alpha' });
  const sub = store.addSubscription({
    groupId: group.id,
    platform: 'netease-podcast',
    kind: 'podcast_channel',
    targetId: '100',
    name: 'Alpha 电台',
  });
  await poller.checkOne(sub.id);
  let updates = store.listUpdates();
  assert.equal(updates.length, 1);
  assert.notEqual(updates[0]!.read_at, null);
  assert.equal(store.unreadCounts().get(group.id) ?? 0, 0);

  data['100'] = [item('p2', '群青 歌ってみた', 1_700_000_100), ...data['100']];
  await poller.checkOne(sub.id);
  updates = store.listUpdates();
  assert.equal(updates.length, 2);
  assert.equal(updates.find((row) => row.track_id === 'p2')!.read_at, null);
  assert.equal(store.unreadCounts().get(group.id), 1);

  // 旧补录（发布时间低于水位）插入但不再标未读。
  data['100'] = [item('p0', '夜に駆ける 歌ってみた', 1_600_000_000), ...data['100']];
  await poller.checkOne(sub.id);
  updates = store.listUpdates();
  assert.equal(updates.find((row) => row.track_id === 'p0')!.read_at !== null, true);
  assert.equal(store.unreadCounts().get(group.id), 1);
  db.close();
});

test('SubscriptionPoller：同人物组跨源同内容只保留主更新', async () => {
  const db = openStore(':memory:');
  const store = new SubscriptionStore(db);
  const shared: MusicItem = {
    platform: 'netease-podcast',
    id: 'n1',
    title: 'サンプル曲 歌ってみた',
    artist: 'Alpha',
    duration: 200,
    publishedAt: 1_700_000_000,
    type: 'podcast',
  };
  const bili: MusicItem = {
    platform: 'bilibili',
    id: 'BV1xx',
    title: 'サンプル曲 / Alpha【歌ってみた】',
    artist: 'Alpha',
    duration: 202,
    publishedAt: 1_700_000_100,
  };
  const poller = new SubscriptionPoller({
    store,
    manager: fakeManager({ n: [shared], b: [bili] }),
    library: fakeLibrary(),
    config: () => config,
  });
  const group = store.createGroup({ name: 'Alpha' });
  const netease = store.addSubscription({
    groupId: group.id,
    platform: 'netease-podcast',
    kind: 'podcast_channel',
    targetId: 'n',
    name: '网易云频道',
  });
  const bilibili = store.addSubscription({
    groupId: group.id,
    platform: 'bilibili',
    kind: 'up',
    targetId: 'b',
    name: 'B 站 UP',
  });
  await poller.checkOne(netease.id);
  await poller.checkOne(bilibili.id);
  const primaries = store.listUpdates();
  assert.equal(primaries.length, 1);
  const duplicates = store.listDuplicates(primaries[0]!.id);
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0]!.platform, 'bilibili');
  db.close();
});

test('SubscriptionService：更新流批量取曲目/重复项，markRead 展开重复项', () => {
  const db = openStore(':memory:');
  const store = new SubscriptionStore(db);
  const library = new Library(db);
  const service = new SubscriptionService({ store, manager: fakeManager({}), library });
  const group = service.createGroup({ name: 'Alpha' });
  const sub = store.addSubscription({
    groupId: group.id,
    platform: 'bilibili',
    kind: 'up',
    targetId: 'b1',
    name: 'Alpha 投稿',
  });
  library.upsertTracks([
    {
      platform: 'bilibili',
      id: 'BV1',
      title: 'サンプル曲',
      artist: 'Alpha',
      cover: 'https://example.com/BV1.jpg',
      duration: 201,
      extra: { bvid: 'BV1' },
    },
    {
      platform: 'netease-podcast',
      id: 'p1',
      title: 'サンプル曲 歌ってみた',
      artist: 'Alpha',
      duration: 200,
      type: 'podcast',
    },
  ]);

  const primary = store.insertUpdate({
    subscription_id: sub.id,
    group_id: group.id,
    platform: 'bilibili',
    track_id: 'BV1',
    published_at: 1_700_000_000,
    title: 'サンプル曲',
    artist: 'Alpha',
    cover: null,
    duration: 201,
    work_key: 'サンプル曲',
    duplicate_of: null,
    content_kind: 'music',
    music_score: 0.9,
    read_at: null,
  })!;
  const duplicate = store.insertUpdate({
    subscription_id: sub.id,
    group_id: group.id,
    platform: 'netease-podcast',
    track_id: 'p1',
    published_at: 1_700_000_100,
    title: 'サンプル曲 歌ってみた',
    artist: 'Alpha',
    cover: null,
    duration: 200,
    work_key: 'サンプル曲',
    duplicate_of: primary.id,
    content_kind: 'music',
    music_score: 0.8,
    read_at: null,
  })!;

  const updates = service.updates({ groupId: group.id });
  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.track.cover, 'https://example.com/BV1.jpg');
  assert.deepEqual(updates[0]!.track.extra, { bvid: 'BV1' });
  assert.equal(updates[0]!.source_count, 2);
  assert.deepEqual(updates[0]!.alternatives.map((row) => row.track_id), ['p1']);

  // markRead 一次查询拿到重复项并一起标已读
  assert.equal(service.markRead({ ids: [primary.id] }), 2);
  assert.notEqual(store.getUpdate(primary.id)!.read_at, null);
  assert.notEqual(store.getUpdate(duplicate.id)!.read_at, null);
  db.close();
});

test('SubscriptionPoller：无 publishTime 的源首次常规轮询回填已读，之后才未读', async () => {
  const db = openStore(':memory:');
  const store = new SubscriptionStore(db);
  const noDate = (id: string, title: string): MusicItem => ({
    platform: 'netease-music',
    id,
    title,
    artist: 'Alpha',
    duration: 200,
  });
  const data: Record<string, MusicItem[]> = { '300': [noDate('p1', 'A')] };
  const poller = new SubscriptionPoller({
    store,
    manager: fakeManager(data),
    library: fakeLibrary(),
    config: () => config,
  });
  const sub = store.addSubscription({
    groupId: null,
    platform: 'netease-music',
    kind: 'artist',
    targetId: '300',
    name: 'Alpha',
  });
  await poller.checkOne(sub.id);
  assert.equal(store.listUpdates()[0]!.read_at !== null, true);

  // 第一次常规轮询：bootstrap 后带回的旧条目全部回填已读。
  data['300'] = [noDate('p2', 'B'), noDate('p1', 'A')];
  await poller.checkOne(sub.id);
  assert.equal(store.listUpdates().find((row) => row.track_id === 'p2')!.read_at !== null, true);
  assert.equal(store.unreadCounts().get(null) ?? 0, 0);

  // 回填完成后，新首次出现的条目才标未读。
  data['300'] = [noDate('p3', 'C'), ...data['300']!];
  await poller.checkOne(sub.id);
  assert.equal(store.listUpdates().find((row) => row.track_id === 'p3')!.read_at, null);
  db.close();
});

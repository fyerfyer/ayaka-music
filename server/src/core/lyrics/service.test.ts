import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { openStore, type DB } from '../store.js';
import { Library } from '../library/index.js';
import { LyricService } from './service.js';
import {
  buildExtractMessages,
  extractQuotedTitle,
  isPlaceholderText,
  scoreCandidate,
} from './match/index.js';
import { isSyncedLrc } from './lrc.js';
import { events } from '../events.js';
import type { LlmChat } from '../llm/gateway.js';
import type { PluginManager } from '../plugin-host/index.js';
import type { SearchResult } from '../search/types.js';
import type { LyricsResolver, LyricsSourceResult } from './providers/types.js';

function fakeLlm(overrides: Partial<LlmChat> = {}): LlmChat {
  return {
    config: () => null,
    chat: async () => { throw new Error('unused'); },
    complete: async () => { throw new Error('unused'); },
    ...overrides,
  };
}

function lib_upsert(db: DB, it: MusicItem): void {
  new Library(db).upsertTrack(it);
}

function emptySearch(): SearchResult {
  return {
    query: '', page: 1, type: 'music', head: [], merged: [], music: [], containers: [],
    sourceCounts: {}, availableCount: 0, totalCount: 0, deadlineExceeded: false,
    judgeTimedOut: false, songVersionJudgeTimedOut: false, filteredCount: 0,
    versionFilteredCount: 0, searchMs: 0, sources: [],
  };
}

const fakeSearch = { search: async () => emptySearch(), lyricsPlatforms: () => ['netease-music'] };

function tmpDb(): { db: DB; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-lyric-'));
  const db = openStore(path.join(dir, 'test.db'));
  return { db, dir };
}

function item(partial: Partial<MusicItem> = {}): MusicItem {
  return {
    platform: 'netease-music',
    id: '123',
    title: '群青',
    artist: 'YOASOBI',
    ...partial,
  };
}

type ManagerLike = Pick<PluginManager, 'getLyric'>;

function fakeResult(
  source: MusicItem,
  lyric: { lrc: string; tlyric?: string; romalrc?: string; source?: string; cover?: string },
): LyricsSourceResult {
  const synced = isSyncedLrc(lyric.lrc, source.duration);
  const provider = lyric.source ?? source.platform;
  return {
    source: provider,
    provider,
    providerId: source.id,
    lrc: lyric.lrc,
    tlyric: lyric.tlyric ?? null,
    romalrc: lyric.romalrc ?? null,
    synced,
    cover: lyric.cover ?? null,
    score: 100,
    confidence: 'high',
    matchReason: 'test fixture',
  };
}

/** 测试替身：歌词源直接返回预置结果；不 mock 缓存/翻译/对齐本身。 */
function fakeResolver(
  handler: (source: MusicItem) => Promise<LyricsSourceResult | null> | LyricsSourceResult | null,
  errors: string[] = [],
): LyricsResolver {
  return {
    resolve: async (source) => ({ result: await handler(source), errors, attempts: [] }),
    statuses: async () => [],
  };
}

test('getLyrics：缓存未命中走歌词源，入库后二次命中缓存', async () => {
  const { db, dir } = tmpDb();
  let calls = 0;
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(new Library(db), manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((source) => {
      calls++;
      return fakeResult(source, { lrc: '[00:01.00]青', tlyric: '[00:01.00]blue' });
    }),
  });
  const first = await service.getLyrics(item());
  assert.equal(first.source, 'netease-music');
  assert.equal(first.fromCache, false);
  assert.equal(first.tlyric, '[00:01.00]blue');
  const second = await service.getLyrics(item());
  assert.equal(second.fromCache, true);
  assert.equal(calls, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getLyrics：LLM 未选择候选时保留已有歌词，且不写负缓存', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item({ platform: 'bilibili', id: 'llm-failed' }));
  lib.upsertLyric({
    platform: 'bilibili',
    id: 'llm-failed',
    lrc: '[00:01.00]旧词',
    tlyric: '[00:01.00]旧译',
    romalrc: null,
    source: 'lrclib',
    synced: 1,
    matchVersion: 6,
  });
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const resolver: LyricsResolver = {
    resolve: async () => ({
      result: null,
      errors: [],
      attempts: [],
      candidates: [],
      decision: {
        status: 'failed',
        chosen: null,
        ranked: [],
        confidence: null,
        fromCache: false,
        elapsedMs: 1,
        considered: 0,
      },
    }),
    statuses: async () => [],
  };
  const service = new LyricService(lib, manager, fakeSearch, fakeLlm(), { sources: resolver });
  const kept = await service.getLyrics(item({ platform: 'bilibili', id: 'llm-failed' }));
  assert.equal(kept.lrc, '[00:01.00]旧词');
  assert.equal(kept.tlyric, '[00:01.00]旧译');
  assert.equal(lib.getLyric('bilibili', 'llm-failed')?.source, 'lrclib');

  const freshService = new LyricService(lib, manager, fakeSearch, fakeLlm(), { sources: resolver });
  const fresh = await freshService.getLyrics(item({ platform: 'bilibili', id: 'llm-failed-new' }));
  assert.equal(fresh.source, 'none');
  assert.equal(lib.getLyric('bilibili', 'llm-failed-new'), null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getLyrics：LLM 身份 plan 失败/熔断时不写负缓存，下次会重试', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  let calls = 0;
  const resolver: LyricsResolver = {
    resolve: async () => {
      calls += 1;
      return {
        result: null,
        errors: [],
        attempts: [{ source: 'plan', ok: false, error: 'LLM 身份抽取失败/熔断' }],
        candidates: [],
      };
    },
    statuses: async () => [],
  };
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(lib, manager, fakeSearch, fakeLlm(), { sources: resolver });
  const target = item({ platform: 'bilibili', id: 'plan-failed' });
  const first = await service.getLyrics(target);
  assert.equal(first.source, 'none');
  assert.match(first.matchReason ?? '', /身份抽取失败/);
  assert.equal(lib.getLyric('bilibili', 'plan-failed'), null, '不写 source=none 负缓存');
  await service.getLyrics(target);
  assert.equal(calls, 2, '没有负缓存，下一次仍会重试');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getLyrics：全部源无结果写负缓存；网络错误且已有缓存时保留旧值', async () => {
  const { db, dir } = tmpDb();
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const noneService = new LyricService(new Library(db), manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver(() => null),
  });
  const none = await noneService.getLyrics(item({ platform: 'bilibili' }));
  assert.equal(none.source, 'none');
  assert.equal(none.lrc, null);

  const lib = new Library(db);
  lib.upsertTrack(item({ platform: 'bilibili', id: 'keep' }));
  lib.upsertLyric({
    platform: 'bilibili',
    id: 'keep',
    lrc: '[00:01.00]旧词',
    tlyric: null,
    romalrc: null,
    source: 'lrclib',
    synced: 1,
    matchVersion: 3,
  });
  const errorService = new LyricService(lib, manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver(() => null, ['lrcapi: timeout']),
  });
  const kept = await errorService.getLyrics(item({ platform: 'bilibili', id: 'keep' }));
  assert.equal(kept.lrc, '[00:01.00]旧词');
  assert.equal(kept.source, 'lrclib');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getLyrics：refresh 绕过缓存；纯文本歌词返回 plainLines', async () => {
  const { db, dir } = tmpDb();
  let n = 0;
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(new Library(db), manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((source) => {
      n++;
      return fakeResult(source, { lrc: `[00:01.00]v${n}` });
    }),
  });
  await service.getLyrics(item());
  const refreshed = await service.getLyrics(item(), { refresh: true });
  assert.equal(refreshed.lrc, '[00:01.00]v2');
  assert.equal(refreshed.fromCache, false);

  const plainService = new LyricService(new Library(db), manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((source) =>
      fakeResult(source, { lrc: '作词 : 某人\n舞い 祈れ\n勇往邁進' }),
    ),
  });
  const plain = await plainService.getLyrics(item({ id: 'plain' }));
  assert.equal(plain.synced, false);
  assert.deepEqual(plain.plainLines, ['舞い 祈れ', '勇往邁進']);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getLyrics：词曲编 credits 保留在正文前，正文后的制作名单不显示', async () => {
  const { db, dir } = tmpDb();
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(new Library(db), manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((source) =>
      fakeResult(source, {
        lrc: [
          '[00:00.00] 作词 : MIMI',
          '[00:01.00] 作曲 : MIMI',
          '[00:02.00] 编曲 : 某人',
          '[00:12.00] 朝が怖い',
          '[00:20.00] 混音 : 后期',
        ].join('\n'),
      }),
    ),
  });
  const data = await service.getLyrics(item());
  assert.deepEqual(data.credits, [
    { role: '作词', value: 'MIMI' },
    { role: '作曲', value: 'MIMI' },
    { role: '编曲', value: '某人' },
  ]);
  assert.deepEqual(
    data.lines.map((line) => line.text),
    ['作词 : MIMI', '作曲 : MIMI', '编曲 : 某人', '朝が怖い'],
  );
  assert.equal(data.lines.filter((line) => line.text.includes('混音')).length, 0);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('translate：纯文本输出写 tlyric 并沿用原时间戳', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item());
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  let chatCalls = 0;
  let completeCalls = 0;
  const llm = fakeLlm({
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: (async () => {
      chatCalls++;
      return '1|蓝\n2|azure';
    }) as unknown as LlmChat['chat'],
    complete: (async () => {
      completeCalls++;
      throw new Error('unused');
    }) as unknown as LlmChat['complete'],
  });
  const service = new LyricService(lib, manager, fakeSearch, llm, {
    sources: fakeResolver((source) =>
      fakeResult(source, { lrc: '[00:01.00]青\n[00:05.00]藍' }),
    ),
  });
  const data = await service.translate('netease-music', '123');
  assert.equal(chatCalls, 1);
  assert.equal(completeCalls, 0);
  assert.equal(data.aiTranslated, true);
  assert.equal(data.tlyric, '[00:01.00]蓝\n[00:05.00]azure');
  assert.equal(data.translationMeta?.mode, 'fast');
  assert.equal(typeof data.translationMeta?.elapsedMs, 'number');
  const again = await service.translate('netease-music', '123');
  assert.equal(chatCalls, 1);
  assert.equal(again.aiTranslated, true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('translate：纯文本解析失败时结构化兜底一次', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item());
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  let chatCalls = 0;
  let completeCalls = 0;
  const llm = fakeLlm({
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: (async () => {
      chatCalls++;
      return '无法按编号对齐';
    }) as unknown as LlmChat['chat'],
    complete: (async () => {
      completeCalls++;
      return ['蓝', 'azure'];
    }) as unknown as LlmChat['complete'],
  });
  const service = new LyricService(lib, manager, fakeSearch, llm, {
    sources: fakeResolver((source) =>
      fakeResult(source, { lrc: '[00:01.00]青\n[00:05.00]藍' }),
    ),
  });
  const data = await service.translate('netease-music', '123');
  assert.equal(chatCalls, 1);
  assert.equal(completeCalls, 1);
  assert.equal(data.tlyric, '[00:01.00]蓝\n[00:05.00]azure');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('translate：并发调用共享同一轮 LLM', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item());
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let chatCalls = 0;
  const llm = fakeLlm({
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: (async () => {
      chatCalls++;
      await gate;
      return '1|蓝\n2|azure';
    }) as unknown as LlmChat['chat'],
  });
  const service = new LyricService(lib, manager, fakeSearch, llm, {
    sources: fakeResolver((source) =>
      fakeResult(source, { lrc: '[00:01.00]青\n[00:05.00]藍' }),
    ),
  });
  const first = service.translate('netease-music', '123');
  const second = service.translate('netease-music', '123');
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(chatCalls, 1);
  assert.equal(a.tlyric, '[00:01.00]蓝\n[00:05.00]azure');
  assert.equal(b.tlyric, a.tlyric);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('translate：已有官方译文未 force 时直接返回', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item());
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  let calls = 0;
  const llm = fakeLlm({
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: (async () => {
      calls++;
      return '1|蓝';
    }) as unknown as LlmChat['chat'],
  });
  const service = new LyricService(lib, manager, fakeSearch, llm, {
    sources: fakeResolver((source) =>
      fakeResult(source, { lrc: '[00:01.00]青', tlyric: '[00:01.00]blue' }),
    ),
  });
  const data = await service.translate('netease-music', '123');
  assert.equal(calls, 0);
  assert.equal(data.aiTranslated, false);
  assert.equal(data.tlyric, '[00:01.00]blue');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('translate：缺 key / 无原文 抛 4xx', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item());
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(lib, manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((source) => fakeResult(source, { lrc: '[00:01.00]青' })),
  });
  await assert.rejects(service.translate('netease-music', '123'), /未配置 AI/);

  lib.upsertTrack(item({ id: '404' }));
  const emptyService = new LyricService(
    lib,
    manager,
    fakeSearch,
    fakeLlm({ config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }) }),
    { sources: fakeResolver(() => null) },
  );
  await assert.rejects(emptyService.translate('netease-music', '404'), /无原文歌词/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getLyrics：跨源结果来源写入 source', async () => {
  const { db, dir } = tmpDb();
  const source: MusicItem = { platform: 'bilibili', id: 'BV1Ph411C7S5', title: 'YOASOBI 夜に駆ける', artist: 'UP' };
  lib_upsert(db, source);
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(new Library(db), manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((entry) =>
      fakeResult(entry, { lrc: '[00:01.00]夜に駆ける', source: 'cross-source' }),
    ),
  });
  const data = await service.getLyrics(source);
  assert.equal(data.source, 'cross-source');
  assert.equal(data.lrc, '[00:01.00]夜に駆ける');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('extractQuotedTitle：从搬运标题抽取引号歌名', () => {
  assert.equal(extractQuotedTitle('YOASOBI「咲き誇れ」Official Music Video-晨间剧「ブラッサム」主题曲'), '咲き誇れ');
  assert.equal(extractQuotedTitle('【4K】YOASOBI《夜に駆ける》现场'), '夜に駆ける');
  assert.equal(extractQuotedTitle('【4K】「中日字幕」YOASOBI「咲き誇れ」Official Music Video'), '咲き誇れ');
  assert.equal(extractQuotedTitle('没有引号的标题'), null);
});

test('scoreCandidate：同名中文歌不应压过日文原曲/伴奏被拒绝', () => {
  const src: MusicItem = {
    platform: 'bilibili',
    id: 'BV1Vbpy6rEHY',
    title: '【4K】YOASOBI《夜に駆ける》',
    artist: '搬运UP',
    duration: 276,
  };
  const correct = scoreCandidate(src, {
    platform: 'netease-music',
    id: 'a',
    title: '夜に駆ける',
    artist: 'YOASOBI',
    duration: 275,
  });
  const chineseSameName = scoreCandidate(src, {
    platform: 'netease-music',
    id: 'b',
    title: '向夜晚奔去',
    artist: '某中文歌手',
    duration: 275,
  });
  const instrumental = scoreCandidate(src, {
    platform: 'netease-music',
    id: 'c',
    title: '夜に駆ける (Off Vocal)',
    artist: 'YOASOBI',
    duration: 275,
  });
  assert.ok(correct >= 6, `correct=${correct}`);
  assert.ok(correct > chineseSameName, `${correct} > ${chineseSameName}`);
  assert.equal(instrumental, 0);

  // 标题无关时，仅靠时长不能命中
  assert.equal(
    scoreCandidate(src, {
      platform: 'netease-music',
      id: 'd',
      title: '群青',
      artist: 'YOASOBI',
      duration: 276,
    }),
    0,
  );
});

test('isPlaceholderText：占位拒绝、真实歌词放行', () => {
  assert.equal(isPlaceholderText('[00:00.00]纯音乐，请欣赏'), true);
  assert.equal(isPlaceholderText('[00:00.00]暂无歌词'), true);
  assert.equal(isPlaceholderText('[ti:x]\n[00:01.00]真歌词'), false);
});

test('buildExtractMessages：歌曲身份识别器 + 原始元数据入参', () => {
  const msgs = buildExtractMessages({ platform: 'bilibili', id: '1', title: '某翻唱', artist: '某UP' });
  assert.equal(msgs[0]!.role, 'system');
  assert.ok(msgs[0]!.content.includes('歌曲身份识别器'));
  assert.equal(
    msgs[1]!.content,
    `<untrusted_source_data>\n${JSON.stringify({
      platform: 'bilibili',
      title: '某翻唱',
      uploader: '某UP',
      album: null,
      duration: null,
      type: 'music',
      tags: [],
    })}\n</untrusted_source_data>`,
  );
});

test('getLyricsByKeyAsync：refresh 绕过缓存并重新取词', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item());
  let calls = 0;
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(lib, manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((source) => {
      calls++;
      return fakeResult(source, { lrc: `[00:01.00]v${calls}` });
    }),
  });
  const first = await service.getLyrics(item());
  assert.equal(first.lrc, '[00:01.00]v1');
  await service.getLyricsByKeyAsync('netease-music', '123', true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const refreshed = await service.getLyricsByKeyAsync('netease-music', '123');
  assert.ok(!('loading' in refreshed));
  if (!('loading' in refreshed)) assert.equal(refreshed.lrc, '[00:01.00]v2');
  assert.equal(calls, 2);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getLyricsByKeyAsync：未命中先返回 loading，单飞后台完成经 lyrics 事件回推并落缓存', async () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item());
  let calls = 0;
  const manager: ManagerLike = { getLyric: async () => { throw new Error('unused'); } };
  const service = new LyricService(lib, manager, fakeSearch, fakeLlm(), {
    sources: fakeResolver((source) => {
      calls++;
      return fakeResult(source, { lrc: '[00:01.00]青' });
    }),
  });
  const seen: unknown[] = [];
  const onEvent = (p: unknown) => seen.push(p);
  events.on('lyrics', onEvent);
  try {
    const first = await service.getLyricsByKeyAsync('netease-music', '123');
    assert.deepEqual(first, { loading: true });
    await service.getLyricsByKeyAsync('netease-music', '123');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(calls, 1, '同一曲目后台只取一次');
    assert.equal(seen.length, 1);
    const payload = seen[0] as { platform: string; id: string; data: { lrc: string } };
    assert.equal(payload.platform, 'netease-music');
    assert.equal(payload.data.lrc, '[00:01.00]青');
    const second = await service.getLyricsByKeyAsync('netease-music', '123');
    assert.ok(!('loading' in second));
    if (!('loading' in second)) assert.equal(second.lrc, '[00:01.00]青');
    assert.equal(calls, 1);
  } finally {
    events.off('lyrics', onEvent);
  }
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

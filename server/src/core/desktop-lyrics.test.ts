import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LyricResult, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { openStore, type DB } from './store.js';
import { Library } from './library/index.js';
import { LyricService } from './lyrics/service.js';
import type { LlmChat } from './llm/gateway.js';
import { DesktopLyricsBridge, linesToPush } from './desktop-lyrics/index.js';
import { events } from './events.js';
import type { PlayerSnapshot } from './player/index.js';
import type { PluginManager } from './plugin-host/index.js';
import type { SearchResult } from './search/types.js';

function tmpDb(): { db: DB; dir: string; lib: Library } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-dl-'));
  const db = openStore(path.join(dir, 'test.db'));
  return { db, dir, lib: new Library(db) };
}

function item(id: string): MusicItem {
  return { platform: 'netease-music', id, title: `曲 ${id}`, artist: '歌手' };
}

function snapshot(platform: string, id: string, position: number): PlayerSnapshot {
  return {
    state: 'playing',
    track: { platform, id, title: `曲 ${id}`, artist: '歌手', source: 'stream' },
    position,
    duration: 100,
    volume: 100,
    error: null,
  };
}

type ManagerLike = Pick<PluginManager, 'getLyric'>;

/** 桌面桥测试用不到 AI：config() 返回 null 即跳过 LLM 路径 */
const fakeLlm: LlmChat = {
  config: () => null,
  chat: async () => { throw new Error('unused'); },
  complete: async () => { throw new Error('unused'); },
};

const manager: ManagerLike = {
  getLyric: async (): Promise<LyricResult> => ({
    lrc: '[00:01.00]一\n[00:05.00]二\n[00:09.00]三',
    tlyric: '[00:01.00]one\n[00:05.00]two\n[00:09.00]three',
  }),
};

function emptySearch(): SearchResult {
  return {
    query: '', page: 1, type: 'music', head: [], merged: [], music: [], containers: [],
    sourceCounts: {}, availableCount: 0, totalCount: 0, deadlineExceeded: false,
    judgeTimedOut: false, songVersionJudgeTimedOut: false, filteredCount: 0,
    versionFilteredCount: 0, searchMs: 0, sources: [],
  };
}

const fakeSearch = { search: async () => emptySearch(), lyricsPlatforms: () => ['netease-music'] };

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

test('parseWaylyricsWindowId：从 wmctrl -x 输出解析窗口 id', async () => {
  const { parseWaylyricsWindowId } = await import('./desktop-lyrics/index.js');
  const out = [
    '0x03c00003  0 test-host gnome-terminal-server.Gnome-terminal',
    '0x06e00004  0 test-host io.github.waylyrics.Waylyrics.io.github.waylyrics.Waylyrics',
    '',
  ].join('\n');
  assert.equal(parseWaylyricsWindowId(out), '0x06e00004');
  assert.equal(parseWaylyricsWindowId('0x03c00003  0 host gnome-terminal-server.Gnome-terminal'), null);
});

test('linesToPush：双语优先译文、无译文退罗马音、original 仅原文', () => {  const lines = [
    { time: 1, text: '青', translation: 'blue', roman: 'ao' },
    { time: 2, text: 'x', translation: null, roman: 'ekkusu' },
    { time: 3, text: 'y', translation: null, roman: null },
  ];
  assert.deepEqual(linesToPush(lines, 0, 'bilingual'), { above: '青', below: 'blue' });
  assert.deepEqual(linesToPush(lines, 1, 'bilingual'), { above: 'x', below: 'ekkusu' });
  assert.deepEqual(linesToPush(lines, 2, 'bilingual'), { above: 'y', below: null });
  assert.deepEqual(linesToPush(lines, 1, 'original'), { above: 'x', below: null });
  assert.deepEqual(linesToPush(lines, 0, 'translation'), { above: 'blue', below: 'ao' });
  assert.deepEqual(linesToPush(lines, 2, 'translation'), { above: 'y', below: null });
  assert.deepEqual(linesToPush(lines, -1, 'bilingual'), { above: null, below: null });
});

test('bridge：曲目变化加载歌词，位置推进按行推送，seek 回退即时更正', async () => {
  const { db, dir, lib } = tmpDb();
  const settings = new Map<string, string>([['desktop_lyrics.enabled', 'true']]);
  lib.upsertTrack(item('1'));
  const pushes: Array<{ label: string; text: string }> = [];
  const bridge = new DesktopLyricsBridge(
    lib,
    new LyricService(lib, manager, fakeSearch, fakeLlm),
    async (label, text) => {
      pushes.push({ label, text });
      return true;
    },
    {
      probe: async () => true,
      keepAbove: async () => true,
      heartbeatMs: 0,
      getSetting: (key) => settings.get(key) ?? null,
    },
  );
  bridge.start();
  try {
    events.emit('player', snapshot('netease-music', '1', 0.5));
    await tick();
    events.emit('player', snapshot('netease-music', '1', 1.2));
    await tick();
    events.emit('player', snapshot('netease-music', '1', 5.0));
    await tick();
    const above = pushes.filter((p) => p.label === 'above' && p.text !== '');
    assert.deepEqual(above.map((p) => p.text), ['曲 1 — 歌手', '一', '二']);
    const below = pushes.filter((p) => p.label === 'below' && p.text !== '');
    assert.deepEqual(below.map((p) => p.text), ['one', 'two']);

    // seek 回第 1 行：下标变化 → 重新推送
    events.emit('player', snapshot('netease-music', '1', 1.4));
    await tick();
    assert.equal(pushes.filter((p) => p.text === '一').length, 2);
  } finally {
    bridge.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bridge：AI 翻译完成后收到 lyrics 事件，立即更新 below label', async () => {
  const { db, dir, lib } = tmpDb();
  const settings = new Map<string, string>([['desktop_lyrics.enabled', 'true']]);
  lib.upsertTrack(item('1'));
  const noTranslation: ManagerLike = {
    getLyric: async () => ({
      lrc: '[00:01.00]一\n[00:05.00]二',
    }),
  };
  const service = new LyricService(lib, noTranslation, fakeSearch, fakeLlm);
  const pushes: Array<{ label: string; text: string }> = [];
  const bridge = new DesktopLyricsBridge(
    lib,
    service,
    async (label, text) => {
      pushes.push({ label, text });
      return true;
    },
    {
      probe: async () => true,
      keepAbove: async () => true,
      heartbeatMs: 0,
      getSetting: (key) => settings.get(key) ?? null,
    },
  );
  bridge.start();
  try {
    await bridge.handleSnapshot(snapshot('netease-music', '1', 1.2));
    await tick();
    assert.ok(pushes.some((p) => p.label === 'above' && p.text === '一'));
    assert.ok(pushes.every((p) => p.label !== 'below' || p.text === ''));

    pushes.length = 0;
    lib.updateLyricTranslation('netease-music', '1', '[00:01.00]one\n[00:05.00]two');
    const data = await service.getLyrics(item('1'));
    events.emit('lyrics', { platform: 'netease-music', id: '1', data });
    await tick();
    assert.ok(
      pushes.some((p) => p.label === 'below' && p.text === 'one'),
      `译文应推送到 below label，实际：${JSON.stringify(pushes)}`,
    );
  } finally {
    bridge.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bridge：正文前推送词曲编 credits，正文开始后切换到歌词', async () => {
  const { db, dir, lib } = tmpDb();
  const settings = new Map<string, string>([['desktop_lyrics.enabled', 'true']]);
  lib.upsertTrack(item('credits'));
  const creditsManager: ManagerLike = {
    getLyric: async () => ({
      lrc: '[00:00.00] 作词 : MIMI\n[00:01.00] 作曲 : MIMI\n[00:05.00] 朝が怖い',
    }),
  };
  const pushes: Array<{ label: string; text: string }> = [];
  const bridge = new DesktopLyricsBridge(
    lib,
    new LyricService(lib, creditsManager, fakeSearch, fakeLlm),
    async (label, text) => {
      pushes.push({ label, text });
      return true;
    },
    {
      probe: async () => true,
      keepAbove: async () => true,
      heartbeatMs: 0,
      getSetting: (key) => settings.get(key) ?? null,
    },
  );
  bridge.start();
  try {
    events.emit('player', snapshot('netease-music', 'credits', 0.2));
    await tick();
    events.emit('player', snapshot('netease-music', 'credits', 1.2));
    await tick();
    events.emit('player', snapshot('netease-music', 'credits', 5.2));
    await tick();
    const above = pushes.filter((p) => p.label === 'above' && p.text !== '');
    assert.deepEqual(above.map((p) => p.text), ['作词 : MIMI', '作曲 : MIMI', '朝が怖い']);
  } finally {
    bridge.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bridge：切曲重新取词；disabled 清空 label；无歌词曲目清屏', async () => {
  const { db, dir, lib } = tmpDb();
  const settings = new Map<string, string>([['desktop_lyrics.enabled', 'true']]);
  lib.upsertTrack(item('1'));
  lib.upsertTrack(item('2'));
  const pushes: Array<{ label: string; text: string }> = [];
  const bridge = new DesktopLyricsBridge(
    lib,
    new LyricService(lib, manager, fakeSearch, fakeLlm),
    async (label, text) => {
      pushes.push({ label, text });
      return true;
    },
    {
      probe: async () => true,
      keepAbove: async () => true,
      heartbeatMs: 0,
      getSetting: (key) => settings.get(key) ?? null,
    },
  );
  bridge.start();
  try {
    events.emit('player', snapshot('netease-music', '1', 1.2));
    await tick();
    events.emit('player', snapshot('netease-music', '2', 1.2));
    await tick();
    const above = pushes.filter((p) => p.label === 'above');
    // 第二曲无歌词（manager 对其同样返回？不——manager 恒返回歌词；用未入库曲目代替）
    assert.ok(above.length >= 2);

    // disabled：清空一次并重置
    pushes.length = 0;
    settings.set('desktop_lyrics.enabled', 'false');
    events.emit('player', snapshot('netease-music', '1', 1.2));
    await tick();
    assert.ok(pushes.some((p) => p.text === ''), 'disabled 应推送空文本清空 label');
    assert.ok(pushes.every((p) => p.text === ''));
  } finally {
    bridge.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bridge：waylyrics 后开时心跳检测到可用并立即重推当前行', async () => {
  const { db, dir, lib } = tmpDb();
  const settings = new Map<string, string>([['desktop_lyrics.enabled', 'true']]);
  lib.upsertTrack(item('1'));
  let available = false;
  let keepAboveCalls = 0;
  const pushes: Array<{ label: string; text: string }> = [];
  const bridge = new DesktopLyricsBridge(
    lib,
    new LyricService(lib, manager, fakeSearch, fakeLlm),
    async (label, text) => {
      pushes.push({ label, text });
      return available;
    },
    {
      probe: async () => available,
      keepAbove: async () => {
        keepAboveCalls += 1;
        return true;
      },
      heartbeatMs: 0,
      getSetting: (key) => settings.get(key) ?? null,
    },
  );
  try {
    await bridge.checkAvailability();
    assert.equal((await bridge.status()).lastError !== null, true, '未开时应记录不可达');

    // waylyrics 未开时收到播放事件：推送失败，不置顶
    await bridge.handleSnapshot(snapshot('netease-music', '1', 1.2));
    assert.equal(keepAboveCalls, 0);

    // 后开：心跳发现可用 → 重置行状态并立即重推当前行
    available = true;
    pushes.length = 0;
    await bridge.checkAvailability();
    assert.deepEqual(
      pushes.filter((p) => p.text !== ''),
      [
        { label: 'above', text: '一' },
        { label: 'below', text: 'one' },
      ],
    );
    assert.equal(keepAboveCalls, 1, '恢复后重新应用置顶');
    assert.equal((await bridge.status()).lastError, null);

    // 已同步：再次心跳不重复推送
    pushes.length = 0;
    await bridge.checkAvailability();
    assert.equal(pushes.length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bridge：未入库曲目清屏且不抛错', async () => {
  const { db, dir, lib } = tmpDb();
  const settings = new Map<string, string>([['desktop_lyrics.enabled', 'true']]);
  const pushes: Array<{ label: string; text: string }> = [];
  const bridge = new DesktopLyricsBridge(
    lib,
    new LyricService(lib, manager, fakeSearch, fakeLlm),
    async (label, text) => {
      pushes.push({ label, text });
      return true;
    },
    {
      probe: async () => true,
      keepAbove: async () => true,
      heartbeatMs: 0,
      getSetting: (key) => settings.get(key) ?? null,
    },
  );
  bridge.start();
  try {
    events.emit('player', snapshot('netease-music', '404', 1.0));
    await tick();
    assert.ok(pushes.some((p) => p.text === ''));
  } finally {
    bridge.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

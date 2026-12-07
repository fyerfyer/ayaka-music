import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMpvVersion, buildHttpHeaderFields } from './index.js';

test('parseMpvVersion：常见版本字符串', () => {
  assert.deepEqual(parseMpvVersion('mpv 0.34.1'), [0, 34]);
  assert.deepEqual(parseMpvVersion('mpv 0.38.0-dirty'), [0, 38]);
  assert.deepEqual(parseMpvVersion('mpv 0.36.0-1ubuntu1'), [0, 36]);
  assert.deepEqual(parseMpvVersion('unknown'), [0, 0]);
});

test('buildHttpHeaderFields：键值对列表与空集', () => {
  assert.deepEqual(buildHttpHeaderFields(), []);
  assert.deepEqual(buildHttpHeaderFields({}), []);
  assert.deepEqual(buildHttpHeaderFields({ Referer: 'https://bilibili.com/video/BV1' }), [
    'Referer: https://bilibili.com/video/BV1',
  ]);
  const fields = buildHttpHeaderFields({ Referer: 'r', 'User-Agent': 'ua' });
  assert.deepEqual(fields, ['Referer: r', 'User-Agent: ua']);
  // 关键回归：值含逗号/空格也不做字符串拼接（mpv 0.34 loadfile options 踩坑）
  const tricky = buildHttpHeaderFields({ 'User-Agent': 'Mozilla/5.0 (X; Win64; x64) A/1.0 B/2.0' });
  assert.equal(tricky.length, 1);
});


test('beginTrack：源解析前即进入 loading 并携带曲目信息（不发 IPC）', async () => {
  const { Player } = await import('./index.js');
  const player = new Player();
  // 未 start（无 mpv 进程）：beginTrack 只改本地状态 + 广播，应正常工作
  player.beginTrack({
    platform: 'bilibili',
    id: 'BV1',
    title: '测试曲',
    artist: '某UP',
    cover: 'https://example.com/c.jpg',
    duration: 200,
    source: 'stream',
  });
  const snap = player.snapshot();
  assert.equal(snap.state, 'loading');
  assert.equal(snap.track?.title, '测试曲');
  assert.equal(snap.track?.source, 'stream');
  assert.equal(snap.position, 0);
  assert.equal(snap.duration, 200);
});


test('restoreTrack：恢复上次曲目为暂停态，不加载 mpv；beginTrack 失败回滚回恢复态', async () => {
  const { Player } = await import('./index.js');
  const meta = (id: string) => ({
    platform: 'netease-music',
    id,
    title: `曲 ${id}`,
    artist: '歌手',
    source: 'stream' as const,
  });

  const p = new Player();
  p.restoreTrack(meta('R'));
  const snap = p.snapshot();
  assert.equal(snap.state, 'paused');
  assert.equal(snap.track?.id, 'R');
  assert.equal(snap.position, 0);
  assert.equal(p.isRestored(), true);

  p.beginTrack(meta('N'));
  assert.equal(p.isRestored(), false, '开始加载新曲目后不再是恢复态');
  assert.equal(p.snapshot().state, 'loading');
  p.abortTrack();
  assert.equal(p.snapshot().state, 'paused', '加载失败回滚到恢复态');
  assert.equal(p.snapshot().track?.id, 'R');
  assert.equal(p.isRestored(), true, '回滚后仍标记为未加载 mpv 的恢复态');
});

test('beginTrack/abortTrack：加载失败回滚现场，不留死歌', async () => {
  const { Player } = await import('./index.js');
  const meta = (id: string) => ({
    platform: 'bilibili',
    id,
    title: `曲 ${id}`,
    artist: '某UP',
    source: 'stream' as const,
  });
  const fireFileLoaded = (p: object) =>
    (p as { onFileLoaded(): Promise<void> }).onFileLoaded();

  // 空闲态 beginTrack 后 abort：回到空闲、无曲目
  const p1 = new Player();
  p1.beginTrack(meta('A'));
  assert.equal(p1.snapshot().state, 'loading');
  p1.abortTrack();
  assert.equal(p1.snapshot().state, 'idle');
  assert.equal(p1.snapshot().track, null);

  // 模拟 A 播放中 → beginTrack(B) → abort：恢复 A 的播放现场
  const p2 = new Player();
  p2.beginTrack(meta('A'));
  await fireFileLoaded(p2); // ipc 未连接时查询失败兜底，状态进入 playing
  assert.equal(p2.snapshot().state, 'playing');
  p2.beginTrack(meta('B'));
  assert.equal(p2.snapshot().track?.id, 'B');
  p2.abortTrack();
  const snap = p2.snapshot();
  assert.equal(snap.state, 'playing', '恢复到原来的播放状态');
  assert.equal(snap.track?.id, 'A', '恢复到原来的曲目');

  // 上一首本身停在 loading（死歌）时再 abort：回空闲而不是恢复死歌
  const p3 = new Player();
  p3.beginTrack(meta('A'));
  p3.beginTrack(meta('B'));
  p3.abortTrack();
  assert.equal(p3.snapshot().state, 'idle');
  assert.equal(p3.snapshot().track, null);
});

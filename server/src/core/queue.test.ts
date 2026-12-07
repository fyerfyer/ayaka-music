import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { nextCursor, prevCursor, PlayQueue } from './queue.js';

function item(id: string): MusicItem {
  return { platform: 'test', id, title: `曲 ${id}`, artist: '歌手' };
}

test('nextCursor/prevCursor：循环回卷，cursor=-1 从队首/队尾开始', () => {
  assert.equal(nextCursor(-1, 3), 0);
  assert.equal(nextCursor(0, 3), 1);
  assert.equal(nextCursor(2, 3), 0);
  assert.equal(prevCursor(-1, 3), 2);
  assert.equal(prevCursor(0, 3), 2);
  assert.equal(prevCursor(1, 3), 0);
  assert.equal(nextCursor(0, 0), -1);
  assert.equal(prevCursor(0, 0), -1);
});

test('PlayQueue：append / insertNext / remove / move / clear', () => {
  const q = new PlayQueue();
  const appended = q.append([item('a'), item('b'), item('c')]);
  assert.equal(q.length(), 3);
  assert.equal(q.currentIndex(), -1, '入队不移动游标：尚未从队列播放');
  assert.equal(q.getMode(), 'repeat-all', '默认列表循环');

  // 未从队列播放时插播 → 队尾
  q.insertNext([item('x')]);
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['a', 'b', 'c', 'x'],
  );
  assert.equal(q.current(), null);

  // 点播 a 后插播到当前之后
  q.jumpTo(appended[0]!.uid);
  q.insertNext([item('y')]);
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['a', 'y', 'b', 'c', 'x'],
  );
  assert.equal(q.current()?.id, 'a');

  // remove 当前项：游标收敛到同位置
  q.remove(appended[0]!.uid);
  assert.equal(q.current()?.id, 'y');

  // move：把队尾 x 挪到最前
  assert.ok(q.move(3, 0));
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['x', 'y', 'b', 'c'],
  );
  assert.equal(q.current()?.id, 'y', '当前项随移动更新');

  assert.equal(q.remove('no-such-uid'), false);
  q.clear();
  assert.equal(q.length(), 0);
  assert.equal(q.current(), null);
});

test('PlayQueue：列表循环 nextAuto/nextManual 首尾回卷', () => {
  const q = new PlayQueue();
  q.append([item('a'), item('b'), item('c')]);

  // 从尚未播放开始：下一首是队首
  assert.equal(q.nextAuto()?.id, 'a');
  assert.equal(q.nextAuto()?.id, 'b');
  assert.equal(q.nextAuto()?.id, 'c');
  assert.equal(q.nextAuto()?.id, 'a', '自然播完回卷');

  // 手动切歌同样回卷，模式不变
  assert.equal(q.nextManual()?.id, 'b');
  assert.equal(q.nextManual()?.id, 'c');
  assert.equal(q.nextManual()?.id, 'a');
  assert.equal(q.getMode(), 'repeat-all');

  assert.equal(q.prevManual()?.id, 'c');
  assert.equal(q.prevManual()?.id, 'b');
  assert.equal(q.prevManual()?.id, 'a');
  assert.equal(q.prevManual()?.id, 'c', '手动上一首在队首回卷');
});

test('PlayQueue：单曲循环自然重播当前；手动 next/prev 前进/后退并回卷', () => {
  const q = new PlayQueue();
  const [a, b, c] = q.append([item('a'), item('b'), item('c')]);
  q.setMode('repeat-one');
  q.jumpTo(a!.uid);

  // 自然播完：重播当前
  assert.equal(q.nextAuto()?.id, 'a');
  assert.equal(q.current()?.id, 'a');

  // 手动下一首：忽略单曲循环，前进到下一首
  assert.equal(q.nextManual()?.id, 'b');
  assert.equal(q.nextAuto()?.id, 'b', '切到新歌后自然播完仍重播当前');
  assert.equal(q.nextManual()?.id, 'c');
  assert.equal(q.nextManual()?.id, 'a', '队末回卷');
  assert.equal(q.getMode(), 'repeat-one', '手动切歌不改变模式');

  // 手动上一首：对称回卷
  assert.equal(q.prevManual()?.id, 'c');
  assert.equal(q.prevManual()?.id, 'b');
  assert.equal(q.prevManual()?.id, 'a');
  assert.equal(q.prevManual()?.id, 'c', '队首回卷到队尾');
  assert.equal(q.getMode(), 'repeat-one');

  // 单曲队列：手动切歌无处可去，仍返回当前
  const single = new PlayQueue();
  const [only] = single.append([item('only')]);
  single.setMode('repeat-one');
  single.jumpTo(only!.uid);
  assert.equal(single.nextManual()?.id, 'only');
  assert.equal(single.prevManual()?.id, 'only');
  assert.equal(single.nextAuto()?.id, 'only');
  assert.equal(b!.id, 'b');
  assert.equal(c!.id, 'c');
});

test('PlayQueue：随机一轮先覆盖未播曲目、相邻不重复、prev 沿历史回溯', () => {
  const q = new PlayQueue();
  const entries = q.append([item('a'), item('b'), item('c')]);
  q.jumpTo(entries[0]!.uid); // 当前为 a
  q.setMode('shuffle');

  // 当前为 a：接下来两首应恰好覆盖 b、c（各一次）
  const p1 = q.nextAuto()!.id;
  const p2 = q.nextAuto()!.id;
  assert.deepEqual(new Set([p1, p2]), new Set(['b', 'c']));
  assert.notEqual(p1, p2);

  // 长跑：相邻不重复，且永远有下一首（无限轮换）
  let prevId = q.current()!.id;
  for (let i = 0; i < 60; i++) {
    const cur = q.nextAuto()!.id;
    assert.notEqual(cur, prevId, `第 ${i} 次 next 与上一次重复: ${cur}`);
    prevId = cur;
  }
  assert.equal(q.getMode(), 'shuffle');

  // 手动 next 在随机模式仍随机；prev 严格沿 next 轨迹回溯
  const beforeSeq = q.current()!.id;
  const seq = [q.nextManual()!.id, q.nextManual()!.id, q.nextManual()!.id];
  q.prevManual();
  assert.equal(q.current()?.id, seq[1]);
  q.prevManual();
  assert.equal(q.current()?.id, seq[0]);
  q.prevManual();
  assert.equal(q.current()?.id, beforeSeq);
  assert.equal(q.getMode(), 'shuffle');
});

test('PlayQueue：jumpTo 定位播放', () => {
  const q = new PlayQueue();
  const entries = q.append([item('a'), item('b'), item('c')]);
  assert.equal(q.jumpTo(entries[2]!.uid)?.id, 'c');
  assert.equal(q.jumpTo('missing'), null);
});

test('PlayQueue：playNow 点播即入队并成为当前游标', () => {
  // 空队列点播：插到队首
  const q = new PlayQueue();
  const r1 = q.playNow(item('a'));
  assert.equal(r1.inserted, true);
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['a'],
  );
  assert.equal(q.current()?.id, 'a');

  // 播放中点播新曲：插到当前之后，原队列顺延
  const r2 = q.playNow(item('b'));
  assert.equal(r2.inserted, true);
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['a', 'b'],
  );
  assert.equal(q.current()?.id, 'b');

  // 已在队列中的曲目：复用原条目（uid 不变、不重复入队），游标跳过去
  const first = q.list()[0]!;
  const replay = q.playNow(item('a'));
  assert.equal(replay.inserted, false, '重复点播复用同一队列条目');
  assert.equal(replay.entry.uid, first.uid);
  assert.equal(q.length(), 2);
  assert.equal(q.current()?.id, 'a');

  // cursor=-1（只入队未播放）时点播：插到队首
  const q2 = new PlayQueue();
  q2.append([item('x'), item('y')]);
  assert.equal(q2.currentIndex(), -1);
  q2.playNow(item('z'));
  assert.deepEqual(
    q2.list().map((e) => e.id),
    ['z', 'x', 'y'],
  );
  assert.equal(q2.current()?.id, 'z');
  // 曲终 next 继续队列剩余条目
  assert.equal(q2.nextAuto()?.id, 'x');
});

test('PlayQueue：setCurrentByTrack 静默重同步（不污染随机历史）', () => {
  const q = new PlayQueue();
  q.append([item('a'), item('b'), item('c')]);
  q.jumpTo(q.list()[0]!.uid); // 当前 a
  q.nextAuto(); // 游标随连播前移（模拟失败前状态），mpv 实际仍在播 a
  assert.equal(q.current()?.id, 'b');
  assert.equal(q.setCurrentByTrack('test', 'a'), true, '静默拉回在播曲目');
  assert.equal(q.current()?.id, 'a');
  assert.equal(q.setCurrentByTrack('test', 'a'), false, '已在该位置返回 false');
  assert.equal(q.setCurrentByTrack('test', 'missing'), false);
  assert.equal(q.findByTrack('test', 'b')?.id, 'b');
});

test('PlayQueue：peekNext 无损窥视（repeat-all 回卷；repeat-one/shuffle 返回 null）', () => {
  const q = new PlayQueue();
  q.append([item('a'), item('b'), item('c')]);
  // 未从队列播放（cursor=-1）：下一首是队首，peek 不改游标
  assert.equal(q.peekNext()?.id, 'a');
  assert.equal(q.current(), null, 'peek 不改变游标');
  assert.equal(q.nextAuto()?.id, 'a', 'peek 后 next 轨迹不变');
  assert.equal(q.peekNext()?.id, 'b');
  assert.equal(q.nextAuto()?.id, 'b');
  assert.equal(q.peekNext()?.id, 'c');

  // 列表循环到尾回卷
  q.nextAuto(); // c
  assert.equal(q.peekNext()?.id, 'a');

  // 单曲循环没有自动下一首；随机无法无损预知
  q.setMode('repeat-one');
  assert.equal(q.peekNext(), null);
  assert.equal(q.nextAuto()?.id, 'c', '单曲循环自然播完仍重播当前');
  q.setMode('shuffle');
  assert.equal(q.peekNext(), null);
  assert.ok(q.nextAuto(), 'shuffle peek 不影响 next 正常推进');
});

test('PlayQueue：replace 替换队列并定位，snapshot/restore 回滚完整状态', () => {
  const q = new PlayQueue();
  q.append([item('a'), item('b')]);
  q.setMode('repeat-one');
  q.replace([item('c'), item('d'), item('e')], 1);
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['c', 'd', 'e'],
  );
  assert.equal(q.current()?.id, 'd');
  assert.equal(q.getMode(), 'repeat-one', '替换队列保留播放模式');

  const snapshot = q.snapshot();
  q.replace([item('x')], 0);
  assert.equal(q.current()?.id, 'x');
  q.restore(snapshot);
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['c', 'd', 'e'],
  );
  assert.equal(q.current()?.id, 'd');
  assert.equal(q.getMode(), 'repeat-one');

  // 随机模式下 replace：当前项先计入已播，下一次 next 不重复当前
  q.setMode('shuffle');
  q.replace([item('p'), item('q'), item('r')], 0);
  assert.equal(q.current()?.id, 'p');
  assert.notEqual(q.nextAuto()?.id, 'p');
});

test('PlayQueue：removeAndNext 删除当前项后循环播下一首', () => {
  // 列表循环中间项：接替当前位置的下一首
  const q = new PlayQueue();
  const [, b, c] = q.append([item('a'), item('b'), item('c')]);
  q.jumpTo(b!.uid);
  const middle = q.removeAndNext(b!.uid);
  assert.equal(middle.wasCurrent, true);
  assert.equal(middle.next?.id, 'c');
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['a', 'c'],
  );
  assert.equal(q.current()?.id, 'c');

  // 删除当前最后一项：回卷到队首，而不是停止
  const last = q.removeAndNext(c!.uid);
  assert.equal(last.next?.id, 'a');
  assert.equal(q.current()?.id, 'a');
  assert.deepEqual(
    q.list().map((e) => e.id),
    ['a'],
  );

  // 删除唯一一项：队列空了才停止
  const only = q.removeAndNext(q.list()[0]!.uid);
  assert.equal(only.next, null);
  assert.equal(q.current(), null);
  assert.equal(q.currentIndex(), -1);

  // 删除非当前项：不动游标，也不要求调用方切歌
  const q2 = new PlayQueue();
  const [x, y, z] = q2.append([item('x'), item('y'), item('z')]);
  q2.jumpTo(x!.uid);
  const other = q2.removeAndNext(z!.uid);
  assert.equal(other.removed, true);
  assert.equal(other.wasCurrent, false);
  assert.equal(other.next, null);
  assert.equal(q2.current()?.id, 'x');
  assert.equal(q2.length(), 2);
  assert.equal(y!.id, 'y');

  // 单曲循环删除当前项：不能重播已删除的歌，接替下一首
  const q3 = new PlayQueue();
  const [m, n, o] = q3.append([item('m'), item('n'), item('o')]);
  q3.setMode('repeat-one');
  q3.jumpTo(n!.uid);
  assert.equal(q3.removeAndNext(n!.uid).next?.id, 'o');
  q3.jumpTo(o!.uid);
  assert.equal(q3.removeAndNext(o!.uid).next?.id, 'm', '删除末尾当前项回卷');
  assert.equal(q3.getMode(), 'repeat-one');

  // 随机模式：删除当前项后仍能取到有效的下一首
  const q4 = new PlayQueue();
  const [u, v, w] = q4.append([item('u'), item('v'), item('w')]);
  q4.setMode('shuffle');
  q4.jumpTo(v!.uid);
  const shuffled = q4.removeAndNext(v!.uid);
  assert.ok(shuffled.next);
  assert.equal(q4.current()?.id, shuffled.next.id);
  assert.deepEqual(
    q4.list().map((e) => e.id),
    ['u', 'w'],
  );
  assert.equal(u!.id, 'u');
  assert.equal(w!.id, 'w');
});

test('PlayQueue：shuffle 单曲队列可重复推进，插入/删除/移动不破坏 uid 状态', () => {
  const single = new PlayQueue();
  const [only] = single.append([item('only')]);
  single.jumpTo(only!.uid);
  single.setMode('shuffle');
  assert.equal(single.nextAuto()?.id, 'only');
  assert.equal(single.nextManual()?.id, 'only', '单曲队列不能因为已播池为空返回 undefined');

  const q = new PlayQueue();
  const [a, b, c] = q.append([item('a'), item('b'), item('c')]);
  q.jumpTo(a!.uid);
  q.setMode('shuffle');
  const first = q.nextAuto()!.id;
  q.insertNext([item('x')]);
  q.remove(a!.uid);
  q.move(0, q.length() - 1);
  const next = q.nextManual();
  assert.ok(next, '结构变化后 next 仍返回有效条目');
  assert.notEqual(next!.id, first, '相邻随机不重复');
  assert.ok(q.prevManual(), 'prev 仍能沿 uid 历史回溯');
  assert.equal(new Set(q.list().map((entry) => entry.id)).size, q.length(), '队列条目未被破坏');
  assert.equal(b!.id, 'b');
  assert.equal(c!.id, 'c');
});

import { randomUUID } from 'node:crypto';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

export type PlayMode = 'repeat-all' | 'repeat-one' | 'shuffle';

export interface QueueEntry {
  /** 队列内唯一 id（同一曲目可多次入队） */
  uid: string;
  platform: string;
  id: string;
}

/** 队列完整状态快照，供播放失败时回滚。 */
export interface PlayQueueState {
  entries: QueueEntry[];
  cursor: number;
  mode: PlayMode;
  playedInRound: string[];
  shuffleHistory: string[];
}

export interface RemoveAndNextResult {
  removed: boolean;
  wasCurrent: boolean;
  /** 删除当前项后应接着播放的条目；null 表示停止。 */
  next: QueueEntry | null;
}

/** 纯函数：循环队列的下一游标；cursor < 0 时从队首开始。 */
export function nextCursor(cursor: number, length: number): number {
  if (length === 0) return -1;
  if (cursor < 0) return 0;
  return (cursor + 1) % length;
}

/** 纯函数：循环队列的上一游标；cursor < 0 时从队尾开始。 */
export function prevCursor(cursor: number, length: number): number {
  if (length === 0) return -1;
  if (cursor <= 0) return length - 1;
  return cursor - 1;
}

/**
 * 播放队列：条目只引用 (platform, id) 全局主键，曲目数据在 tracks 表。
 *
 * 三种模式都是循环的：
 * - repeat-all：顺序循环，队末回到队首；
 * - repeat-one：自然播完重播当前；用户手动 next/prev 仍按队列前进/后退并回卷；
 * - shuffle：一轮全覆盖、相邻不重复，一轮播完自动开新一轮（无限轮换）。
 *
 * 自然播完走 nextAuto（单曲循环返回当前），用户手动切歌走 nextManual/prevManual
 * （忽略单曲循环的重播语义，模式不变）。prev 在 shuffle 下沿随机历史回溯。
 * 当前队列不持久化——由 PlaybackService 的 state store 负责跨进程恢复。
 * "当前曲目"的唯一事实源是本队列：立即播放（playNow）也经入队+定位游标实现，
 * cursor=-1 仅表示"队列有条目但尚未开始播"（用户只入队没点播放）或队列空。
 */
export class PlayQueue {
  private entries: QueueEntry[] = [];
  private cursor = -1;
  private mode: PlayMode = 'repeat-all';
  /** 随机模式：本轮已播过的条目 uid（含当前） */
  private playedInRound = new Set<string>();
  /** 随机模式：next 轨迹栈，供 prev 回溯 */
  private shuffleHistory: string[] = [];

  getMode(): PlayMode {
    return this.mode;
  }

  setMode(mode: PlayMode): void {
    this.mode = mode;
    if (mode === 'shuffle') {
      const current = this.current();
      this.playedInRound = new Set(current ? [current.uid] : []);
      this.shuffleHistory = [];
      return;
    }
    // 离开随机模式后清空随机状态，避免下次切回时沿用旧轮次
    this.playedInRound.clear();
    this.shuffleHistory = [];
  }

  currentIndex(): number {
    return this.cursor;
  }

  current(): QueueEntry | null {
    return this.entries[this.cursor] ?? null;
  }

  list(): QueueEntry[] {
    return [...this.entries];
  }

  length(): number {
    return this.entries.length;
  }

  /**
   * 追加到队尾；返回新条目。游标不动——只入队没点播放时 cursor 保持 -1，
   * 曲终 next 从队首开始播。
   */
  append(items: MusicItem[]): QueueEntry[] {
    const entries = items.map((item) => ({ uid: randomUUID(), platform: item.platform, id: item.id }));
    this.entries.push(...entries);
    this.syncShuffleState();
    return entries;
  }

  /** 插播到"当前曲目之后"；队列未在播放（cursor=-1）时插到队尾。 */
  insertNext(items: MusicItem[]): QueueEntry[] {
    const entries = items.map((item) => ({ uid: randomUUID(), platform: item.platform, id: item.id }));
    const at = this.cursor === -1 ? this.entries.length : this.cursor + 1;
    this.entries.splice(at, 0, ...entries);
    this.syncShuffleState();
    return entries;
  }

  remove(uid: string): boolean {
    const idx = this.entries.findIndex((e) => e.uid === uid);
    if (idx === -1) return false;
    this.entries.splice(idx, 1);
    if (this.entries.length === 0) {
      this.cursor = -1;
    } else if (idx < this.cursor) {
      this.cursor--;
    } else if (idx === this.cursor) {
      this.cursor = Math.min(this.cursor, this.entries.length - 1);
    }
    this.syncShuffleState();
    return true;
  }

  /**
   * 删除条目；若删的是当前项，返回删除后应继续播放的条目。
   * 队列还有条目时始终能给出下一首（队末回卷到队首）；队列空了才返回 null。
   * 随机模式重新随机下一首。
   */
  removeAndNext(uid: string): RemoveAndNextResult {
    const idx = this.entries.findIndex((e) => e.uid === uid);
    if (idx === -1) return { removed: false, wasCurrent: false, next: null };
    const wasCurrent = idx === this.cursor;
    const wasLast = idx === this.entries.length - 1;
    this.remove(uid);
    if (!wasCurrent) return { removed: true, wasCurrent: false, next: null };
    if (this.entries.length === 0) return { removed: true, wasCurrent: true, next: null };
    if (this.mode === 'shuffle') {
      return { removed: true, wasCurrent: true, next: this.nextManual() };
    }
    if (wasLast) {
      // remove() 把游标收敛到新的末尾；手动下一首回卷到队首
      return { removed: true, wasCurrent: true, next: this.nextManual() };
    }
    // 删除中间/当前项后，原位置的下一项已经顶上来，直接播放它（不要跳过它）
    return { removed: true, wasCurrent: true, next: this.current() };
  }

  move(from: number, to: number): boolean {
    if (from < 0 || from >= this.entries.length || to < 0 || to >= this.entries.length || from === to) {
      return false;
    }
    const [entry] = this.entries.splice(from, 1);
    this.entries.splice(to, 0, entry!);
    if (this.cursor === from) this.cursor = to;
    else if (from < this.cursor && to >= this.cursor) this.cursor--;
    else if (from > this.cursor && to <= this.cursor) this.cursor++;
    this.syncShuffleState();
    return true;
  }

  clear(): void {
    this.entries = [];
    this.cursor = -1;
    this.playedInRound.clear();
    this.shuffleHistory = [];
  }

  /** 用一组曲目替换整个队列，并定位到 startIndex；返回新的当前条目。 */
  replace(items: MusicItem[], startIndex = 0): QueueEntry | null {
    if (items.length === 0) {
      this.clear();
      return null;
    }
    const entries = items.map((item) => ({ uid: randomUUID(), platform: item.platform, id: item.id }));
    const rawIndex = Number.isFinite(startIndex) ? Math.trunc(startIndex) : 0;
    const index = Math.max(0, Math.min(rawIndex, entries.length - 1));
    this.entries = entries;
    this.cursor = index;
    this.playedInRound = this.mode === 'shuffle' ? new Set([entries[index]!.uid]) : new Set();
    this.shuffleHistory = [];
    return entries[index]!;
  }

  /** 队列完整状态快照（播放失败回滚 / 跨进程恢复用）。 */
  snapshot(): PlayQueueState {
    return {
      entries: this.entries.map((entry) => ({ ...entry })),
      cursor: this.cursor,
      mode: this.mode,
      playedInRound: [...this.playedInRound],
      shuffleHistory: [...this.shuffleHistory],
    };
  }

  restore(state: PlayQueueState): void {
    this.entries = state.entries.map((entry) => ({ ...entry }));
    this.cursor = state.cursor;
    this.mode = state.mode;
    this.playedInRound = new Set(state.playedInRound);
    this.shuffleHistory = [...state.shuffleHistory];
  }

  /** 跳到指定 uid 并返回该条目。 */
  jumpTo(uid: string): QueueEntry | null {
    const idx = this.entries.findIndex((e) => e.uid === uid);
    if (idx === -1) return null;
    if (idx !== this.cursor) this.pushShuffleStep(idx);
    this.cursor = idx;
    return this.entries[idx]!;
  }

  /**
   * 立即播放指定曲目：已在队列（同 platform+id）则复用该条目，否则插入到当前曲目之后
   * （cursor=-1 时插到队首）并定位游标。点播即入队，eof 连播/队列抽屉高亮由此天然一致。
   * 当前条目就是目标曲目时直接复用，避免队列里存在重复条目时跳回更早的一条。
   */
  playNow(item: MusicItem): { entry: QueueEntry; inserted: boolean } {
    const current = this.current();
    if (current && current.platform === item.platform && current.id === item.id) {
      return { entry: current, inserted: false };
    }
    const existing = this.entries.findIndex((e) => e.platform === item.platform && e.id === item.id);
    if (existing !== -1) {
      if (existing !== this.cursor) this.pushShuffleStep(existing);
      this.cursor = existing;
      return { entry: this.entries[existing]!, inserted: false };
    }
    const entry: QueueEntry = { uid: randomUUID(), platform: item.platform, id: item.id };
    const at = this.cursor === -1 ? 0 : this.cursor + 1;
    this.entries.splice(at, 0, entry);
    this.syncShuffleState();
    this.pushShuffleStep(at);
    this.cursor = at;
    return { entry, inserted: true };
  }

  /** 按曲目找队列条目（加载失败回滚后重同步游标用）。 */
  findByTrack(platform: string, id: string): QueueEntry | null {
    return this.entries.find((e) => e.platform === platform && e.id === id) ?? null;
  }

  /**
   * 静默把游标重同步到指定曲目：不写随机历史栈/已播池（那不是用户导航）。
   * 播放失败但 mpv 仍在播原曲时调用，保证"在播曲 == 队列当前"的不变量。
   */
  setCurrentByTrack(platform: string, id: string): boolean {
    const idx = this.entries.findIndex((e) => e.platform === platform && e.id === id);
    if (idx === -1 || idx === this.cursor) return false;
    this.cursor = idx;
    this.syncShuffleState();
    return true;
  }

  /**
   * 自然播完自动推进：repeat-one 重播当前；repeat-all/shuffle 取下一首。
   * 非空队列永远返回条目；只有队列为空才返回 null。
   */
  nextAuto(): QueueEntry | null {
    if (this.entries.length === 0) return null;
    if (this.mode === 'repeat-one') return this.current();
    return this.nextByMode();
  }

  /**
   * 用户手动下一首：忽略 repeat-one 的重播语义，按当前模式前进并回卷。
   * 随机模式仍随机抽下一首；模式不变。
   */
  nextManual(): QueueEntry | null {
    if (this.entries.length === 0) return null;
    return this.nextByMode();
  }

  /**
   * 无损窥视自动连播的下一首（预取用）。
   * repeat-one 没有自动下一首；shuffle 的 next 消耗随机状态，无法无损预知，均返回 null。
   */
  peekNext(): QueueEntry | null {
    if (this.entries.length === 0) return null;
    if (this.mode === 'repeat-one' || this.mode === 'shuffle') return null;
    const next = nextCursor(this.cursor, this.entries.length);
    if (next === -1) return null;
    return this.entries[next] ?? null;
  }

  /**
   * 用户手动上一首：忽略 repeat-one 的重播语义，按当前模式后退并回卷。
   * 随机模式沿 next 轨迹历史回溯；没有历史时保持当前。
   */
  prevManual(): QueueEntry | null {
    if (this.entries.length === 0) return null;
    if (this.mode === 'shuffle') {
      while (this.shuffleHistory.length > 0) {
        const uid = this.shuffleHistory.pop()!;
        const idx = this.entries.findIndex((entry) => entry.uid === uid);
        if (idx !== -1) {
          this.cursor = idx;
          return this.current();
        }
      }
      return this.current();
    }
    const prev = prevCursor(this.cursor, this.entries.length);
    if (prev === -1) return null;
    this.cursor = prev;
    return this.current();
  }

  /** repeat-all / shuffle 的下一首；repeat-one 由调用方处理。 */
  private nextByMode(): QueueEntry | null {
    if (this.entries.length === 0) return null;
    if (this.mode === 'shuffle') return this.nextShuffle();
    const next = nextCursor(this.cursor, this.entries.length);
    if (next === -1) return null;
    this.cursor = next;
    return this.current();
  }

  /** 随机模式：一轮全覆盖、相邻不重复；一轮播完自动开新一轮。 */
  private nextShuffle(): QueueEntry | null {
    if (this.entries.length === 0) return null;
    if (this.entries.length === 1) {
      this.cursor = 0;
      this.playedInRound.add(this.entries[0]!.uid);
      return this.entries[0]!;
    }
    let candidates: number[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      if (!this.playedInRound.has(this.entries[i]!.uid)) candidates.push(i);
    }
    if (candidates.length === 0) {
      // 一轮播完：清已播池重开（候选为除当前外的全部）；历史栈保留供 prev 跨轮回溯
      const current = this.current();
      this.playedInRound = new Set(current ? [current.uid] : []);
      for (let i = 0; i < this.entries.length; i++) {
        if (i !== this.cursor) candidates.push(i);
      }
      if (candidates.length === 0) {
        this.cursor = this.cursor >= 0 ? this.cursor : 0;
        return this.current();
      }
    }
    const pick = candidates[Math.floor(Math.random() * candidates.length)]!;
    this.pushShuffleStep(pick);
    this.cursor = pick;
    return this.current();
  }

  /** 随机模式：进入新位置（next/jumpTo 共用），维护已播集合与历史栈。 */
  private pushShuffleStep(idx: number): void {
    if (this.mode !== 'shuffle') return;
    const current = this.current();
    if (current) {
      this.shuffleHistory.push(current.uid);
      // 长跑防内存膨胀：只保留最近 500 步
      if (this.shuffleHistory.length > 500) this.shuffleHistory.splice(0, this.shuffleHistory.length - 500);
    }
    const next = this.entries[idx];
    if (next) this.playedInRound.add(next.uid);
  }

  /** 队列结构变化后收敛随机状态：丢弃已不存在的 uid，并把当前项加入已播集合。 */
  private syncShuffleState(): void {
    if (this.mode !== 'shuffle') return;
    const uids = new Set(this.entries.map((entry) => entry.uid));
    this.playedInRound = new Set([...this.playedInRound].filter((uid) => uids.has(uid)));
    this.shuffleHistory = this.shuffleHistory.filter((uid) => uids.has(uid));
    const current = this.current();
    if (current) this.playedInRound.add(current.uid);
  }
}

import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { PlayMode, QueueEntry } from '../queue.js';
import type { PlayerSnapshot } from '../player/index.js';

export interface QueueItemView extends QueueEntry {
  track: MusicItem | null;
}

export interface QueueSnapshot {
  mode: PlayMode;
  currentUid: string | null;
  entries: QueueItemView[];
}

export interface PlaybackSnapshot {
  player: PlayerSnapshot;
  queue: QueueSnapshot;
}

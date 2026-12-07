export type PlayerStateName = 'idle' | 'loading' | 'playing' | 'paused' | 'stopped' | 'error';

export interface CurrentTrack {
  platform: string;
  id: string;
  title: string;
  artist: string;
  cover?: string;
  duration?: number;
  /** local = 本地文件（已下载），stream = 在线流地址 */
  source: 'local' | 'stream';
  /** 供播放栏直接下载当前歌曲（B 站 bvid/aid、播客 mainSongId 等） */
  type?: 'music' | 'podcast';
  extra?: Record<string, unknown>;
  url: string;
  headers?: Record<string, string>;
}

/** beginTrack 阶段入参：源地址尚未解析，UI 先显示曲目信息与 loading 态。 */
export type TrackMeta = Omit<CurrentTrack, 'url' | 'headers'>;

export interface PlayerSnapshot {
  state: PlayerStateName;
  track: TrackMeta | null;
  position: number;
  duration: number | null;
  volume: number;
  error: string | null;
}

/** 播放进度事件（PlaybackService 预取下一首用），已按 500ms 节流。 */
export interface ProgressInfo {
  position: number;
  duration: number | null;
}

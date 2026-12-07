import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { DB } from '../store.js';
import { deleteAudioProfile, getAudioProfile, upsertAudioProfile } from './audio-profiles.js';
import {
  deleteDownload,
  deleteDownloadsForPath,
  findDownloadByTrack,
  getDownload,
  insertDownload,
  isDownloadPath,
  listAllDownloadedItems,
  listDownloadedTracks,
  listDownloads,
  updateDownload,
} from './downloads.js';
import {
  deleteFeedback,
  getFeedback,
  listFeedback,
  listInteractions,
  recordInteraction,
  upsertFeedback,
} from './feedback.js';
import { addHistory, clearHistory, historyCount, recentHistory } from './history.js';
import { prepareCached } from './prepare.js';
import { deleteLocalFileRow, findLocalPath, getLocalFile, getLocalFileByPath, markLocalFilesMissingExcept, upsertLocalFile } from './local/files.js';
import {
  listAllLocalItems,
  listLibraryArtists,
  listLibraryTracksByArtist,
  listLocalTracks,
  localStats,
} from './local/views.js';
import {
  deleteLyric,
  deleteLyricsMatch,
  getLyric,
  getLyricsMatch,
  saveLyricsMatchFeedback,
  saveLyricsMatchPlan,
  setLyricOffset,
  updateLyricTranslation,
  upsertLyric,
} from './lyrics/cache.js';
import {
  deleteAlignment,
  getAlignment,
  updateAlignmentTranslation,
  upsertAlignment,
} from './lyrics/alignments.js';
import {
  addPlaylistItems,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  getPlaylistItems,
  listPlaylists,
  removePlaylistItem,
  removePlaylistItems,
  reorderPlaylist,
} from './playlists.js';
import {
  getTrack,
  getTracks,
  replaceTrackMetadata,
  searchTracks,
  updateTrackCover,
  upsertTrack,
  upsertTracks,
} from './tracks.js';
import type {
  AudioProfileRow,
  DownloadedTrackHit,
  DownloadRow,
  HistoryRow,
  InteractionEventRow,
  LibraryArtistSummary,
  LocalFileRow,
  LocalTrackView,
  LyricAlignmentRow,
  LyricRow,
  LyricsMatchRow,
  PlaylistItemRow,
  PlaylistRow,
  TrackFeedbackRow,
} from './types.js';
import type { UpsertAudioProfileInput } from './audio-profiles.js';
import type { RecordInteractionInput } from './feedback.js';
import type { UpsertLocalFileInput } from './local/files.js';
import type { LocalEmbeddedMetadata } from '../local/embedded.js';
import type { ListLibraryArtistsOptions, ListLocalTracksOptions } from './local/views.js';
import type { ListDownloadedTracksOptions } from './downloads.js';
import type {
  LyricsMatchFeedbackInput,
  LyricsMatchPlanInput,
  UpsertLyricInput,
} from './lyrics/cache.js';

export type {
  AudioProfileRow,
  DownloadedTrackHit,
  DownloadRow,
  DownloadStatus,
  HistoryRow,
  InteractionEventRow,
  LibraryArtistSummary,
  LocalFileRow,
  LocalTrackView,
  LyricAlignmentRow,
  LyricRow,
  LyricsMatchRow,
  PlaylistItemRow,
  PlaylistRow,
  TrackFeedbackRow,
  TrackRow,
} from './types.js';
export type { UpsertAudioProfileInput } from './audio-profiles.js';
export type { RecordInteractionInput } from './feedback.js';
export type { UpsertLocalFileInput } from './local/files.js';
export type { ListLibraryArtistsOptions, ListLocalTracksOptions } from './local/views.js';
export type { ListDownloadedTracksOptions } from './downloads.js';
export type { PlaylistItemKey } from './playlists.js';
export type {
  LyricsMatchFeedbackInput,
  LyricsMatchPlanInput,
  UpsertLyricInput,
} from './lyrics/cache.js';

/** 媒体库门面：曲目索引 / 歌单 / 历史 / 反馈 / 下载 / 本地库 / 歌词 / 音频画像。 */
export class Library {
  constructor(private readonly db: DB) {}

  // ---- tracks ----

  upsertTrack(item: MusicItem): void {
    upsertTrack(this.db, item);
  }

  upsertTracks(items: readonly MusicItem[]): void {
    upsertTracks(this.db, items);
  }

  updateTrackCover(platform: string, id: string, cover: string): boolean {
    return updateTrackCover(this.db, platform, id, cover);
  }

  getTrack(platform: string, id: string): MusicItem | null {
    return getTrack(this.db, platform, id);
  }

  /** 批量读曲目；返回与 keys 等长、同序，缺失位置为 null。 */
  getTracks(keys: readonly { platform: string; id: string }[]): Array<MusicItem | null> {
    return getTracks(this.db, keys);
  }

  searchTracks(q?: string, limit = 100): MusicItem[] {
    return searchTracks(this.db, q, limit);
  }

  replaceTrackMetadata(item: MusicItem): void {
    replaceTrackMetadata(this.db, item);
  }

  // ---- playlists ----

  createPlaylist(name: string): PlaylistRow {
    return createPlaylist(this.db, name);
  }

  listPlaylists(): PlaylistRow[] {
    return listPlaylists(this.db);
  }

  getPlaylist(id: number): (PlaylistRow & { items: PlaylistItemRow[] }) | null {
    return getPlaylist(this.db, id);
  }

  getPlaylistItems(id: number): MusicItem[] {
    return getPlaylistItems(this.db, id);
  }

  deletePlaylist(id: number): void {
    deletePlaylist(this.db, id);
  }

  addPlaylistItems(playlistId: number, items: MusicItem[]): number {
    return addPlaylistItems(this.db, playlistId, items);
  }

  removePlaylistItem(playlistId: number, platform: string, id: string): void {
    removePlaylistItem(this.db, playlistId, platform, id);
  }

  removePlaylistItems(
    playlistId: number,
    items: readonly { platform: string; id: string }[],
  ): number {
    return removePlaylistItems(this.db, playlistId, items);
  }

  reorderPlaylist(playlistId: number, orderedKeys: string[]): void {
    reorderPlaylist(this.db, playlistId, orderedKeys);
  }

  // ---- history ----

  addHistory(platform: string, id: string): void {
    addHistory(this.db, platform, id);
  }

  clearHistory(): void {
    clearHistory(this.db);
  }

  recentHistory(limit = 50, offset = 0): HistoryRow[] {
    return recentHistory(this.db, limit, offset);
  }

  historyCount(): number {
    return historyCount(this.db);
  }

  // ---- feedback / interactions ----

  upsertFeedback(platform: string, trackId: string, sentiment: number, source = 'ui'): void {
    upsertFeedback(this.db, platform, trackId, sentiment, source);
  }

  deleteFeedback(platform: string, trackId: string): boolean {
    return deleteFeedback(this.db, platform, trackId);
  }

  getFeedback(platform: string, trackId: string): TrackFeedbackRow | null {
    return getFeedback(this.db, platform, trackId);
  }

  listFeedback(limit = 200): TrackFeedbackRow[] {
    return listFeedback(this.db, limit);
  }

  recordInteraction(input: RecordInteractionInput): void {
    recordInteraction(this.db, input);
  }

  listInteractions(limit = 200): InteractionEventRow[] {
    return listInteractions(this.db, limit);
  }

  // ---- downloads ----

  insertDownload(task: Omit<DownloadRow, 'created_at' | 'updated_at'>): void {
    insertDownload(this.db, task);
  }

  updateDownload(
    id: string,
    fields: Partial<Pick<DownloadRow, 'status' | 'path' | 'error' | 'progress'>>,
  ): void {
    updateDownload(this.db, id, fields);
  }

  getDownload(id: string): DownloadRow | null {
    return getDownload(this.db, id);
  }

  listDownloads(limit = 200): DownloadRow[] {
    return listDownloads(this.db, limit);
  }

  /** 已下载曲目（按曲目去重、过滤失效文件），供个人库查询。 */
  listDownloadedTracks(options: ListDownloadedTracksOptions = {}): {
    items: DownloadedTrackHit[];
    total: number;
  } {
    return listDownloadedTracks(this.db, options);
  }

  findDownloadByTrack(
    platform: string,
    trackId: string,
    statuses: DownloadRow['status'][],
  ): DownloadRow | null {
    return findDownloadByTrack(this.db, platform, trackId, statuses);
  }

  deleteDownload(id: string): void {
    deleteDownload(this.db, id);
  }

  deleteDownloadsForPath(platform: string, trackId: string, filePath: string): void {
    deleteDownloadsForPath(this.db, platform, trackId, filePath);
  }

  isDownloadPath(filePath: string): boolean {
    return isDownloadPath(this.db, filePath);
  }

  // ---- local library ----

  findLocalPath(platform: string, trackId: string): string | null {
    return findLocalPath(this.db, platform, trackId);
  }

  getLocalFile(id: string): LocalFileRow | null {
    return getLocalFile(this.db, id);
  }

  /** 本地文件内嵌身份线索；只在服务端歌词识别时读取，不随 API/WS 下发。 */
  getLocalEmbedded(id: string): LocalEmbeddedMetadata | null {
    const raw = getLocalFile(this.db, id)?.embedded_json;
    if (!raw) return null;
    try {
      return JSON.parse(raw) as LocalEmbeddedMetadata;
    } catch {
      return null;
    }
  }

  getLocalFileByPath(filePath: string): LocalFileRow | null {
    return getLocalFileByPath(this.db, filePath);
  }

  upsertLocalFile(input: UpsertLocalFileInput): void {
    upsertLocalFile(this.db, input);
  }

  markLocalFilesMissingExcept(seenIds: readonly string[]): number {
    return markLocalFilesMissingExcept(this.db, seenIds);
  }

  deleteLocalFileRow(id: string): void {
    deleteLocalFileRow(this.db, id);
  }

  listLocalTracks(options: ListLocalTracksOptions = {}): {
    items: LocalTrackView[];
    total: number;
  } {
    return listLocalTracks(this.db, options);
  }

  /** 本地音乐全量曲目（播放全部用）；不分页。 */
  listAllLocalItems(): MusicItem[] {
    return listAllLocalItems(this.db);
  }

  /** 已下载全量曲目（播放全部用）；按 platform:id 去重且只保留磁盘上存在的文件。 */
  listAllDownloadedItems(): MusicItem[] {
    return listAllDownloadedItems(this.db);
  }

  listLibraryArtists(options: ListLibraryArtistsOptions = {}): {
    items: LibraryArtistSummary[];
    total: number;
  } {
    return listLibraryArtists(this.db, options);
  }

  listLibraryTracksByArtist(artist: string, limit = 5000): MusicItem[] {
    return listLibraryTracksByArtist(this.db, artist, limit);
  }

  localStats(): { tracks: number; albums: number; artists: number; missing: number } {
    return localStats(this.db);
  }

  /** 本地封面清理引用：cover_path 绝对路径、文件名、去扩展名 id 与 /api/local/covers/:id。 */
  localCoverReferences(): Set<string> {
    const rows = prepareCached(
      this.db,
      `SELECT cover_path AS cover FROM local_files WHERE cover_path IS NOT NULL AND cover_path <> ''
       UNION
       SELECT cover FROM tracks WHERE platform = 'local' AND cover IS NOT NULL AND cover <> ''`,
    ).all() as Array<{ cover: string }>;
    const refs = new Set<string>();
    for (const { cover } of rows) {
      refs.add(cover);
      const apiPrefix = '/api/local/covers/';
      if (cover.startsWith(apiPrefix)) {
        try {
          refs.add(decodeURIComponent(cover.slice(apiPrefix.length)));
        } catch {
          // 损坏 URL：保留原串即可
        }
      }
      const base = cover.split(/[\\/]/).pop() ?? cover;
      refs.add(base);
      const dot = base.lastIndexOf('.');
      if (dot > 0) refs.add(base.slice(0, dot));
    }
    return refs;
  }

  // ---- lyrics ----

  upsertLyric(lyric: UpsertLyricInput): void {
    upsertLyric(this.db, lyric);
  }

  getLyric(platform: string, id: string): LyricRow | null {
    return getLyric(this.db, platform, id);
  }

  deleteLyric(platform: string, id: string): void {
    deleteLyric(this.db, platform, id);
  }

  getLyricsMatch(platform: string, id: string): LyricsMatchRow | null {
    return getLyricsMatch(this.db, platform, id);
  }

  deleteLyricsMatch(platform: string, id: string): void {
    deleteLyricsMatch(this.db, platform, id);
  }

  saveLyricsMatchFeedback(input: LyricsMatchFeedbackInput): void {
    saveLyricsMatchFeedback(this.db, input);
  }

  saveLyricsMatchPlan(input: LyricsMatchPlanInput): void {
    saveLyricsMatchPlan(this.db, input);
  }

  updateLyricTranslation(
    platform: string,
    id: string,
    tlyric: string,
    meta?: Record<string, unknown>,
  ): void {
    updateLyricTranslation(this.db, platform, id, tlyric, meta);
  }

  setLyricOffset(platform: string, id: string, offsetMs: number): void {
    setLyricOffset(this.db, platform, id, offsetMs);
  }

  getAlignment(platform: string, id: string): LyricAlignmentRow | null {
    return getAlignment(this.db, platform, id);
  }

  upsertAlignment(row: Omit<LyricAlignmentRow, 'created_at' | 'updated_at'>): void {
    upsertAlignment(this.db, row);
  }

  updateAlignmentTranslation(platform: string, id: string, tlyric: string): void {
    updateAlignmentTranslation(this.db, platform, id, tlyric);
  }

  deleteAlignment(platform: string, id: string): boolean {
    return deleteAlignment(this.db, platform, id);
  }

  // ---- audio profiles ----

  getAudioProfile(platform: string, id: string): AudioProfileRow | null {
    return getAudioProfile(this.db, platform, id);
  }

  upsertAudioProfile(row: UpsertAudioProfileInput): void {
    upsertAudioProfile(this.db, row);
  }

  deleteAudioProfile(platform: string, id: string): boolean {
    return deleteAudioProfile(this.db, platform, id);
  }
}

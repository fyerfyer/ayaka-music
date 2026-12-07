/**
 * 曲目元数据补全：缺封面时按平台精确 ID 拉详情（网易云 /song/detail、B 站 view 等），
 * 同一曲目并发单飞，写回 tracks 后由播放器/歌词接口广播。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library } from './library/index.js';
import type { PluginManager } from './plugin-host/index.js';
import { getLogger } from './logging.js';

const logger = getLogger('metadata');

export class TrackMetadataService {
  private readonly inflight = new Map<string, Promise<MusicItem | null>>();

  constructor(
    private readonly library: Library,
    private readonly manager: Pick<PluginManager, 'getTrackDetail'>,
    private readonly enabled: () => boolean = () => true,
  ) {}

  /** 缺封面/专辑时补全；已有封面默认不请求（不覆盖 B 站视频封面等已有展示）。 */
  async enrich(item: MusicItem, options: { force?: boolean } = {}): Promise<MusicItem | null> {
    if (!this.enabled()) return null;
    if (!options.force && item.cover) return null;
    const key = `${item.platform}:${item.id}`;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const job = this.fetchAndStore(item).finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  private async fetchAndStore(item: MusicItem): Promise<MusicItem | null> {
    try {
      const detail = await this.manager.getTrackDetail(item);
      if (!detail) return null;
      const merged: MusicItem = {
        ...item,
        ...detail,
        title: detail.title?.trim() ? detail.title : item.title,
        artist: detail.artist?.trim() ? detail.artist : item.artist,
        cover: item.cover ?? detail.cover,
        album: item.album ?? detail.album,
        duration: item.duration ?? detail.duration,
        type: item.type ?? detail.type,
        extra: item.extra ?? detail.extra,
      };
      this.library.upsertTrack(merged);
      return merged;
    } catch (err) {
      logger.debug(
        { key: `${item.platform}:${item.id}`, err: err instanceof Error ? err.message : String(err) },
        '曲目元数据补全失败',
      );
      return null;
    }
  }
}

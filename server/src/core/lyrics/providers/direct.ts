import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { PluginManager } from '../../plugin-host/index.js';
import { splitArtistNames, type LyricsCandidate, type LyricsIdentity } from '../match/index.js';
import type { LyricsProvider } from './types.js';

/** 当前平台自己的 getLyric；可信度最高，但仍可能是无时间轴纯文本。 */
export class DirectPluginSource implements LyricsProvider {
  readonly id = 'direct';
  readonly label = '当前平台';
  readonly priority = 0;

  constructor(private readonly manager: Pick<PluginManager, 'getLyric'>) {}

  isEnabled(): boolean {
    return true;
  }

  async search(
    item: MusicItem,
    _identity: LyricsIdentity | null,
    _signal?: AbortSignal,
  ): Promise<LyricsCandidate[]> {
    const result = await this.manager.getLyric(item);
    if (!result?.lrc) return [];
    return [
      {
        provider: 'direct',
        providerId: item.id,
        title: item.title,
        artists: item.artist ? splitArtistNames(item.artist) : [],
        ...(item.album ? { album: item.album } : {}),
        ...(item.duration !== undefined ? { duration: item.duration } : {}),
        lrc: result.lrc,
        tlyric: result.tlyric ?? null,
        romalrc: result.romalrc ?? null,
        cover: item.cover ?? null,
      },
    ];
  }
}

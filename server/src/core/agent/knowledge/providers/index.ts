/**
 * 外部 provider 工厂与注入接口。
 * KnowledgeService 只依赖这个接口；具体 provider 客户端各自处理 API 映射/缓存。
 */
import type { KnowledgeCache } from '../cache.js';
import type { FetchLike } from '../http.js';
import { createAnilistClient, type AnilistClient } from './anilist.js';
import { createAnisongdbClient, type AnisongdbClient } from './anisongdb.js';
import { createLlwikiClient, type LlwikiClient } from './llwiki.js';
import { createListenbrainzClient, type ListenbrainzClient } from './listenbrainz.js';
import { createMalClient, type MalClient } from './mal.js';
import { createMusicbrainzClient, type MusicbrainzClient } from './musicbrainz.js';
import { createUtaitedbClient, type UtaitedbClient } from './utaitedb.js';

export interface KnowledgeProviders {
  anisongdb?: AnisongdbClient;
  anilist?: AnilistClient;
  mal?: MalClient;
  llwiki?: LlwikiClient;
  musicbrainz?: MusicbrainzClient;
  listenbrainz?: ListenbrainzClient;
  utaitedb?: UtaitedbClient;
}

export function createKnowledgeProviders(
  cache: KnowledgeCache,
  timeoutMs: number,
  fetchImpl?: FetchLike,
  ttlMs?: number,
): KnowledgeProviders {
  const base = {
    cache,
    timeoutMs,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(ttlMs ? { ttlMs } : {}),
  };
  const musicbrainz = createMusicbrainzClient(base);
  return {
    anisongdb: createAnisongdbClient(base),
    anilist: createAnilistClient(base),
    mal: createMalClient(base),
    llwiki: createLlwikiClient(base),
    musicbrainz,
    listenbrainz: createListenbrainzClient({
      ...base,
      musicbrainz,
    }),
    utaitedb: createUtaitedbClient(base),
  };
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library } from '../../library/index.js';
import type { LyricsResolver } from '../providers/types.js';
import { LyricsCandidateService } from './service.js';

function service(maxEntries: number): {
  service: LyricsCandidateService<string>;
  calls: () => number;
} {
  let calls = 0;
  const items = new Map<string, MusicItem>();
  const library = {
    getTrack: (platform: string, id: string) => items.get(`${platform}:${id}`) ?? null,
    getLyric: () => null,
    upsertLyric: () => undefined,
    deleteLyricsMatch: () => undefined,
    saveLyricsMatchFeedback: () => undefined,
  } as unknown as Library;
  const sources: Pick<LyricsResolver, 'resolve'> & Pick<LyricsResolver, 'saveManualPlan'> = {
    resolve: async () => {
      calls += 1;
      return {
        result: null,
        identity: null,
        candidates: [],
        errors: [],
        attempts: [],
      };
    },
    saveManualPlan: () => undefined,
  };
  const candidateService = new LyricsCandidateService<string>(
    {
      library,
      sources,
      enrichItem: (value) => value,
      startBackgroundFetch: () => undefined,
      buildView: () => '',
      emitView: () => undefined,
    },
    { cacheMaxEntries: maxEntries },
  );
  // 预置曲目索引；getTrack 只做查询，不在 resolve 内创建。
  for (const id of ['a', 'b', 'c']) {
    items.set(`p:${id}`, { platform: 'p', id, title: id, artist: 'x' });
  }
  return { service: candidateService, calls: () => calls };
}

test('candidates：TTL 缓存命中不重复打源；超过上限按插入序淘汰', async () => {
  const { service: candidateService, calls } = service(2);
  await candidateService.candidates('p', 'a');
  await candidateService.candidates('p', 'a');
  assert.equal(calls(), 1, '同曲目 5 分钟内复用候选缓存');

  await candidateService.candidates('p', 'b');
  await candidateService.candidates('p', 'c');
  assert.equal(calls(), 3);
  await candidateService.candidates('p', 'a');
  assert.equal(calls(), 4, '超出 maxEntries 后最旧条目被淘汰');
});

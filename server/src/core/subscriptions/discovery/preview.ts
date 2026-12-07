/** 候选预览：同一频道只拉一次最新内容，平台风控后停止该平台。 */
import type { SubscriptionTarget } from '@ayaka-music-pipe/plugin-sdk';
import type { PluginManager } from '../../plugin-host/index.js';
import { musicRatio } from '../dedupe.js';
import { RISK_CONTROL_RE, timestampOf } from './scoring.js';
import type { CandidateRecord } from './pool.js';
import type { RequestGate } from './gate.js';

export interface PreviewDeps {
  manager: PluginManager;
  gate: RequestGate;
  previewEpisodes: number;
  errors: Record<string, string>;
  signal?: AbortSignal;
}

export async function previewCandidates(
  candidates: CandidateRecord[],
  deps: PreviewDeps,
): Promise<{ previewed: number; blockedPlatforms: Set<string> }> {
  const blockedPlatforms = new Set<string>();
  let previewed = 0;
  if (deps.previewEpisodes === 0) return { previewed, blockedPlatforms };

  for (const candidate of candidates) {
    if (deps.signal?.aborted) break;
    if (blockedPlatforms.has(candidate.artist.platform)) {
      candidate.latestError = '平台风控，未验证最新内容';
      continue;
    }
    if (!(await deps.gate.ready())) break;
    if (deps.signal?.aborted) break;
    try {
      const page = await deps.manager.getLatestItems(
        {
          platform: candidate.artist.platform,
          kind: candidate.kind,
          id: candidate.artist.id,
          name: candidate.artist.name,
          ...(candidate.artist.extra ? { extra: candidate.artist.extra } : {}),
        } satisfies SubscriptionTarget,
        deps.previewEpisodes,
        deps.signal ? { signal: deps.signal } : {},
      );
      if (deps.signal?.aborted) break;
      candidate.latest = page.data;
      const dates = page.data
        .map((item) => item.publishedAt)
        .filter((value): value is number => value !== undefined);
      if (dates.length > 0) candidate.lastPublishedAt = Math.max(...dates);
      // 歌手订阅的最新条目就是歌曲，不按标题版本词/时长再判音乐占比
      // （否则纯音乐/英文标题会被标成 other，官方歌手被误杀出候选）。
      candidate.musicRatio =
        candidate.kind === 'artist'
          ? page.data.length > 0
            ? 1
            : undefined
          : musicRatio(page.data);
      candidate.latestError = undefined;
      previewed += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      candidate.latestError = `最新内容预览失败：${message}`;
      deps.errors[`preview:${candidate.artist.platform}:${candidate.artist.id}`] = message;
      if (RISK_CONTROL_RE.test(message)) blockedPlatforms.add(candidate.artist.platform);
    }
  }
  return { previewed, blockedPlatforms };
}

/** 从搜索接口已有字段补一次活动时间；预览成功后会覆盖。 */
export function seedLastPublished(candidate: CandidateRecord): void {
  const timestamp = timestampOf(candidate.artist);
  if (timestamp !== undefined && candidate.lastPublishedAt === undefined) {
    candidate.lastPublishedAt = timestamp;
  }
}

/**
 * 音乐候选统一管线：固定阶段 + profile + 可注入 stage 函数。
 *
 * 不是事件总线：阶段顺序固定（normalize → hardFilter → rank → songVersionJudge →
 * dedupe → noiseJudge → diversify/select），hook 只能提供某个阶段的实现，不能改变顺序。
 * web/agent/alternative/lyrics 共用候选信封、版本 flags、去重与来源配额；
 * 各自的打分权重留在 profile 的 rank 函数里（ranking/music.ts / ranking/alternative.ts /
 * lyrics/match/score.ts）。
 */
import type { MusicItem, SearchSort } from '@ayaka-music-pipe/plugin-sdk';
import { isAudiobookNoise } from '../filters/audiobook.js';
import { dedupeRanked, selectRankedBySourceCap, type RankedEntry } from '../ranking/music.js';
import { detectVersions, type VersionFlag } from '../song-versions/index.js';
import type { AlternativePreference, CandidateVerdict } from '../ranking/alternative.js';
import type { SourcePolicy } from '../../plugin-host/source-policy.js';

export type MusicProfile = 'web' | 'agent' | 'alternative' | 'lyrics' | 'podcast';

export interface MusicCandidate extends RankedEntry<MusicItem> {
  reasons: string[];
  verdict?: CandidateVerdict;
}

export interface MusicPipelineContext {
  profile: MusicProfile;
  query: string;
  /** 查询明确点名的版本（如「伴奏」「切片」）；命中时不硬过滤、不打版本惩罚。 */
  wanted: Set<VersionFlag>;
  preference?: AlternativePreference;
  sourcePolicy?: SourcePolicy;
  sourcePriority: string[];
  limit: number;
  includeTail: boolean;
  maxShare: number;
  /** profile 的版本硬过滤集合；lyrics 传空数组，alternative 只传 clip/karaoke/tutorial。 */
  hardVersionFlags: readonly VersionFlag[];
  /** 本次搜索是 podcast 类型：听书过滤忽略「第 N 集」，艺术家字段不做器乐信号。 */
  podcast?: boolean;
  /** 是否做音乐版本识别；podcast/关闭版本过滤时为 false（不再产生版本 flags/惩罚）。 */
  detectVersions: boolean;
  /** lyrics profile 的原曲条目（候选打分必须围绕它）。 */
  seed?: MusicItem;
  /** 搜索排序意图；latest 时 rank 阶段加新鲜度分。 */
  sort?: SearchSort;
  /** 新鲜度计算基准（测试可注入）。 */
  now?: number;
}

export interface JudgeDropResult {
  kept: MusicCandidate[];
  dropped: Array<{ candidate: MusicCandidate; reason: string }>;
  timedOut?: boolean;
}

export interface MusicPipelineHooks {
  /** 必须返回按分数降序排好的候选（同分由 profile 自己决定 tie-breaker）。 */
  rank(candidates: MusicCandidate[], ctx: MusicPipelineContext): MusicCandidate[];
  songVersionJudge?(
    candidates: MusicCandidate[],
    ctx: MusicPipelineContext,
  ): Promise<JudgeDropResult>;
  noiseJudge?(
    candidates: MusicCandidate[],
    ctx: MusicPipelineContext,
  ): Promise<JudgeDropResult>;
}

export interface PipelineStageStat {
  stage: string;
  in: number;
  out: number;
  dropped: number;
  ms: number;
}

export interface PipelineDiagnostics {
  stages: PipelineStageStat[];
  droppedReasons: Record<string, number>;
  /** 失败的 stage（裁判/打分 hook 抛错）；这些阶段按 fail-open 跳过，不阻断整条管线。 */
  errors?: string[];
}

export interface MusicPipelineResult {
  /** head + tail（includeTail=false 时只有 head），已按 profile 排序。 */
  items: MusicCandidate[];
  head: MusicCandidate[];
  availableCount: number;
  filteredCount: number;
  versionFilteredCount: number;
  songVersionJudgeTimedOut: boolean;
  noiseJudgeTimedOut: boolean;
  diagnostics: PipelineDiagnostics;
}

function candidateOf(
  item: MusicItem,
  order: number,
  podcast: boolean,
  detectVersionFlags: boolean,
): MusicCandidate {
  return {
    item,
    flags: detectVersionFlags
      ? detectVersions(item.title, item.artist, {
          artistSignals: !podcast && item.type !== 'podcast',
        }).flags
      : [],
    score: 0,
    reasons: [],
    order,
  };
}

function isHardVersion(
  flags: VersionFlag[],
  wanted: Set<VersionFlag>,
  hardVersionFlags: readonly VersionFlag[],
): VersionFlag | null {
  for (const flag of hardVersionFlags) {
    if (flags.includes(flag) && !wanted.has(flag)) return flag;
  }
  return null;
}

export async function runMusicPipeline(
  items: MusicItem[],
  ctx: MusicPipelineContext,
  hooks: MusicPipelineHooks,
): Promise<MusicPipelineResult> {
  const stages: PipelineStageStat[] = [];
  const droppedReasons: Record<string, number> = {};
  const errors: string[] = [];
  const noteStageError = (stage: string, err: unknown): void => {
    errors.push(`${stage}: ${err instanceof Error ? err.message : String(err)}`);
  };
  const record = (stage: string, input: number, output: number, dropped: number, startedAt: number): void => {
    stages.push({ stage, in: input, out: output, dropped, ms: Date.now() - startedAt });
  };
  const drop = (reason: string, count = 1): void => {
    droppedReasons[reason] = (droppedReasons[reason] ?? 0) + count;
  };

  const podcast = ctx.podcast === true;
  let startedAt = Date.now();
  const normalized = items.map((item, order) =>
    candidateOf(item, order, podcast, ctx.detectVersions),
  );
  record('normalize', items.length, normalized.length, 0, startedAt);

  // hardFilter：听书噪音 + profile 指定的版本硬过滤
  startedAt = Date.now();
  const kept: MusicCandidate[] = [];
  let audiobookDropped = 0;
  let versionFilteredCount = 0;
  for (const candidate of normalized) {
    if (
      isAudiobookNoise(candidate.item.title, {
        podcast: podcast || candidate.item.type === 'podcast',
      })
    ) {
      audiobookDropped += 1;
      drop('audiobook');
      continue;
    }
    const hardFlag = isHardVersion(candidate.flags, ctx.wanted, ctx.hardVersionFlags);
    if (hardFlag) {
      versionFilteredCount += 1;
      drop(`version:${hardFlag}`);
      continue;
    }
    kept.push(candidate);
  }
  record('hardFilter', normalized.length, kept.length, normalized.length - kept.length, startedAt);

  // rank：profile 自己的 scorer（返回已排序候选）；hook 抛错时按 fail-open 保留原顺序。
  startedAt = Date.now();
  let ranked: MusicCandidate[];
  try {
    ranked = hooks.rank(kept, ctx);
  } catch (err) {
    noteStageError('rank', err);
    ranked = kept;
  }
  record('rank', kept.length, ranked.length, kept.length - ranked.length, startedAt);

  // 两个裁判只依赖 rank 后的候选，网络等待可以重叠；版本剔除仍先于 dedupe，
  // 噪音剔除按 platform:id 在 dedupe 后应用，保持结果语义不变。
  const candidateKey = (candidate: MusicCandidate): string =>
    `${candidate.item.platform}:${candidate.item.id}`;
  let noisePromise: Promise<JudgeDropResult> | null = null;
  let noiseStartedAt = 0;
  if (hooks.noiseJudge && ranked.length > 0) {
    noiseStartedAt = Date.now();
    noisePromise = hooks.noiseJudge(ranked, ctx);
    // 版本裁判先抛错时 noisePromise 可能无人 await；挂一个空 catch 防 unhandled rejection。
    noisePromise.catch(() => undefined);
  }

  // songVersionJudge：规则层保留后的 Top N 再做一次语义判定；
  // 裁判失败/拒绝时 fail-open 保留全部候选，不能把整次搜索拖成异常。
  let songVersionJudgeTimedOut = false;
  if (hooks.songVersionJudge && ranked.length > 0) {
    startedAt = Date.now();
    try {
      const judged = await hooks.songVersionJudge(ranked, ctx);
      ranked = judged.kept;
      songVersionJudgeTimedOut = judged.timedOut === true;
      for (const dropped of judged.dropped) drop(dropped.reason);
      record('songVersionJudge', ranked.length + judged.dropped.length, ranked.length, judged.dropped.length, startedAt);
    } catch (err) {
      noteStageError('songVersionJudge', err);
      record('songVersionJudge', ranked.length, ranked.length, 0, startedAt);
    }
  }

  // dedupe
  startedAt = Date.now();
  const deduped = dedupeRanked(ranked, {
    titleMode: ctx.detectVersions ? 'core' : 'full',
  });
  const duplicateDropped = ranked.length - deduped.length;
  if (duplicateDropped > 0) drop('duplicate', duplicateDropped);
  record('dedupe', ranked.length, deduped.length, duplicateDropped, startedAt);

  // noiseJudge：剔除后可由后续候选回填 head；未真正进入 deduped 的条目不计入 drop 统计。
  let itemsAfterJudge = deduped;
  let noiseJudgeTimedOut = false;
  if (noisePromise) {
    const judged = await noisePromise.catch((err: unknown) => {
      noteStageError('noiseJudge', err);
      return null;
    });
    if (judged) {
      noiseJudgeTimedOut = judged.timedOut === true;
      const droppedReasons = new Map<string, string>();
      for (const dropped of judged.dropped) droppedReasons.set(candidateKey(dropped.candidate), dropped.reason);
      const before = itemsAfterJudge;
      itemsAfterJudge = before.filter((candidate) => !droppedReasons.has(candidateKey(candidate)));
      // 噪音裁判在 version 裁判之后、dedupe 之前启动；诊断按“版本保留后的候选”统计，
      // 这样既保留并行收益，也不会因为 dedupe 提前吞掉条目而少记 drop。
      const eligible = new Set(ranked.map(candidateKey));
      for (const dropped of judged.dropped) {
        if (!eligible.delete(candidateKey(dropped.candidate))) continue;
        drop(dropped.reason);
      }
      record('noiseJudge', before.length, itemsAfterJudge.length, before.length - itemsAfterJudge.length, noiseStartedAt);
    }
  }

  // 严格时间排序：只在「最新发布」意图下启用；无发布时间的条目沉底。
  // 排序放在裁判/去重之后，保证被保留的候选按真实时间展示，而不是按相关性分数。
  if (ctx.sort === 'latest') {
    // 时间序不能把“只是最近发布、标题/艺术家与查询无关”的条目顶上来；
    // 只保留 rank 阶段确认过标题/艺术家/专辑有匹配信号的候选，再按时间排。
    itemsAfterJudge = itemsAfterJudge
      .filter((candidate) => candidate.relevant !== false)
      .sort((a, b) => {
        const left = a.item.publishedAt ?? -1;
        const right = b.item.publishedAt ?? -1;
        if (right !== left) return right - left;
        if (b.score !== a.score) return b.score - a.score;
        return a.order - b.order;
      });
  }

  // diversify / select
  startedAt = Date.now();
  const selected = selectRankedBySourceCap(itemsAfterJudge, {
    limit: ctx.limit,
    // 严格时间序时不按来源配额截断：配额会让较旧但来源多样的条目插到较新条目前面。
    maxShare: ctx.sort === 'latest' ? 1 : ctx.maxShare,
    includeTail: ctx.includeTail,
  });
  record('diversify', itemsAfterJudge.length, selected.entries.length, itemsAfterJudge.length - selected.entries.length, startedAt);

  const head =
    ctx.limit > 0 ? selected.headEntries : selected.entries;
  // duplicate 不计入 filteredCount（旧语义：filteredCount 只统计被过滤的噪音/版本/裁判）。
  const judgedDropped = Object.entries(droppedReasons)
    .filter(([reason]) => reason.startsWith('song-version-judge') || reason.startsWith('noise-judge'))
    .reduce((sum, [, count]) => sum + count, 0);
  const filteredCount = audiobookDropped + versionFilteredCount + judgedDropped;

  return {
    items: selected.entries,
    head,
    availableCount: selected.availableCount,
    filteredCount,
    versionFilteredCount,
    songVersionJudgeTimedOut,
    noiseJudgeTimedOut,
    diagnostics: { stages, droppedReasons, ...(errors.length > 0 ? { errors } : {}) },
  };
}

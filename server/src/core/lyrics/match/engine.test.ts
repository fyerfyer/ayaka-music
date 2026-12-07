import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LlmChat, LlmMessage } from '../../llm/gateway.js';
import { LyricsMatchEngine } from './engine.js';
import type {
  CandidateEvaluation,
  LyricsCandidate,
  LyricsCandidateMatch,
  LyricsPlan,
} from './types.js';

const item: MusicItem = {
  platform: 'local',
  id: 'local-1',
  title: '【P丸様。】明日の私に幸あれ',
  artist: '濑户岛灿八',
  duration: 220,
};

const plan: LyricsPlan = {
  titles: ['明日の私に幸あれ'],
  artists: ['P丸様。'],
  confidence: 'medium',
  version: 7,
  origin: 'llm',
  source: 'llm',
  reasons: [],
};

function candidate(
  provider: string,
  providerId: string,
  artists: string[],
  duration: number,
  withLyrics = true,
  withTranslation = false,
): LyricsCandidate {
  return {
    provider,
    providerId,
    title: '明日の私に幸あれ',
    artists,
    duration,
    ...(withLyrics
      ? {
          lrc: `[ti:明日の私に幸あれ]\n[ar:${artists[0] ?? ''}]\n[00:01.00]line one\n[00:02.00]line two`,
          synced: true,
          tlyric: withTranslation ? '[00:01.00]第一行' : null,
          romalrc: withTranslation ? '[00:01.00]line one' : null,
        }
      : {}),
  };
}

function match(
  value: LyricsCandidate,
  score: number,
  confidence: CandidateEvaluation['confidence'] = score >= 13 ? 'high' : 'medium',
  accepted = true,
): LyricsCandidateMatch {
  return {
    candidate: value,
    evaluation: {
      accepted,
      score,
      confidence,
      signals: { title: 5, artist: score >= 13 ? 4 : 0, duration: 2, album: 0, script: 0, version: 0 },
      reasons: score >= 13 ? ['标题精确', '艺术家匹配', '时长接近'] : ['标题精确', '艺术家未匹配', '时长接近'],
    },
  };
}

function fakeLlm(
  reply: {
    ranking: number[];
    sameWork: boolean;
    confidence: 'high' | 'medium' | 'low';
    reason?: string;
  } | Error,
): LlmChat & { calls: number; messages: LlmMessage[][] } {
  const llm = {
    calls: 0,
    messages: [] as LlmMessage[][],
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: async () => {
      throw new Error('unused');
    },
    complete: (async (_schema: unknown, messages: LlmMessage[]) => {
      llm.calls += 1;
      llm.messages.push(messages);
      if (reply instanceof Error) throw reply;
      return reply;
    }) as unknown as LlmChat['complete'],
  };
  return llm;
}

function engine(llm: LlmChat): LyricsMatchEngine {
  return new LyricsMatchEngine({
    llm,
    maxCandidates: () => 12,
    budgetMs: () => 1_000,
  });
}

function noLoad(value: LyricsCandidate): Promise<LyricsCandidate | null> {
  return Promise.resolve(value.lrc ? value : null);
}

function untrustedPayload(content: unknown): Record<string, unknown> {
  const match = /^<untrusted_source_data>\n([\s\S]*)\n<\/untrusted_source_data>$/.exec(String(content));
  assert.ok(match, '用户消息必须用不可信数据分隔符包裹');
  return JSON.parse(match[1]!) as Record<string, unknown>;
}

test('engine：LLM 可把带译文的网易云 medium 排到 LRCLIB high 前面', async () => {
  const llm = fakeLlm({
    ranking: [1, 0],
    sameWork: true,
    confidence: 'high',
    reason: '同曲，网易云带译文/罗马音',
  });
  const lrclib = match(candidate('lrclib', '1', ['ナナヲアカリ'], 220), 13, 'high');
  const netease = match(candidate('cross-source', '2', ['七音阿卡莉'], 215, true, true), 9, 'medium');
  const decision = await engine(llm).decide(item, plan, [lrclib, netease], { load: noLoad });
  assert.equal(decision.status, 'llm');
  assert.equal(decision.chosen?.candidate.provider, 'cross-source');
  assert.equal(decision.ranked[0]?.candidate.provider, 'cross-source');
  assert.equal(decision.confidence, 'high');
  assert.equal(decision.reason, '同曲，网易云带译文/罗马音');
  assert.equal(decision.considered, 2);
});

test('engine：同 provider 重复候选去重，窗口按 provider 轮转包含网易云', async () => {
  const llm = fakeLlm({ ranking: [0, 1, 2], sameWork: true, confidence: 'high' });
  const matches = [
    match(candidate('lrclib', '1', ['ナナヲアカリ'], 219), 13),
    match(candidate('lrclib', '2', ['ナナヲアカリ'], 219.5), 13),
    match(candidate('lrclib', '3', ['ナナヲアカリ'], 220), 13),
    match(candidate('cross-source', '4', ['七音阿卡莉'], 215, true, true), 9),
    match(candidate('cross-source', '5', ['七音阿卡莉'], 216, true, true), 9),
    match(candidate('lrcapi', '6', [], 220), 7, 'medium'),
  ];
  const decision = await engine(llm).decide(item, plan, matches, { load: noLoad });
  assert.equal(decision.status, 'llm');
  assert.equal(llm.calls, 1);
  const payload = untrustedPayload(llm.messages[0]?.[1]?.content);
  const candidates = payload.candidates as Array<{ provider: string }>;
  const providers = candidates.map((entry) => entry.provider);
  assert.equal(providers.filter((provider: string) => provider === 'lrclib').length, 1);
  assert.equal(providers.includes('cross-source'), true);
  assert.equal(decision.considered, 3);
});

test('engine：LLM 失败不自动选择，ranked 按规则分展示', async () => {
  const llm = fakeLlm(new Error('timeout'));
  const high = match(candidate('lrclib', '1', ['ナナヲアカリ'], 220), 13, 'high');
  const low = match(candidate('cross-source', '2', ['七音阿卡莉'], 215, true, true), 9, 'medium');
  const decision = await engine(llm).decide(item, plan, [low, high], { load: noLoad });
  assert.equal(decision.status, 'failed');
  assert.equal(decision.chosen, null);
  assert.deepEqual(
    decision.ranked.map((entry) => entry.candidate.provider),
    ['lrclib', 'cross-source'],
  );
});

test('engine：LLM 高置信否决时不自动选择', async () => {
  const llm = fakeLlm({ ranking: [0, 1], sameWork: false, confidence: 'high' });
  const decision = await engine(llm).decide(
    item,
    plan,
    [
      match(candidate('lrclib', '1', ['ナナヲアカリ'], 220), 13, 'high'),
      match(candidate('cross-source', '2', ['七音阿卡莉'], 215, true, true), 9, 'medium'),
    ],
    { load: noLoad },
  );
  assert.equal(decision.status, 'veto');
  assert.equal(decision.chosen, null);
  assert.equal(decision.confidence, 'high');
});

test('engine：LLM 可选规则 accepted=false 但非硬拒绝的候选', async () => {
  const llm = fakeLlm({ ranking: [0, 1], sameWork: true, confidence: 'high' });
  const soft = match(candidate('cross-source', '1', ['七音阿卡莉'], 215, true, true), 0, 'low', false);
  const hard = match(candidate('lrclib', '2', ['ナナヲアカリ'], 220), 13, 'high', true);
  const decision = await engine(llm).decide(item, plan, [soft, hard], { load: noLoad });
  assert.equal(decision.status, 'llm');
  assert.equal(decision.chosen?.candidate.provider, 'cross-source');
});

test('engine：LLM 首选没有歌词时，按排序取下一个可用候选', async () => {
  const llm = fakeLlm({ ranking: [0, 1], sameWork: true, confidence: 'high' });
  const noLyrics = match(candidate('cross-source', '1', ['七音阿卡莉'], 215, false), 9, 'medium');
  const withLyrics = match(candidate('lrclib', '2', ['ナナヲアカリ'], 220), 13, 'high');
  const decision = await engine(llm).decide(item, plan, [noLyrics, withLyrics], { load: noLoad });
  assert.equal(decision.status, 'llm');
  assert.equal(decision.chosen?.candidate.provider, 'lrclib');
});

test('engine：候选加载并发上限 3，并把 signal 透传给 loader', async () => {
  const llm = fakeLlm(new Error('llm down'));
  const controller = new AbortController();
  const matches = Array.from({ length: 12 }, (_, index) =>
    match(candidate('lrclib', String(index), [`artist${index}`], 200 + index, false), 13),
  );
  let active = 0;
  let peak = 0;
  let loads = 0;
  const signals: Array<AbortSignal | undefined> = [];
  const decision = await engine(llm).decide(item, plan, matches, {
    signal: controller.signal,
    load: async (value, signal) => {
      loads += 1;
      signals.push(signal);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { ...value, lrc: '[00:01.00]loaded' };
    },
  });
  assert.equal(loads, 12);
  assert.ok(peak <= 3, `并发峰值 ${peak} 超过 3`);
  assert.ok(signals.every((signal) => signal === controller.signal));
  assert.equal(decision.status, 'failed');
});

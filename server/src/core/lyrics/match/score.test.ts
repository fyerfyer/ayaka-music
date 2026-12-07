import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { evaluateCandidate, scoreCandidate } from './score.js';
import type { LyricsCandidate, LyricsIdentity } from './types.js';

const iiiSource: MusicItem = {
  platform: 'bilibili',
  id: 'BV1Aw4m1i7fU',
  title: '【original anime MV】III【hololive/示例艺人＆可波・卡娜埃露】',
  artist: '示例艺人Official',
  duration: 193,
  extra: { tags: ['hololive', 'サンプルアーティスト', 'Kobo Kanaeru', '示例艺人'] },
};

const iiiIdentity: LyricsIdentity = {
  titles: ['III', 'I I I'],
  artists: ['サンプルアーティスト', '示例艺人', 'Kobo Kanaeru'],
  confidence: 'high',
};

function candidate(partial: Partial<LyricsCandidate>): LyricsCandidate {
  return {
    provider: 'lrcapi',
    providerId: 'x',
    title: '',
    artists: [],
    ...partial,
  };
}

test('score：III 的 Athletics 错配被拒绝，サンプルアーティスト正确候选被接受', () => {
  const wrong = evaluateCandidate(
    iiiSource,
    iiiIdentity,
    candidate({
      providerId: 'athletics',
      title: 'III',
      artists: ['Athletics'],
      album: 'Who You Are Is Not Enough',
    }),
  );
  assert.equal(wrong.accepted, false);
  assert.ok(wrong.reasons.includes('泛标题'));

  const correct = evaluateCandidate(
    iiiSource,
    iiiIdentity,
    candidate({
      providerId: 'marine',
      title: 'I I I',
      artists: ['サンプルアーティスト', 'Kobo Kanaeru'],
      duration: 184,
    }),
  );
  assert.equal(correct.accepted, true);
  assert.equal(correct.confidence, 'high');
  assert.ok(correct.score >= 9, `score=${correct.score}`);
});

test('score：精确标题 + 艺人即可 high，时长/专辑只参与排序', () => {
  const source: MusicItem = {
    platform: 'bilibili',
    id: 'BV1',
    title: '【4K】YOASOBI《夜に駆ける》',
    artist: '搬运UP',
    duration: 220,
  };
  const identity: LyricsIdentity = {
    titles: ['夜に駆ける'],
    artists: ['YOASOBI'],
    confidence: 'high',
  };
  const result = evaluateCandidate(
    source,
    identity,
    candidate({ title: '夜に駆ける', artists: ['YOASOBI'] }),
  );
  assert.equal(result.accepted, true);
  assert.equal(result.confidence, 'high');
});

test('score：精确标题 + 时长 ±10s 可接受（本地 cover 原唱未知时）', () => {
  const source: MusicItem = {
    platform: 'local',
    id: 'local-iris',
    title: '示例曲 covered by 示例歌手',
    artist: '示例上传者',
    duration: 158,
  };
  const identity: LyricsIdentity = {
    titles: ['示例曲'],
    artists: [],
    confidence: 'medium',
  };
  const result = evaluateCandidate(
    source,
    identity,
    candidate({
      provider: 'cross-source',
      providerId: '2745026895',
      title: '示例曲',
      artists: ['米津玄師'],
      duration: 151,
    }),
  );
  assert.equal(result.accepted, true);
  assert.equal(result.confidence, 'medium');
  assert.ok(result.signals.duration > 0);
});

test('score：feat./ft./with 客串署名不影响标题精确匹配', () => {
  const source: MusicItem = {
    platform: 'bilibili',
    id: 'BV1SY1Xz8EJL',
    title: 'サンプル曲（Trick Heart） / MIMI covered by 佳鏡院',
    artist: '佳鏡院official',
    duration: 167,
  };
  const identity: LyricsIdentity = {
    titles: ['サンプル曲', 'Trick Heart'],
    artists: ['MIMI'],
    confidence: 'high',
  };
  const result = evaluateCandidate(
    source,
    identity,
    candidate({
      provider: 'cross-source',
      providerId: '3335544260',
      title: 'サンプル曲 (feat. 重音テト)',
      artists: ['MIMI', '重音テト'],
      duration: 157,
    }),
  );
  assert.equal(result.accepted, true);
  assert.equal(result.confidence, 'high');
  assert.ok(result.signals.title >= 5);
});

test('score：精确标题 + 艺术家/时长匹配才接受；同名中文/伴奏/无关标题拒绝', () => {
  const source: MusicItem = {
    platform: 'bilibili',
    id: 'BV1',
    title: '【4K】YOASOBI《夜に駆ける》',
    artist: '搬运UP',
    duration: 276,
  };
  const identity: LyricsIdentity = {
    titles: ['夜に駆ける'],
    artists: ['YOASOBI'],
    confidence: 'high',
  };
  const correct = evaluateCandidate(
    source,
    identity,
    candidate({ title: '夜に駆ける', artists: ['YOASOBI'], duration: 275 }),
  );
  assert.equal(correct.accepted, true);
  assert.ok(correct.score >= 9, `score=${correct.score}`);

  const chinese = evaluateCandidate(
    source,
    identity,
    candidate({ title: '向夜晚奔去', artists: ['某中文歌手'], duration: 275 }),
  );
  assert.equal(chinese.accepted, false);

  const instrumental = evaluateCandidate(
    source,
    identity,
    candidate({ title: '夜に駆ける (Off Vocal)', artists: ['YOASOBI'], duration: 275 }),
  );
  assert.equal(instrumental.accepted, false);

  const unrelated = evaluateCandidate(
    source,
    identity,
    candidate({ title: '群青', artists: ['YOASOBI'], duration: 276 }),
  );
  assert.equal(unrelated.accepted, false);
});

test('score：只有精确标题、没有艺术家/时长/专辑佐证时拒绝', () => {
  const source: MusicItem = {
    platform: 'bilibili',
    id: 'BV1',
    title: '【4K】YOASOBI《夜に駆ける》',
    artist: '搬运UP',
  };
  const identity: LyricsIdentity = {
    titles: ['夜に駆ける'],
    artists: ['YOASOBI'],
    confidence: 'high',
  };
  const bare = evaluateCandidate(
    source,
    identity,
    candidate({ title: '夜に駆ける', artists: ['某翻唱歌手'] }),
  );
  assert.equal(bare.accepted, false);

  const withDuration = evaluateCandidate(
    { ...source, duration: 276 },
    identity,
    candidate({ title: '夜に駆ける', artists: ['某翻唱歌手'], duration: 275 }),
  );
  assert.equal(withDuration.accepted, true);
});

test('score：版本软标记只降权，硬标记直接拒绝', () => {
  const source: MusicItem = {
    platform: 'bilibili',
    id: 'BV1',
    title: '【4K】YOASOBI《夜に駆ける》',
    artist: '搬运UP',
    duration: 276,
  };
  const identity: LyricsIdentity = {
    titles: ['夜に駆ける'],
    artists: ['YOASOBI'],
    confidence: 'high',
  };
  const live = evaluateCandidate(
    source,
    identity,
    candidate({ title: '夜に駆ける (Live)', artists: ['YOASOBI'], duration: 275 }),
  );
  assert.equal(live.accepted, true);
  assert.ok(live.signals.version < 0);
});

test('scoreCandidate：搜索侧旧签名仍可用', () => {
  const source: MusicItem = {
    platform: 'bilibili',
    id: 'BV1',
    title: '夜に駆ける',
    artist: 'YOASOBI',
    duration: 276,
  };
  const score = scoreCandidate(source, {
    platform: 'netease-music',
    id: 'a',
    title: '夜に駆ける',
    artist: 'YOASOBI',
    duration: 275,
  });
  assert.ok(score >= 9);
});

test('evaluateCandidate：日文原曲名 + 原唱匹配时，时长差 8s 仍可 high（愛迷挽歌回归）', () => {
  const item: MusicItem = {
    platform: 'local',
    id: 'local-elegy',
    title: '2.【柊南】愛迷挽歌',
    artist: '玩二次元的',
    duration: 185,
    extra: {
      embedded: {
        source: 'netease-163',
        kind: 'dj',
        description: '我唱了DECO*27先生的爱迷挽歌',
      },
    },
  };
  const evaluation = evaluateCandidate(
    item,
    { titles: ['愛迷エレジー'], artists: ['DECO*27'], confidence: 'high' },
    candidate({
      provider: 'cross-source',
      providerId: 'netease-music:28152558',
      title: '愛迷エレジー',
      artists: ['DECO*27', '初音ミク'],
      duration: 177,
    }),
  );
  assert.equal(evaluation.accepted, true);
  assert.equal(evaluation.confidence, 'high');
});

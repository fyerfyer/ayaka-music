import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectEntryVersions,
  detectVersions,
  filterVersionNoise,
  parseQueryIntent,
  querySubject,
  shouldFilterVersion,
} from './index.js';
import { coreTitle } from '../text/title.js';
import { textSimilarity } from '../text/similarity.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

function item(overrides: Partial<MusicItem>): MusicItem {
  return {
    platform: 'netease-music',
    id: '1',
    title: 'Snow halation',
    artist: "μ's",
    ...overrides,
  };
}

test('版本识别：伴奏/纯音乐/器乐/卡拉OK/教学都命中硬过滤', () => {
  const cases: Array<[string, string, string]> = [
    ['Snow halation (Instrumental)', '', 'instrumental'],
    ['Snow Halation（伴奏）', '', 'instrumental'],
    ['Snow Halation (Piano Ver.)', '', 'arrangement'],
    ['【钢琴】Snow Halation钢琴改编', '', 'arrangement'],
    ['【钢琴】snow halation（Cover μ‘s）', '', 'arrangement'],
    ['【口琴】入教曲 snow halation', '', 'arrangement'],
    ['【小号】《LoveLive》Snow Halation', '', 'arrangement'],
    ['「アイドル (偶像)」钢琴编曲 (曲谱视频)', '', 'arrangement'],
    ['Snow halation【μ\'s】动态鼓谱', '', 'tutorial'],
    ['Snow Halation乐队总谱', '', 'tutorial'],
    ['【卡拉OK】Snow halation', '', 'karaoke'],
    ['Snow Halation', 'Animenz Piano', 'arrangement'],
  ];
  for (const [title, artist, flag] of cases) {
    const info = detectVersions(title, artist);
    assert.ok(info.flags.includes(flag as never), `${title} 应命中 ${flag}，实际 ${info.flags.join(',')}`);
    assert.equal(info.hard, true, `${title} 应属于硬过滤`);
  }
});

test('版本识别：Love Live! 企划名不能误判成 Live 版本', () => {
  assert.equal(detectVersions('Snow Halation (From Love Live)').flags.includes('live'), false);
  assert.equal(detectVersions('Snow halation - Love Live! OST').flags.includes('live'), false);
  assert.equal(detectVersions('Snow Halation (Live at Tokyo Dome)').flags.includes('live'), true);
});

test('版本识别：Piano Man 不能因为标题里的钢琴词被误杀', () => {
  const info = detectVersions('Piano Man', 'Billy Joel');
  assert.equal(info.flags.includes('arrangement'), false);
  assert.equal(info.hard, false);
});

test('无伴奏 = 阿卡贝拉，不等于 instrumental/伴奏', () => {
  const info = detectVersions('Snow Halation【无伴奏女声合唱SSA】');
  assert.equal(info.flags.includes('instrumental'), false);
});

test('版本识别：Live / Cover / Remix 只降权，不硬过滤', () => {
  const live = detectVersions('Snow Halation (Live)', 'Liyuu');
  assert.ok(live.flags.includes('live'));
  assert.equal(live.hard, false);

  const cover = detectVersions("Snow halation（翻自 μ's）", 'Akie');
  assert.ok(cover.flags.includes('cover'));
  assert.equal(cover.hard, false);
});

test('版本识别：切片/杂谈命中 clip 硬过滤，裸「电台」不命中', () => {
  for (const title of ['Snow halation 切片', 'Snow halation 杂谈', 'Snow halation 电台版', 'Snow halation preview']) {
    const info = detectVersions(title);
    assert.ok(info.flags.includes('clip'), `${title} 应命中 clip`);
    assert.equal(info.hard, true);
  }
  assert.equal(detectVersions('Snow halation 深夜电台').flags.includes('clip'), false);
  assert.equal(detectVersions('Snow halation 电台').flags.includes('clip'), false);
});

test('版本识别：播客频道名不做器乐信号，音乐条目仍识别演奏者', () => {
  const podcast = detectVersions('Snow halation', 'Piano Radio', { artistSignals: false });
  assert.equal(podcast.flags.includes('arrangement'), false);

  const music = detectVersions('Snow halation', 'Animenz Piano');
  assert.ok(music.flags.includes('arrangement'));
});

test('版本识别：Bootleg 在标题开头也能命中 remix', () => {
  assert.ok(detectVersions('Bootleg Snow halation').flags.includes('remix'));
});

test('detectEntryVersions：podcast 类型不把频道名当器乐信号', () => {
  const podcast = detectEntryVersions({
    platform: 'netease-podcast',
    id: '1',
    title: 'Snow halation',
    artist: 'Piano Radio',
    type: 'podcast',
  });
  assert.equal(podcast.flags.includes('arrangement'), false);
});

test('查询意图：明确要伴奏/纯音乐/翻唱时放行对应版本', () => {
  const instrumental = parseQueryIntent('Snow halation 伴奏');
  assert.ok(instrumental.has('instrumental'));

  const pure = parseQueryIntent('Snow halation 纯音乐');
  assert.ok(pure.has('instrumental'));
  assert.ok(pure.has('arrangement'));

  const cover = parseQueryIntent('Snow halation 翻唱');
  assert.ok(cover.has('cover'));

  const clip = parseQueryIntent('Snow halation 切片');
  assert.ok(clip.has('clip'));

  const normal = parseQueryIntent('Snow halation');
  assert.equal(normal.size, 0);
});

test('硬过滤：普通查询隐藏伴奏/器乐，明确查询保留', () => {
  const items = [
    item({ id: 'original' }),
    item({ id: 'inst', title: 'Snow halation (Instrumental)' }),
    item({ id: 'piano', title: 'Snow halation (Piano Ver.)' }),
    item({ id: 'cover', title: "Snow halation（翻自 μ's）", artist: 'Akie' }),
    item({ id: 'live', title: 'Snow Halation (Live)', artist: 'Liyuu' }),
  ];
  const normal = filterVersionNoise(items, parseQueryIntent('Snow halation'));
  assert.deepEqual(normal.items.map((entry) => entry.id), ['original', 'cover', 'live']);
  assert.equal(normal.filteredCount, 2);

  const wantInst = filterVersionNoise(items, parseQueryIntent('Snow halation 纯音乐'));
  assert.ok(wantInst.items.some((entry) => entry.id === 'inst'));
  assert.ok(wantInst.items.some((entry) => entry.id === 'piano'));
});

test('coreTitle / querySubject / textSimilarity', () => {
  assert.equal(coreTitle('【Animenz】Snow Halation (2020)'), 'snow halation');
  assert.equal(querySubject('Snow halation 伴奏'), 'snow halation');
  assert.equal(querySubject('Snow halation 翻唱'), 'snow halation');
  assert.ok(textSimilarity('Snow halation', 'Snow Halation') > 0.99);
  assert.ok(textSimilarity('Snow halation', 'Snow Halation (Live)') < 1);
  assert.equal(shouldFilterVersion(detectVersions('普通歌曲'), new Set()), false);
});

test('版本识别：Talk that Talk 不是切片，Love Live 不是 Live 查询意图', () => {
  assert.equal(detectVersions('Talk that Talk', 'TWICE').flags.includes('clip'), false);
  assert.equal(parseQueryIntent('Love Live Snow halation').size, 0);
  assert.match(querySubject('Love Live Snow halation'), /love live/);
  assert.equal(parseQueryIntent('Snow halation Live').has('live'), true);
});

test('版本识别：short 与 clip 不再重叠，查询 short 不会误杀切片标签以外的短版', () => {
  assert.deepEqual(detectVersions('Snow halation (TV size)').flags, ['short']);
  assert.deepEqual(parseQueryIntent('Snow halation short'), new Set(['short']));
  assert.deepEqual(detectVersions('Snow halation 切片').flags, ['clip']);
});

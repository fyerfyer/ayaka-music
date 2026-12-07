import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractArtistCandidates,
  extractQuotedTitle,
  isNoiseSegment,
  stripFeatCredit,
  textSimilarity,
  titleCandidates,
} from './identity.js';

test('titleCandidates：括号内容先分类，真实歌名不被无条件删除', () => {
  assert.ok(
    titleCandidates('BoA【JEWEL SONG】AIメタル女子がメタルユーロビートにカバーした AI cover J-Ro').some(
      (candidate) => candidate.text === 'JEWEL SONG',
    ),
  );
  assert.equal(titleCandidates('【重音テト】ジェラート【怠惰駄堕】')[0]!.text, 'ジェラート');
  assert.equal(titleCandidates('【初音ミク】ジェシカ')[0]!.text, 'ジェシカ');
  assert.equal(titleCandidates('【4K】YOASOBI《夜に駆ける》')[0]!.text, '夜に駆ける');
  assert.equal(
    titleCandidates('YOASOBI 夜に駆ける (Yoru ni Kakeru) Official Music Video')[0]!.text,
    'YOASOBI 夜に駆ける',
  );
});

test('isNoiseSegment：质量/字幕/版本括号是噪声，歌名括号不是', () => {
  assert.equal(isNoiseSegment('4K顶级画质'), true);
  assert.equal(isNoiseSegment('Official Music Video'), true);
  assert.equal(isNoiseSegment('歌ってみた'), true);
  assert.equal(isNoiseSegment('JEWEL SONG'), false);
  assert.equal(isNoiseSegment('初音ミク'), false);
});

test('extractQuotedTitle：跳过字幕噪声，保留真正的引号歌名', () => {
  assert.equal(extractQuotedTitle('【4K】「中日字幕」YOASOBI「咲き誇れ」Official Music Video'), '咲き誇れ');
  assert.equal(extractQuotedTitle('【4K】YOASOBI《夜に駆ける》现场'), '夜に駆ける');
  assert.equal(extractQuotedTitle('BOA【JEWEL SONG】'), null);
});

test('extractArtistCandidates：破折号/括号/by 都能抽原唱候选', () => {
  const artists = extractArtistCandidates('Hylen/Eye - マジェスティック・サディスティック(Hylen Remix)');
  assert.ok(artists.includes('Hylen/Eye'));
  assert.ok(extractArtistCandidates('【重音テト】ジェラート【怠惰駄堕】').includes('重音テト'));
  assert.ok(extractArtistCandidates('アイネクライネ by 米津玄師').includes('米津玄師'));
});

test('stripFeatCredit：剥离客串署名，不误伤 Live/Remix 等版本词', () => {
  assert.equal(stripFeatCredit('サンプル曲 (feat. 重音テト)'), 'サンプル曲');
  assert.equal(stripFeatCredit('Song（with 某歌手）'), 'Song');
  assert.equal(stripFeatCredit('Song (Live)'), 'Song (Live)');
  assert.equal(stripFeatCredit('Song (Remix)'), 'Song (Remix)');
});

test('extractArtistCandidates：文件名里的 ⧸ / covered by 抽出原唱与翻唱者', () => {
  const artists = extractArtistCandidates('サンプル曲 ⧸ MIMI covered by 佳鏡院');
  assert.ok(artists.includes('MIMI'));
  assert.ok(artists.includes('佳鏡院'));
  assert.ok(!artists.includes('MIMI covered by 佳鏡院'));
});

test('textSimilarity：标题包含/近似可识别，无关标题接近 0', () => {
  assert.equal(textSimilarity('夜に駆ける', '夜に駆ける'), 1);
  assert.ok(textSimilarity('夜に駆ける', 'YOASOBI 夜に駆ける') >= 0.8);
  assert.ok(textSimilarity('夜に駆ける', '群青') < 0.2);
});

test('titleCandidates：不要从真实标题里删掉 Live/Official 等普通词', () => {
  assert.equal(titleCandidates('Love Live! Snow halation')[0]!.text, 'Love Live! Snow halation');
  assert.equal(titleCandidates('Live and Learn')[0]!.text, 'Live and Learn');
  assert.ok(
    titleCandidates('Official髭男dism - Pretender').some((candidate) => candidate.text.includes('Official髭男dism')),
  );
});

test('titleCandidates：复合字幕词不当作歌名', () => {
  const candidates = titleCandidates('【4K】「中日字幕」YOASOBI「咲き誇れ」Official Music Video');
  assert.equal(candidates[0]!.text, '咲き誇れ');
  assert.ok(!candidates.some((candidate) => candidate.text.includes('中日')));
});

test('titleCandidates / artist：引号歌名优先，但 outside 候选仍保留给 scorer', () => {
  const titles = titleCandidates('Ado「うっせぇわ」');
  assert.equal(titles[0]!.text, 'うっせぇわ');
  assert.ok(titles.some((candidate) => candidate.text === 'Ado'));
  assert.ok(extractArtistCandidates('Ado「うっせぇわ」').includes('Ado'));
});

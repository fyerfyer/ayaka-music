import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  channelKindAdjustment,
  inferOwnership,
  inferRelation,
  inferRole,
  matchChannelName,
} from './match.js';

test('matchChannelName：区分同名小号与真正的频道名', () => {
  const exact = matchChannelName('Alpha', 'Alpha');
  assert.equal(exact.score, 1);
  assert.equal(exact.kind, 'unknown');

  const fan = matchChannelName('Alpha', 'Alpha个人向');
  assert.ok(fan.score >= 0.85);
  assert.equal(fan.kind, 'fan');

  const playlist = matchChannelName('Alpha', 'Alpha&Beta专属养耳朵歌单');
  assert.ok(playlist.score < 0.7);
  assert.equal(playlist.kind, 'playlist');

  const otherPerson = matchChannelName('Alpha', 'ALPHA-TANAKA');
  assert.ok(otherPerson.score < 0.5, `ALPHA-TANAKA 不应高匹配: ${otherPerson.score}`);

  const officialName = matchChannelName('Alpha', 'Alpha_Official');
  assert.ok(officialName.score >= 0.85);
  assert.equal(officialName.kind, 'official');

  const suffix = matchChannelName('Alpha', '前缀_Alpha');
  assert.ok(suffix.score < 0.7);
});

test('inferRelation：歌手=self，播客频道看上传者，B 站小号不冒充官方', () => {
  assert.equal(
    inferRelation({
      kind: 'artist',
      name: 'サンプルアーティスト',
      query: '示例艺人',
      aliases: ['示例艺人'],
      channelKind: 'unknown',
      nameScore: 1,
    }),
    'self',
  );
  assert.equal(
    inferRelation({
      kind: 'podcast_channel',
      name: '示例艺人Marine',
      query: '示例艺人',
      ownerName: '帕里s',
      channelKind: 'unknown',
      nameScore: 0.8,
    }),
    'fan',
  );
  assert.equal(
    inferRelation({
      kind: 'podcast_channel',
      name: 'Alpha',
      query: 'Alpha',
      ownerName: 'Alpha',
      channelKind: 'unknown',
      nameScore: 1,
    }),
    'self',
  );
  assert.equal(
    inferRelation({
      kind: 'up',
      name: '示例频道__Official',
      query: '示例频道',
      fans: 2_389,
      channelKind: 'official',
      nameScore: 0.9,
    }),
    'unknown',
  );
  assert.equal(
    inferRelation({
      kind: 'up',
      name: '示例频道_Official',
      query: '示例频道',
      fans: 2_050_597,
      channelKind: 'official',
      nameScore: 0.9,
    }),
    'self',
  );
});

test('channelKindAdjustment：未认证的 official 名字要压分，粉丝/歌单也降权', () => {
  assert.ok(
    channelKindAdjustment({ kind: 'official', name: 'Alpha_Official', verified: false }).delta < 0,
  );
  assert.ok(channelKindAdjustment({ kind: 'official', name: 'Alpha', verified: true }).delta > 0);
  assert.ok(channelKindAdjustment({ kind: 'fan', name: 'Alpha个人向' }).delta < 0);
  assert.ok(channelKindAdjustment({ kind: 'playlist', name: 'Alpha歌单' }).delta < 0);
});

test('matchChannelName：平台别名与繁简/异体字折叠', () => {
  const marine = matchChannelName('示例艺人', 'サンプルアーティスト', undefined, {
    aliases: ['示例艺人', '船长'],
  });
  assert.equal(marine.score, 1);
  assert.equal(marine.matchedAlias, '示例艺人');

  const kanon = matchChannelName('示例频道', '示例频道_Official');
  assert.ok(kanon.score >= 0.85, `眞/真 应折叠: ${kanon.score}`);

  const hime = matchChannelName('示例组合', '示例组合Official');
  assert.ok(hime.score >= 0.85);
});

test('matchChannelName：CJK 前缀 + 另一个名字只进 fuzzy，不当成本人', () => {
  assert.ok(matchChannelName('向日葵', '向日葵なっつofficial').score < 0.85);
  assert.ok(matchChannelName('向日葵', '向日葵远程控制').score < 0.85);
  assert.ok(matchChannelName('向日葵', '本间向日葵Official').score < 0.85);
  assert.ok(matchChannelName('向日葵', '日本唱见向日葵').score < 0.85);
  assert.ok(matchChannelName('向日葵', '向日葵Marine').score < 0.85);
});

test('matchChannelName：自用频道装饰不影响精确匹配，但个人向仍保持粉丝语义', () => {
  const selfUse = matchChannelName('示例企划', '【自用】示例企劃');
  assert.equal(selfUse.score, 1);
  assert.ok(selfUse.reason?.includes('去频道装饰'));

  const fan = matchChannelName('Alpha', 'Alpha个人向');
  assert.ok(fan.score >= 0.85 && fan.score < 1);
  assert.equal(fan.kind, 'fan');
});

test('inferRole/inferOwnership：播客合集与创作者分开', () => {
  assert.equal(
    inferRole({
      kind: 'podcast_channel',
      channelKind: 'unknown',
      relation: 'fan',
      nameScore: 1,
    }),
    'collection',
  );
  assert.equal(
    inferOwnership({
      kind: 'podcast_channel',
      channelKind: 'unknown',
      relation: 'fan',
      nameScore: 1,
    }),
    'fan',
  );
  assert.equal(
    inferRole({
      kind: 'artist',
      channelKind: 'unknown',
      relation: 'self',
      nameScore: 1,
    }),
    'creator',
  );
});

test('matchChannelName：规则对非 Alpha 名字同样成立', () => {
  const fan = matchChannelName('Alpha', 'Alpha个人向');
  assert.ok(fan.score >= 0.85);
  assert.equal(fan.kind, 'fan');

  const groupFan = matchChannelName('Alpha', 'Alpha_Beta粉丝');
  assert.ok(groupFan.score < 0.85, `额外人名不应进精确匹配: ${groupFan.score}`);
  assert.equal(groupFan.kind, 'fan');

  const otherLatin = matchChannelName('Alpha', 'ALPHA-TANAKA');
  assert.ok(otherLatin.score < 0.5);

  const official = matchChannelName('Alpha', 'Alpha_Official');
  assert.ok(official.score >= 0.85);
  assert.equal(official.kind, 'official');

  const playlist = matchChannelName('Alpha', 'Alpha & Beta 歌单');
  assert.ok(playlist.score < 0.7);
  assert.equal(playlist.kind, 'playlist');
});

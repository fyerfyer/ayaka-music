import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { decodeNetease163Key, extractEmbeddedMetadata } from './embedded.js';

const KEY = Buffer.from('#14ljk_!\\]&0U<\'(');
const PREFIX = "163 key(Don't modify):";

function encode(kind: 'music' | 'dj', payload: Record<string, unknown>): string {
  const cipher = createCipheriv('aes-128-ecb', KEY, null);
  const encrypted = Buffer.concat([
    cipher.update(`${kind}:${JSON.stringify(payload)}`, 'utf8'),
    cipher.final(),
  ]);
  return `${PREFIX}${encrypted.toString('base64')}`;
}

test('decodeNetease163Key：music 提取原名/艺人/译名', () => {
  const salt = encode('music', {
    musicId: 123,
    musicName: 'メロウバースデー・イヴ',
    artist: [
      ['ユジー', 1],
      ['初音ミク', 2],
    ],
    album: 'Memorabilia',
    alias: ['TV动画主题曲'],
    transNames: ['缤纷的生日前夜'],
  });
  const decoded = decodeNetease163Key(salt);
  assert.ok(decoded);
  assert.equal(decoded.source, 'netease-163');
  assert.equal(decoded.kind, 'music');
  assert.equal(decoded.musicName, 'メロウバースデー・イヴ');
  assert.deepEqual(decoded.artists, ['ユジー', '初音ミク']);
  assert.equal(decoded.album, 'Memorabilia');
  assert.deepEqual(decoded.aliases, ['TV动画主题曲']);
  assert.deepEqual(decoded.transNames, ['缤纷的生日前夜']);
});

test('decodeNetease163Key：dj 提取 programDesc 与 mainMusic', () => {
  const salt = encode('dj', {
    programId: 9,
    programName: '19.【柊南】悠然的生日前夜',
    programDesc: 'sm25338454 我唱了尤吉的 mellow birthday·eve 初音Ver.',
    radioName: '柊南',
    brand: '柊南',
    mainMusic: {
      musicName: '19.【柊南】悠然的生日前夜',
      artist: [],
      album: '未知专辑',
    },
  });
  const decoded = decodeNetease163Key(salt);
  assert.ok(decoded);
  assert.equal(decoded.kind, 'dj');
  assert.match(decoded.description ?? '', /mellow birthday/);
  assert.equal(decoded.programName, '19.【柊南】悠然的生日前夜');
  assert.equal(decoded.radioName, '柊南');
  assert.equal(decoded.brand, '柊南');
  assert.equal(decoded.musicName, '19.【柊南】悠然的生日前夜');
  assert.equal(decoded.album, '未知专辑');
});

test('extractEmbeddedMetadata：优先 163 key，忽略无法解密的密文', () => {
  const salt = encode('music', { musicName: '原曲', artist: [['作者', 1]] });
  const embedded = extractEmbeddedMetadata(['163 key(Don\'t modify):broken', salt]);
  assert.ok(embedded);
  assert.equal(embedded.source, 'netease-163');
  assert.equal(embedded.musicName, '原曲');
});

test('extractEmbeddedMetadata：无 163 key 时退化为普通注释', () => {
  const embedded = extractEmbeddedMetadata(['  ', '本家様：sm12345\n原曲：テスト', 'Vocal：誰か']);
  assert.ok(embedded);
  assert.equal(embedded.source, 'comment');
  assert.match(embedded.description ?? '', /本家様/);
  assert.match(embedded.description ?? '', /Vocal/);
});

test('extractEmbeddedMetadata：空注释返回 undefined', () => {
  assert.equal(extractEmbeddedMetadata([]), undefined);
  assert.equal(extractEmbeddedMetadata(['   ']), undefined);
  assert.equal(extractEmbeddedMetadata(["163 key(Don't modify):broken"]), undefined);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLlwikiSong } from './llwiki.js';

const WIKITEXT = `
{{colorMod|eli=1}}
{{歌曲信息
|Color= muse
|曲名= Snow halation
|译名= 雪色光晕
|别名= Sh、SNOW
|作词= 畑 亜貴
|作曲= 山田高弘
|歌手= {{muse/link}}
|初售日期= 2010年12月22日
}}
'''{{PAGENAME}}'''是{{muse/link}}的第二张单曲。
`;

test('parseLlwikiSong：解析歌曲信息模板与别名', () => {
  const song = parseLlwikiSong(WIKITEXT, 'Snow halation');
  assert.ok(song);
  assert.equal(song?.title, 'Snow halation');
  assert.equal(song?.artist, "μ's");
  assert.deepEqual(song?.aliases, ['雪色光晕', 'Sh', 'SNOW']);
  assert.equal(song?.year, 2010);
  assert.equal(song?.source, 'llwiki');
  assert.ok(song?.url?.includes('llwiki.org'));
});

test('parseLlwikiSong：没有歌曲信息模板返回 null', () => {
  assert.equal(parseLlwikiSong('普通页面', 'Foo'), null);
});

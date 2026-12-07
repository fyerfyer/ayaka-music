import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMalThemes } from './mal.js';

const HTML = `
<div>
  <h2>Opening Theme</h2>
  <div class="theme-songs">
    <span class="theme-song-index">1:</span>
    <span class="theme-song-title">"Deep in Abyss"</span>
    <span class="theme-song-artist"> by Riko (Miyu Tomita) and Regu (Mariya Ise)</span>
    <span class="theme-song-episode">(eps 1)</span>
  </div>
</div>
<div>
  <h2>Ending Theme</h2>
  <div class="theme-songs">
    <span class="theme-song-index">1:</span>
    <span class="theme-song-title">"Tabi no Hidarite, Saihate no Migite"</span>
    <span class="theme-song-artist"> by Riko &amp; Regu</span>
  </div>
</div>
`;

test('parseMalThemes：解析 OP/ED 标题、艺人、集数并解码实体', () => {
  const themes = parseMalThemes(HTML);
  assert.equal(themes.length, 2);
  assert.deepEqual(themes[0], {
    type: 'opening',
    title: 'Deep in Abyss',
    artist: 'Riko (Miyu Tomita) and Regu (Mariya Ise)',
    episode: 'eps 1',
  });
  assert.equal(themes[1]?.type, 'ending');
  assert.equal(themes[1]?.artist, 'Riko & Regu');
});

test('parseMalThemes：没有主题结构返回空数组', () => {
  assert.deepEqual(parseMalThemes('<html><body>nothing</body></html>'), []);
});

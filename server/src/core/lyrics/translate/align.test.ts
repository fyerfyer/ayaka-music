import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LyricAlignmentRow } from '../../library/index.js';
import { mapTranslationToAlignment, parseLineTimes } from './align.js';

function alignment(partial: Partial<LyricAlignmentRow>): LyricAlignmentRow {
  return {
    line_times_json: null,
    anchors_json: null,
    slope: 1,
    intercept: 0,
    ...partial,
  } as LyricAlignmentRow;
}

test('parseLineTimes：坏数据返回 null', () => {
  assert.deepEqual(parseLineTimes('[1000,2000]'), [1000, 2000]);
  assert.equal(parseLineTimes('[]'), null);
  assert.equal(parseLineTimes('not-json'), null);
  assert.equal(parseLineTimes(null), null);
});

test('mapTranslationToAlignment：优先逐行 line_times，否则按 anchors 映射', () => {
  const byLines = alignment({ line_times_json: '[2,6]' });
  assert.equal(
    mapTranslationToAlignment('[00:01.00]一\n[00:05.00]二', byLines, 10),
    '[00:02.00]一\n[00:06.00]二',
  );

  const byAnchors = alignment({
    anchors_json: JSON.stringify([
      { oldTime: 1, newTime: 2 },
      { oldTime: 5, newTime: 6 },
    ]),
  });
  assert.equal(
    mapTranslationToAlignment('[00:01.00]一\n[00:05.00]二', byAnchors, 10),
    '[00:02.00]一\n[00:06.00]二',
  );
});

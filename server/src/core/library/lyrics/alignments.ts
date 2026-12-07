import type { DB } from '../../store.js';
import type { LyricAlignmentRow } from '../types.js';

export function getAlignment(
  db: DB,
  platform: string,
  id: string,
): LyricAlignmentRow | null {
  return (
    (db
      .prepare('SELECT * FROM lyric_alignments WHERE platform = ? AND id = ?')
      .get(platform, id) as LyricAlignmentRow | undefined) ?? null
  );
}

/** 写入/替换当前对齐产物；原始 lyrics 行保持不变。 */
export function upsertAlignment(
  db: DB,
  row: Omit<LyricAlignmentRow, 'created_at' | 'updated_at'>,
): void {
  db.prepare(
    `INSERT INTO lyric_alignments (
       platform, id, lrc, tlyric, romalrc, model, device, compute_type, language,
       separate, matched, total, anchors_json, line_times_json, slope, intercept,
       audio_source, elapsed_ms, algorithm_version, updated_at
     ) VALUES (
       @platform, @id, @lrc, @tlyric, @romalrc, @model, @device, @compute_type, @language,
       @separate, @matched, @total, @anchors_json, @line_times_json, @slope, @intercept,
       @audio_source, @elapsed_ms, @algorithm_version, datetime('now')
     )
     ON CONFLICT(platform, id) DO UPDATE SET
       lrc = excluded.lrc, tlyric = excluded.tlyric, romalrc = excluded.romalrc,
       model = excluded.model, device = excluded.device, compute_type = excluded.compute_type,
       language = excluded.language, separate = excluded.separate,
       matched = excluded.matched, total = excluded.total,
       anchors_json = excluded.anchors_json, line_times_json = excluded.line_times_json,
       slope = excluded.slope, intercept = excluded.intercept,
       audio_source = excluded.audio_source, elapsed_ms = excluded.elapsed_ms,
       algorithm_version = excluded.algorithm_version, updated_at = datetime('now')`,
  ).run(row);
}

/** AI 补翻发生在自动对齐之后：把新译文同步到对齐轴（原文/罗马音不动）。 */
export function updateAlignmentTranslation(
  db: DB,
  platform: string,
  id: string,
  tlyric: string,
): void {
  db.prepare(
    `UPDATE lyric_alignments SET tlyric = @tlyric, updated_at = datetime('now')
     WHERE platform = @platform AND id = @id`,
  ).run({ platform, id, tlyric });
}

export function deleteAlignment(db: DB, platform: string, id: string): boolean {
  return (
    db.prepare('DELETE FROM lyric_alignments WHERE platform = ? AND id = ?').run(platform, id)
      .changes > 0
  );
}

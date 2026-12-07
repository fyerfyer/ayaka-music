import type { DB } from '../../store.js';
import { prepareCached } from '../prepare.js';
import type { LyricRow, LyricsMatchRow } from '../types.js';

export interface UpsertLyricInput {
  platform: string;
  id: string;
  lrc: string | null;
  tlyric: string | null;
  romalrc: string | null;
  source: string;
  synced: number;
  matchVersion: number;
  /** 同 LRC 刷新时保留当前对齐产物；换源/换歌词时删除 */
  preserveAlignment?: boolean;
  aiTranslated?: boolean;
  matchConfidence?: string | null;
  matchReason?: string | null;
  candidateJson?: string | null;
}

/**
 * 歌词入库（同主键覆盖三轨与来源；AI 译文用专用更新方法，勿经此覆盖）。
 * 原始三轨变化意味着旧对齐产物已失效（refresh/换源），一并删除；下次播放走原始轴。
 */
export function upsertLyric(db: DB, lyric: UpsertLyricInput): void {
  const tx = db.transaction(() => {
    prepareCached(
      db,
      `INSERT INTO lyrics (
         platform, id, lrc, tlyric, romalrc, source, synced, ai_translated,
         match_version, match_confidence, match_reason, candidate_json, updated_at
       )
       VALUES (
         @platform, @id, @lrc, @tlyric, @romalrc, @source, @synced, @aiTranslated,
         @matchVersion, @matchConfidence, @matchReason, @candidateJson, datetime('now')
       )
       ON CONFLICT(platform, id) DO UPDATE SET
         lrc = excluded.lrc, tlyric = excluded.tlyric, romalrc = excluded.romalrc,
         source = excluded.source, synced = excluded.synced,
         ai_translated = excluded.ai_translated, match_version = excluded.match_version,
         match_confidence = excluded.match_confidence,
         match_reason = excluded.match_reason,
         candidate_json = excluded.candidate_json,
         translation_meta = CASE
           WHEN excluded.ai_translated = 1 THEN lyrics.translation_meta
           ELSE NULL
         END,
         updated_at = datetime('now')`,
    ).run({
      ...lyric,
      aiTranslated: lyric.aiTranslated ? 1 : 0,
      matchConfidence: lyric.matchConfidence ?? null,
      matchReason: lyric.matchReason ?? null,
      candidateJson: lyric.candidateJson ?? null,
    });
    if (!lyric.preserveAlignment) {
      prepareCached(db, 'DELETE FROM lyric_alignments WHERE platform = @platform AND id = @id').run({
        platform: lyric.platform,
        id: lyric.id,
      });
    }
  });
  tx();
}

export function getLyric(db: DB, platform: string, id: string): LyricRow | null {
  return (
    (prepareCached(db, 'SELECT * FROM lyrics WHERE platform = ? AND id = ?').get(platform, id) as
      | LyricRow
      | undefined) ?? null
  );
}

/** 删除歌词缓存（保留身份 plan/offset 表之外的其它数据）；手动改身份后强制重取。 */
export function deleteLyric(db: DB, platform: string, id: string): void {
  prepareCached(db, 'DELETE FROM lyrics WHERE platform = ? AND id = ?').run(platform, id);
}

export function getLyricsMatch(db: DB, platform: string, id: string): LyricsMatchRow | null {
  return (
    (prepareCached(db, 'SELECT * FROM lyrics_match_cache WHERE platform = ? AND id = ?').get(
      platform,
      id,
    ) as LyricsMatchRow | undefined) ?? null
  );
}

/** “重新匹配”/歌词不对时清掉身份 plan，强制下一次重新抽取。 */
export function deleteLyricsMatch(db: DB, platform: string, id: string): void {
  prepareCached(db, 'DELETE FROM lyrics_match_cache WHERE platform = ? AND id = ?').run(
    platform,
    id,
  );
}

/** 显式歌词反馈；只落反馈，不直接改歌词缓存。 */
export interface LyricsMatchFeedbackInput {
  platform: string;
  id: string;
  verdict: 'wrong' | 'correct';
  provider: string | null;
  providerId: string | null;
}

export function saveLyricsMatchFeedback(db: DB, input: LyricsMatchFeedbackInput): void {
  prepareCached(
    db,
    `INSERT INTO lyrics_match_feedback (platform, track_id, verdict, provider, provider_id, created_at)
     VALUES (@platform, @id, @verdict, @provider, @providerId, datetime('now'))`,
  ).run(input);
}

/** 保存 query plan；新的身份 plan 覆盖旧值（metadata hash 随行更新）。 */
export interface LyricsMatchPlanInput {
  platform: string;
  id: string;
  metadataHash: string;
  planJson: string;
}

export function saveLyricsMatchPlan(db: DB, input: LyricsMatchPlanInput): void {
  prepareCached(
    db,
    `INSERT INTO lyrics_match_cache (platform, id, metadata_hash, plan_json, updated_at)
     VALUES (@platform, @id, @metadataHash, @planJson, datetime('now'))
     ON CONFLICT(platform, id) DO UPDATE SET
       metadata_hash = excluded.metadata_hash,
       plan_json = excluded.plan_json,
       updated_at = datetime('now')`,
  ).run(input);
}

/** AI 补翻产物：只更新译文轨、标记与翻译元信息。 */
export function updateLyricTranslation(
  db: DB,
  platform: string,
  id: string,
  tlyric: string,
  meta?: Record<string, unknown>,
): void {
  prepareCached(
    db,
    `UPDATE lyrics
        SET tlyric = @tlyric,
            ai_translated = 1,
            translation_meta = @meta,
            updated_at = datetime('now')
      WHERE platform = @platform AND id = @id`,
  ).run({
    platform,
    id,
    tlyric,
    meta: meta ? JSON.stringify(meta) : null,
  });
}

/**
 * 设置时间轴偏移（毫秒）。无歌词行时先建空行（偏移可先于歌词存在；
 * upsertLyric 的 ON CONFLICT 不触碰 offset_ms/ai_translated，二者互不清除）。
 */
export function setLyricOffset(
  db: DB,
  platform: string,
  id: string,
  offsetMs: number,
): void {
  prepareCached(
    db,
    `INSERT INTO lyrics (platform, id, offset_ms, updated_at)
     VALUES (@platform, @id, @offsetMs, datetime('now'))
     ON CONFLICT(platform, id) DO UPDATE SET offset_ms = excluded.offset_ms, updated_at = datetime('now')`,
  ).run({ platform, id, offsetMs: Math.round(offsetMs) });
}

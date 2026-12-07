DROP INDEX IF EXISTS idx_lyrics_match_feedback_track;
DROP TABLE IF EXISTS lyrics_match_feedback;

ALTER TABLE lyrics DROP COLUMN candidate_json;
ALTER TABLE lyrics DROP COLUMN match_reason;
ALTER TABLE lyrics DROP COLUMN match_confidence;

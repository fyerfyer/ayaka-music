-- v14：歌词缓存区分同步歌词与纯文本。
-- 旧版把纯文本歌词也当“已取到”，导致页面显示暂无歌词；清理纯文本缓存，
-- 让新的 LrcApi/LRCLIB/跨源链路重新取同步歌词。同步歌词缓存保留。
ALTER TABLE lyrics ADD COLUMN synced INTEGER NOT NULL DEFAULT 0;

UPDATE lyrics
SET synced = 1
WHERE lrc GLOB '*[0-9][0-9]:[0-9][0-9]*';

DELETE FROM lyric_alignments
WHERE EXISTS (
  SELECT 1
  FROM lyrics
  WHERE lyrics.platform = lyric_alignments.platform
    AND lyrics.id = lyric_alignments.id
    AND lyrics.synced = 0
);

DELETE FROM lyrics
WHERE synced = 0 AND lrc IS NOT NULL;

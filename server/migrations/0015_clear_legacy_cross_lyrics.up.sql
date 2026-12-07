-- v15：旧版 cross-source 匹配可能把同名中文歌的歌词缓存到日文曲目（例如 B 站
-- 「【おもちぇ】纯属虚构。」被配成中文歌「送你到你家巷口」）。旧缓存不区分匹配质量，
-- 新增的语言/版本/原唱打分只在重新取词时生效，因此清掉旧 cross-source 缓存，
-- 播放时由新的 LrcApi/LRCLIB/网易云跨源链路重新匹配。direct 歌词不受影响。
DELETE FROM lyric_alignments
WHERE EXISTS (
  SELECT 1
  FROM lyrics
  WHERE lyrics.platform = lyric_alignments.platform
    AND lyrics.id = lyric_alignments.id
    AND lyrics.source = 'netease-cross'
);

DELETE FROM lyrics WHERE source = 'netease-cross';

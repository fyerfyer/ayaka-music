-- v12：保存与原始 LRC 行序一一对应的新时间轴。
-- AI 补翻发生在自动对齐之后时，译文轨是按原始行序生成的（尤其源歌词有多行同一时间），
-- 单靠 oldTime 无法区分组内行；用行号 + line_times_json 才能无损映射。
ALTER TABLE lyric_alignments ADD COLUMN line_times_json TEXT NOT NULL DEFAULT '[]';

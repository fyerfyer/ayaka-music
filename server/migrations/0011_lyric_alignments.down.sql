ALTER TABLE lyrics ADD COLUMN align_matched INTEGER;
ALTER TABLE lyrics ADD COLUMN align_total INTEGER;
DROP TABLE lyric_alignments;

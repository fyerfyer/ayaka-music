-- 本地文件的内嵌身份线索（网易云 163 key / 普通 comments）从 tracks.extra 移到 local_files，
-- 避免每次播放队列/WS 快照都把 describe 文本发给前端。
ALTER TABLE local_files ADD COLUMN embedded_json TEXT;
ALTER TABLE local_files ADD COLUMN metadata_scanned INTEGER NOT NULL DEFAULT 0;

UPDATE tracks
SET extra = json_remove(extra, '$.embedded', '$.comments', '$.embeddedScanned')
WHERE platform = 'local' AND extra IS NOT NULL AND json_valid(extra);

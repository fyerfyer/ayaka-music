-- v1 回滚：按外键依赖逆序删表
DROP TABLE IF EXISTS playlist_items;
DROP TABLE IF EXISTS playlists;
DROP TABLE IF EXISTS downloads;
DROP TABLE IF EXISTS history;
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS tracks;

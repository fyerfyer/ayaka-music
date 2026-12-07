-- v19：tracks 保存插件侧可播性，订阅/歌单/历史从曲目表还原时不丢 playable。
ALTER TABLE tracks ADD COLUMN playable INTEGER;

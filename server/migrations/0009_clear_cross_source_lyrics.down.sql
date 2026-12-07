-- 歌词缓存可重新获取，清理动作不可逆；回滚只保持 no-op 以满足 migration 成对约定。
SELECT 1;

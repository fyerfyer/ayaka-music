-- 旧版跨源搜词只按“时长接近”也可能命中无关歌曲，缓存里可能已有错配歌词。
-- 清空跨源歌词缓存，下次播放按“标题必须命中”的新规则重新获取；插件/LRCLIB/AI 译文不受影响。
DELETE FROM lyrics WHERE source = 'netease-cross';

-- v21：记录订阅是否已完成首次回填。
-- 无 publishTime 的源（网易云歌手）在 bootstrap 后第一次常规轮询可能带回旧条目；
-- 用 bootstrap_done 区分“回填”与“真正的新内容”，避免未读洪水。
ALTER TABLE subscriptions ADD COLUMN bootstrap_done INTEGER NOT NULL DEFAULT 0;

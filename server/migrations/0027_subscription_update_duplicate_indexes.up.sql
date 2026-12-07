-- 更新流按页批量取重复项（duplicate_of IN (...)）与按来源取重复项；
-- 原先只有 group/published_at 索引，listDuplicates 每行都全表扫描。
CREATE INDEX idx_subscription_updates_duplicate ON subscription_updates(duplicate_of);
CREATE INDEX idx_subscription_updates_subscription_duplicate
  ON subscription_updates(subscription_id, duplicate_of);

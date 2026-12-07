-- v20：删除 recommend 服务的运行 trace；推荐流程改由 Agent Skill + collect_tracks 驱动。
-- interaction_events / track_feedback 仍服务品味画像，保留。
DROP TABLE IF EXISTS recommendation_items;
DROP TABLE IF EXISTS recommendation_runs;

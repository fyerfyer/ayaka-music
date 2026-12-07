-- v22：歌词匹配版本与 AI 翻译元信息。
-- match_version 让旧匹配逻辑写入的歌词缓存能自动失效重取（例如规则 plan 错配的歌词）；
-- translation_meta 记录翻译模型/prompt 版本，便于 UI 展示与后续按版本重翻。
ALTER TABLE lyrics ADD COLUMN match_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyrics ADD COLUMN translation_meta TEXT;

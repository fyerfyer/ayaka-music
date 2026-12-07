-- v10：run trace 记录工具契约 hash，和 prompt_version 一起定位“这次到底用了哪版工具描述”。
ALTER TABLE agent_runs ADD COLUMN toolset_hash TEXT;

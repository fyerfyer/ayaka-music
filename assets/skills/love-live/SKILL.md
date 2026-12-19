---
name: love-live
description: LoveLive 企划/组合/小队/成员/曲目检索；用户提到 μ's/Aqours/虹咲/Liella!/蓮ノ空/莲之空时使用。
parent: music-domains
---

# LoveLive 检索

领域数据（组合、成员、代表曲、别名）不维护在本地 YAML 卡片；用外部元数据 + 真实搜索补全：

1. 需要企划笔记可读 taste 文件/摘要，不要凭记忆硬编成员或代表曲。
2. 实体/别名/曲目补全：`external_search({sources:['llwiki','anisongdb'], query})` 查歌曲页/主题；需要动画标题/synonyms/idMal 时加 `anilist`；不要一次查超过 2 个源。
3. 回音源验证：组合/小队/成员名 + 企划名 → `search_artists` → `get_artist_works`，或用名字构造 query 交给 `collect_tracks`；具体曲目用 `search_music`；VIP/不可播走 `find_playable_alternative`。
4. 输出按企划/小队/成员分组，写清版本与可播放性；不要用 Markdown 重复整份列表。

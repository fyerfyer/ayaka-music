---
name: love-live
description: LoveLive 企划/组合/小队/成员/曲目检索；用户提到 μ's/Aqours/虹咲/Liella!/蓮ノ空/莲之空时使用。
parent: discovery
---

# LoveLive 检索

领域数据（组合、成员、代表曲、别名）不再维护在本地 YAML 卡片；用外部元数据 + 真实搜索补全，流程如下。

1. **先看品味档案**：`profile.md` / `scenes.md` 里可能已有企划短笔记；`taste_profile` 可读全文。
2. **实体/别名/曲目补全**：
   - `external_search({sources:['llwiki','anisongdb'], query})` 查歌曲页/主题；
   - 需要动画标题/synonyms/idMal 时加 `anilist`；
   - 不要凭记忆硬编成员或代表曲。
3. **回音源验证**：
   - 组合/小队/成员名 + 企划名 → `search_artists` → `get_artist_works`，或用名字构造 query 交给 `collect_tracks`；
   - 具体曲目 → `search_music`；
   - VIP/不可播 → `find_playable_alternative`。
4. **输出**：按企划/小队/成员分组，写清版本与可播放性；不要用 Markdown 重复整份列表。

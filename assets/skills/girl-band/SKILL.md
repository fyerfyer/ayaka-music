---
name: girl-band
description: 动漫少女乐队 / 女子乐队企划的成员、作品线与歌曲检索要点。
parent: music-domains
---

# 动漫少女乐队 / 女子乐队

- 先用 `web_search` 核对企划/乐队的官方作品线、成员与名义（角色名义 vs 声优名义、乐队名义），避免把翻唱/同人错当官方曲；需要动画标题/别名时可用 `external_search`（`anilist` / `anisongdb`）。
- 音源验证：
  - 乐队/组合/歌手名义：`search_artists` → `get_artist_works`；
  - 具体曲目：`search_music`（作品名/曲名 + 乐队名）；
  - 发现型“推荐几首这个乐队/类似乐队”按 `discovery` 走 `collect_tracks`。
- 版本取舍：优先官方完整版/MV；标注翻唱、Live、TV size、伴奏/纯音乐/切片；同一首歌的翻唱与原曲不要混堆（除非用户明确要不同版本）。
- 输出按乐队/企划/作品分组，写清演唱名义与可播放性；VIP/不可播走 `find_playable_alternative`。

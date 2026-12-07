---
name: japanese-music-discovery
description: 动漫少女乐队 / 女性 VTuber / 女性唱见 / JPOP 的发现与验证流程；日系发现型查询先读它。
parent: discovery
---

# 日系音乐发现流程

适用于：动漫少女乐队、女性 VTuber/虚拟歌手、女性唱见、JPOP 等日系场景；具体种子艺人从 `taste_profile` 的 `favoriteArtists` / `artists.md` 读取，不在流程里硬编码名字。

1. **先看品味档案摘要**：system prompt 已有喜欢/熟悉艺人、排除项和近期画像；不要重复查档案，也不要把喜欢列表当白名单。
2. **首选 `collect_tracks`**：
   - 有具体名字：先 `search_music` 拿 platform/id，再用标题/艺人构造 query；
   - 只要“某类”：用 2–3 个场景/风格 query（如 `女性 歌ってみた`、`Vtuber 歌枠`、`アニソン バンド`）+ 2–3 位档案艺人；
   - 用户说“类似某某”：按 `similar-music` 的种子流程构造 query。
3. **补充扩展**：
   - 艺人/频道维度先 `search_artists`，再用 `get_artist_works` 展开；不要只靠一首歌的关键词搜索。
   - 外部实体/别名用 `external_search`（艺人优先 MusicBrainz/UtaiteDB，动画优先 AniList/AnisongDB），最多 2 个源。
4. **验证**：用 `collect_tracks` / `search_music` 回音源验证；优先官方/完整版，翻唱要注明版本，伴奏/纯音乐/Live 切片降权。
5. **相似**：按 `similar-music` 用 `analyze_track` + `listenbrainz_similar` + `collect_tracks`；需要曲风解释时再 `analyze_track`。
6. **术曲翻唱**：见 `vocaloid-covers`：只推荐人声翻唱，原曲仅作识别。
7. **VIP/不可播放**：用 `find_playable_alternative` 找播客/视频/翻唱替代。
8. **输出**：用 `present_recommendations` 按艺人/乐队/厂牌/主题分组，写清版本与可播放性。

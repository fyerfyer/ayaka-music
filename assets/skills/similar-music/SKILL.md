---
name: similar-music
description: 给一首歌/一个艺人/一种曲风找相似歌曲：种子确认、音频画像、互补 query、候选收集与理由。
---

# 相似歌曲 / 曲风发现

1. **确认种子**：用户给 `platform/id` 先用 `search_music` 确认；只给歌名/艺人先 `search_music` 找真实条目；视频源翻唱先从标题提取原曲名/演唱者再搜索验证。不要把记忆里的歌名当 seed。
2. **建画像**：对种子调 `analyze_track`（VIP/不可播也照常调用，它会找同曲可播版本并在 `audioFrom` 标注来源）。读 `profile.genres/moods/tags`、`audioProfile.styleTags/bpm`、`notes`；`audioFrom.relation=cover` 时说明画像来自翻唱，不要声称分析过原曲音频；音频依赖缺失时按 `notes` 说明，不要假装做过。风格证据不足时可调 `taste_profile({detail:'brief'})` 用 `auto.audio.likedStyles` 补，但喜欢艺人不能反客为主。
3. **扩展线索**：用 `listenbrainz_similar` 取相似艺人（人物/组合优先；要真人翻唱时跳过合成音角色），结合 `styleTags`/moods/genres 与用户原话准备 3–8 个互补 query（种子/艺人、同 Producer 最多 1 个、风格/场景、LB 邻居、新面孔）。
4. **召回**：把 query 交给 `collect_tracks`，尽量传 `seed` 与 `styleTags`，注意 `seedTitleMatch/seedArtistMatch/seedAdjacent/styleMatch` 与 `diagnostics`；不要手工 fan-out 大量 `search_music`。默认丢弃与种子完全相同的条目；明确要原曲/同曲其他翻唱时才放宽 `maxPerWork` 并说明。
5. **取舍**：同一作品默认 1 条；同一艺人默认 ≤2 条；可播优先、VIP 走 `find_playable_alternative`；丢掉听书/伴奏/纯音乐/卡拉OK/切片；`styleMatch` 低但 `seedAdjacent` 高说明是 Producer 凑数，补风格/邻居 query 或收紧配额。用户要“换一批/新面孔”时用 exclude + `maxSeedAdjacent:0.4` / `maxFamiliarShare:0.6`；明确要同 Producer/同艺人延伸时再放宽 `maxPerArtist`。
6. **输出**：`present_recommendations` 按“同曲风/同年代/同制作人/同唱见圈层”分组；每条理由写可验证证据（风格标签、BPM/音色、同 Producer + 同风格、LB 邻居）；说明音频画像来源/降级；不足时少给并说明过滤原因。

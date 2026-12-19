---
name: jpop
description: JPOP / 日系流行 / 女性唱见 / VTuber 的检索习惯、别名扩展与验证要点。
parent: music-domains
---

# JPOP / 日系流行与唱见

- 查询同时考虑日文原名、罗马音、中文译名与英文别名；不确定官方名时先用 `web_search` 核对，再回音源搜索。
- 具体艺人/唱见/VTuber：优先 `search_artists` → `get_artist_works` 展开作品线；具体曲目用 `search_music` 验证可播性。
- 发现型请求（“找一些像 XX 的 JPOP/唱见”）按 `discovery` / `similar-music` 走 `collect_tracks`；常见扩展维度包括同艺人/Producer、年代、场景词（`歌ってみた`、`歌枠`、`Vtuber`、`アニソン`）与 `listenbrainz_similar` 邻居。
- 最新/新曲/timeRange 任务：用 `web_search` 取线索（必要时 `timeRange`），再用 `search_music` 的 `sort:'latest'`/`timeRange` 验证；音乐平台缺发布日期时不要猜。
- 外部实体/别名可用 `external_search`（`utaitedb` / `musicbrainz`，最多 2 个源）；结果只是线索，必须回音源验证。
- 版本取舍：完整版优先，标注翻唱/Live/Short/AI Cover；避开伴奏、纯音乐、切片与音频搬运试听。

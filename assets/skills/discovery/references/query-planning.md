# Query 规划

目标：用少量 query 覆盖“种子、艺人、Producer、场景、曲风、相似艺人”几个互补方向。不要用同义词反复搜同一个词。

## 种子查询

| 场景 | query 示例 |
|---|---|
| 相似风格 | `《曲名》`、`《曲名》 艺人` |
| 明确要翻唱 | `《曲名》 歌ってみた`、`《曲名》 翻唱` |
| 同艺人 | `艺人`、`艺人 歌ってみた` |
| 同 Producer | `Producer 名`（术曲/ボカロ，**最多 1 个**） |
| 视频搬运 | 标题里的演唱者/`covered by` 名字 |

## 场景/曲风查询

从 `analyze_track` 的 `styleTags` / `moods`、`taste_profile.auto.audio.likedStyles`、`profile.md` / `scenes.md` 和用户原话里取词，不要凭记忆加固定映射：

- `ユーロビート 歌ってみた`
- `シンセポップ 歌ってみた`
- `高速 ボカロ 歌ってみた`
- `病み 歌ってみた`
- `女性 歌ってみた`
- `和風 ロック 歌ってみた`（种子确实有和风/复古证据时才用）

曲风词优先用音频标签和用户/档案里已有的词；没有把握时用更宽的场景词（`女性 歌ってみた`、`ボカロ 歌ってみた`），不要硬造流派。

## 外部线索

- `analyze_track` 的 `styleTags` / `moods` → 1–3 个风格 query（**翻唱/搬运种子优先用这个**）；
- `listenbrainz_similar` → 2–3 个相似艺人名字作 query（艺人级线索，不是曲目级）；
- `listenbrainz_similar` 返回的 `type=Character` 多为 Vocaloid/虚拟角色：用户要真人翻唱时跳过它，不作为主 query；
- `search_artists` / MusicBrainz 别名 → 处理日文名/罗马字不一致（ロクデナシ / Rokudenashi）；
- `web_search` → 只在需要找场景名/新面孔时用，结果仍要回音源验证。

## 预算

- 一次 `collect_tracks` 2–10 个 query；超过 10 个先合并同义项。
- 相似发现优先放：1–2 个种子标题/艺人、2–3 个风格词、2–3 个 LB 邻居、1 个新面孔。
- **同 Producer query 默认最多 1 个**；用户明确要“这个 Producer/歌手的其他曲”时可放宽到 2–3 个；不要用无关的喜欢 Producer/常听艺人填充。
- 发现型优先放：2–3 位喜欢艺人、2–3 个场景/风格、1–2 个 LB 扩展。
- 不要同时发 `latest` 和 `relevance` 两套相同 query；用户没明确要最新就用 relevance。
- 候选不足再加 query，不要一开始就把 10 个名额塞满同义改写。

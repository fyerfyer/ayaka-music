# 时效检索

当前日期由 system prompt 提供。用户说“最新/最近/今年/这个月/新曲/新歌/热门”时：

1. `web_search` 必须传 `timeRange`（week/month/year）或让 query 明确包含年份；返回的 `publishedAt` 只作线索日期。
2. `search_music` 传 `sort:'latest'`，必要时传 `timeRange`；结果里的 `publishedAt` 是核对依据。
3. 视频源插件会把 `order=pubdate` + `pubtime_begin_s/end_s` 传给上游；音乐平台曲库搜索通常没有发布日期，不能假装有。
4. “最新”推荐里不要把 2021–2023 的经典曲目当新歌；如果确实要补经典，单独标注“经典/参照”，不要混进“最新”组。
5. 如果最新结果太少，先降低时间窗（year → all）或换关键词，不要用记忆硬凑。
6. 结果按发布时间从新到旧呈现；写清“2026-11 投稿/2026 年新曲”这类可核对信息。

## 常见查询模板

- 最新术曲翻唱：`web_search({query:'<当前年份> ボカロ 歌ってみた 人気', timeRange:'year'})` → 提取曲名/唱见 → `search_music({query:'<曲名> 歌ってみた', sort:'latest', timeRange:'year'})`
- 某唱见最新投稿：`search_artists({query:'<唱见名>'})` → `get_artist_works`（视频源按 pubdate）→ 过滤 `publishedAt`
- 最近一季动画 OP/ED：走 `anime-season`，不要用本文件的通用检索。

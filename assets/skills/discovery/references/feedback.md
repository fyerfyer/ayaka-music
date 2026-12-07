# 反馈与“换一批”

## 可用信号

- `taste_profile.auto.recentTracks`：最近播放的聚合摘要；
- `library({action:'recent'})`：按时间倒序的原始播放记录（需要具体时间/连续收听时用）；
- `taste_profile.auto.liked` / `disliked`：显式点赞/踩；
- `taste_profile.auto.topArtists`：时间衰减后的近期 Top；
- system prompt 的「近期 Top / 最近点赞 / 负反馈」摘要。

## 规则

1. 用户说“换一批/不要这些/再来点新的”：
   - 把上一批条目的 `platform:id` 放进 `collect_tracks.exclude.ids`；
   - 或提高新艺人比例（多放没出现过的艺人 query）。
2. 用户明确不喜欢某艺人/某首歌：
   - 放进 `exclude.artists` / `exclude.ids`；
   - 不要只把标题换个写法继续推。
3. 用户说“再推一遍上次那些”：
   - 可以复用上一批，但仍要检查可播放性；
   - 不要假装系统记住了跨会话的推荐历史（当前没有曝光表）。
4. 最近播放过的不等于不喜欢；可以保留，但同艺人/同作品不要占满。
5. 点赞/踩是艺人亲和度信号，不是白名单/黑名单：同艺人其他作品仍可推荐，但优先级降低。

## 不要做

- 不要凭记忆编造“用户上次喜欢过 X”；
- 不要把 `dislike` 当成永久封禁；
- 不要为了避开负反馈而把结果换成完全无关的热门。

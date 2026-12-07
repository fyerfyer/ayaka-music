---
name: playlist-builder
description: 把一组推荐整理成可播放歌单/队列/下载，并走审批确认；用户说“整理成歌单/排队/下载/下一首播放”时使用。
---

# 歌单 / 队列构建

1. 确认目标：新歌单 / 加到已有歌单 / 只入队 / 插到下一首 / 立即播放 / 下载。
2. 已有歌单先用 `library({action:'playlist'})` 查目标 id 与名称，避免建重复歌单；要看歌单内容用 `library({action:'playlist', playlistId})`。同名/模糊匹配多个时让用户选，不要猜。
3. 条目必须来自之前 `search_music` / `collect_tracks` / `search_artists` + `get_artist_works` / `import_url` / `library` 的结果；不要凭空生成 `platform/id`，也不要用图片/品味档案里的标题当条目。用户要“把最近听的/本地有的/已下载的整理成歌单”时，先走 `library` 的 recent/search。
4. 写工具调用前用一句话说明将做什么（歌单名、条目数、目标歌单），审批卡会展示影响条目。
5. 用户拒绝后不要重试同一调用；询问要改歌单名、减少条目还是换一批。
6. 最终用 `present_recommendations` 展示推荐分组，让用户直接在卡片上播放/加歌单/下载。
7. 批量操作上限 30 条；超过时先分批或询问。

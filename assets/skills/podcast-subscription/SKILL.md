---
name: podcast-subscription
description: 播客频道/唱见/VTuber/UP 主订阅发现与更新流流程；用户说“想订阅/想持续跟进/推荐一些播客”时先读。
parent: discovery
---

# 播客 / 创作者订阅流程

`search_artists` / `search_music` 返回的频道卡可以直接点开预览抽屉并订阅；最终 `present_subscription_candidates` 不是唯一入口，原始搜索结果质量好时也可以让用户直接订阅。

## 0. 先走原始搜索，再做深度发现

- **找频道 / 合集**：先 `search_artists({ query })`，拿 platform/id/name/worksCount/fans/最近更新；找单集用 `search_music({ type: 'podcast', query })`。返回的是平台原始结果（只过滤听书/有声书），自己挑，不要先跑 LLM 规划。
- 合集频道经常不在裸查询的索引里（例如搜「唱见」不返回「唱见合集」）：补一次字面搜索 `search_artists({ query: '唱见合集' })`，或让用户自己指定合集词；不要把分类关键词硬塞进所有查询。
- **具体人名 / 别名确认 / 需要最新内容证据** 时，才用 `discover_subscriptions` 的 Plan + 预览 + LLM 排序；类别浏览不需要它。
- 已知外部名字时，可以先用 `listenbrainz_similar` / `taste_profile` / `web_search` 拿名字种子，再逐个 `search_artists`；只有需要语义确认时才合并给 `discover_subscriptions`。

1. 先判断用户要的是“一个具体的人/频道”还是“一类人”（日本女唱见、VTuber、术曲唱见）。类别查询优先用原始搜索，不要直接当频道名硬搜一个名字：
   - 类别直接搜：`search_artists({query:'唱见'})`、`search_artists({query:'Vtuber'})`、`search_music({type:'podcast', query:'唱见'})`；
   - 合集补搜：`search_artists({query:'唱见合集'})`、`search_artists({query:'Vtuber 合集'})`；
   - 名字种子：`web_search`、品味档案/`taste_profile`；有种子艺人时用 `listenbrainz_similar` 扩展同场景名字。
2. 对每个具体名字调 `discover_subscriptions`（一次可传 1–8 个 queries（受 discovery 预算限制）、limit 最多 24；用户明确要女声时传 `vocal:'female'`）。**把外部搜索/品味档案返回的名字尽量合并成一次调用**；超过 8 个再分批。工具会真实拉最新节目，并让 LLM 做 query 变体 + listwise 语义排序（名字/单集证据/近期更新/内容是否音乐）；已知男声只做软降权，unknown 保留。小频道/低活跃账号会留在 `fuzzy` 并标“需确认”，不要直接丢掉。
   - 工具会自动用平台别名、MusicBrainz/UtaiteDB 别名补搜（示例艺人→サンプルアーティスト、SampleArtist→サンプル歌手、SampleGroup→示例组合）；用户只给中文名/罗马字时也可以直接搜，不必先让用户补日文名。
   - 结果分 `candidates`（本人/官方，或名字精确匹配的音乐合集）、`rejected`（LLM 判定听书/纯杂谈/不相关）、`fuzzy`（名字相近/需确认）、`episodeChannels`（剩余收录了该名字节目但不是目标的频道）、`keywordChannels`（频道关键词发现）和 `explorations`（类别标签的平台关键词兜底）。`role=collection` 的合集可以是主候选；不要把它当成“假账号”。
   - 官方歌手账号（歌手账号）与官方 视频创作者 都可以订阅；`role=creator` 是本人/官方，`role=collection` 是歌单/自用/搬运合集。用户想收某人的全部翻唱/歌枠时，合集是合法目标；展示上传者，不要只说“不是本人”就排除。
   - `ambiguous:true` 表示同名/别名账号较多（如「向日葵」）；先问用户日文名、平台或代表曲，不要替用户认定。`episodeChannels` 可以给冷门唱见兜底，但必须明确“该频道收录了她的节目，不是她本人”。
   - `keywordChannels` 里优先选名字/简介明确是歌枠、翻唱、歌い手、音乐型 VTuber 的频道；`Vtuber中转站`、`Vtuber【虚拟主播】`、快报/资讯/合集这类聚合号不要当成人来推荐。
   - keywords 用原子词（`歌ってみた`、`歌枠`、`Vtuber`、`歌い手`），不要把“女性/日本”拼进关键词（`歌枠 女性` 会命中女性成长播客）；性别/地区用 `vocal:'female'` 和名字种子表达。工具会用 LLM 对 top 候选做 listwise 语义排序；LLM 失败/超时回退名字+单集证据+最近更新。
   - 外部名字只在当前音源有对应频道时才有用；很多日本唱见/VTuber 只在 YouTube 活动。找不到时直接说“当前已接入音源没有可验证频道”，不要编造。
   - 同一人物可能有日文名/英文名/中文搬运名（如 サンプルアーティスト / Houshou Marine / 示例艺人Marine）。把外部搜索返回的多个写法和品味档案里的别名都传给 `queries`，不要只搜一个写法。
   - 拼写错误会被保守纠正并在 `correctedQueries` 里说明；向用户提一句“已按纠正后的名字搜索”。
   - 上游预览 412 时候选会带 `latestError`；不要因此断言频道没有音乐，标注“最新内容未验证”。
3. 质量判断优先看：
   - 近期是否更新（30/90 天）；
   - 最新几条是否音乐/翻唱/歌回，而不是杂谈/有声书；
   - 节目数/粉丝量只是辅助，不要推 1 条节目的空频道；
   - 名称/简介是否命中歌い手、VTuber、歌ってみた、ボカロ。
4. 同一个人的音乐平台播客 + 视频创作者 同时出现时，建议绑定成一个人物组；但必须让用户确认，不要自动静默合并。
5. 用 `present_subscription_candidates` 尽可能展示所有相关候选（最多 24 个，卡片可展开）；如果 `candidates` 里没有原始搜索里明显更相关的频道，把 `explorations`/`keywordChannels` 里最相关的 1–2 个也放进去（它们同样可直接订阅）。用户点订阅，或明确说“订阅前三个”后调 `manage_subscription(action:'subscribe', targets:[...], groupName?)`（审批开启时等确认）。
6. 首次订阅会把最新历史内容标为已读，只对之后的新内容提醒；向用户说明这一点，避免以为“没拉到内容”。
7. 用户问“最近有什么更新/帮我看看订阅”时用 `subscriptions(action:'updates')`；要列订阅/找目标来源用 `action:'list'`，返回的 `subscriptionId/platform/targetId` 是真实值，取消订阅或继续操作时原样使用，不要按名字猜。需要立刻刷新才用 `action:'check'`，不要频繁调用（各音源有风控）。
8. 订阅发现只返回真实频道/UP id；不要把名字或网页里的链接编造成 targetId。跨源去重是标题+时长+时间窗的最佳努力，不能保证 100% 准确。
9. 平台私密/自用频道不在公开频道搜索索引里：如果用户说“我手机上订阅了但搜不到”，优先让用户粘贴 频道分享链接/ID，或使用「从账号订阅导入」；不要把“搜不到”当成频道不存在。

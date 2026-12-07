/**
 * 播客单集排序的音乐意图加减分（纯函数）。
 *
 * /search?type=2000 对常见词（向日葵）会返回大量儿童故事/睡前电台；播客页的目标是
 * “音乐/翻唱节目”，因此儿童/有声书/助眠内容降权，歌ってみた/cover/歌枠/歌曲合集加分。
 * 只用于 type=podcast 的排名，不改变普通单曲搜索。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

const KIDS_RE =
  /儿童|兒童|儿歌|兒歌|幼儿|幼兒|宝宝|寶寶|亲子|親子|睡前|故事|童话|童話|早教|绘本|繪本|动画片|動畫片/i;
const TALK_RE =
  /有声书|有聲書|广播剧|廣播劇|助眠|睡眠|白噪音|asmr|新闻|新聞|评书|評書|相声|相聲|杂谈|雜談|访谈|訪談|闲聊|閒聊|脱口秀|脫口秀|talk\s*show|ラジオ|おしゃべり/i;
const MUSIC_RE =
  /歌ってみた|歌枠|歌回|翻唱|翻自|cover|covered\s+by|歌い手|唱见|唱見|ボカロ|vocaloid|vtuber|バーチャル|オリジナル|原创曲|原創曲|music\s*video|\bmv\b|歌曲|音乐|音樂|live|ライブ|弾き語り|弹唱|卡拉ok|カラオケ/i;

export function podcastIntentScore(item: MusicItem): number {
  const text = `${item.title} ${item.album ?? ''} ${item.artist ?? ''}`;
  if (KIDS_RE.test(text)) return -45;
  if (MUSIC_RE.test(text)) return 28;
  if (TALK_RE.test(text)) return -45;
  return 0;
}

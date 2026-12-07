import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed } from './feed.js';

test('parseFeed：RSS 2.0 音频 enclosure、发布时间与 itunes 字段', () => {
  const xml = `<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>测试播客</title>
    <description>频道说明</description>
    <link>https://example.com</link>
    <itunes:image href="https://example.com/cover.jpg" />
    <item>
      <title>第一集</title>
      <guid>ep-1</guid>
      <link>https://example.com/1</link>
      <pubDate>Tue, 25 Nov 2026 10:00:00 GMT</pubDate>
      <itunes:duration>12:34</itunes:duration>
      <enclosure url="https://example.com/1.mp3" type="audio/mpeg" length="1" />
      <itunes:author>主播 A</itunes:author>
    </item>
    <item>
      <title>无音频条目</title>
      <guid>ep-2</guid>
      <pubDate>Mon, 24 Nov 2026 10:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;
  const feed = parseFeed(xml, 'https://example.com/feed.xml');
  assert.equal(feed.title, '测试播客');
  assert.equal(feed.cover, 'https://example.com/cover.jpg');
  assert.equal(feed.items.length, 2);
  assert.equal(feed.items[0]!.title, '第一集');
  assert.equal(feed.items[0]!.playable, true);
  assert.equal(feed.items[0]!.duration, 754);
  assert.equal(feed.items[0]!.publishedAt, Math.floor(Date.parse('2026-11-25T10:00:00Z') / 1000));
  assert.equal(feed.items[0]!.extra?.audioUrl, 'https://example.com/1.mp3');
  assert.equal(feed.items[1]!.playable, false);
});

test('parseFeed：Atom entry 与 link rel=enclosure', () => {
  const xml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom 播客</title>
  <subtitle>说明</subtitle>
  <entry>
    <title>Atom 第一集</title>
    <id>tag:example.com,2026:1</id>
    <published>2026-11-20T00:00:00Z</published>
    <author><name>主播 B</name></author>
    <link rel="alternate" href="https://example.com/atom/1" />
    <link rel="enclosure" type="audio/mpeg" href="https://example.com/atom/1.mp3" />
  </entry>
</feed>`;
  const feed = parseFeed(xml, 'https://example.com/atom.xml');
  assert.equal(feed.title, 'Atom 播客');
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0]!.artist, '主播 B');
  assert.equal(feed.items[0]!.playable, true);
  assert.equal(feed.items[0]!.extra?.audioUrl, 'https://example.com/atom/1.mp3');
});

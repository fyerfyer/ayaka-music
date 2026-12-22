import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWebFetchTool } from './web-fetch.js';
import { toolModelOutput, type ToolSpec } from './spec.js';
import { ToolExecutor } from './executor.js';
import type { WebPageContent, WebPageFetcherOptions } from '../web-fetch/fetch.js';

function asTool(tool: unknown): ToolSpec {
  return tool as unknown as ToolSpec;
}

async function run(tool: ToolSpec, input: unknown, options: { toolCallId: string } = { toolCallId: 't' }) {
  return (await tool.execute(input, options)) as {
    url: string;
    finalUrl?: string;
    status?: number;
    title?: string;
    content: string;
    totalChars: number;
    truncated: boolean;
    focused?: boolean;
    error?: string;
  };
}

const okPage: WebPageContent = {
  url: 'https://zh.moegirl.org.cn/HULOTTE',
  finalUrl: 'https://zh.moegirl.org.cn/HULOTTE',
  status: 200,
  contentType: 'text/html; charset=utf-8',
  title: 'HULOTTE - 萌娘百科',
  content: '作品列表\nWith Ribbon | 2011\n俺の恋天使 | 2021\n俺の瞳で丸裸 | 2023',
  totalChars: 60,
  truncated: false,
};

test('web_fetch：校验 URL/maxChars；成功输出含标题/URL/正文与截断提示', async () => {
  const seen: Array<{ url: string; options?: WebPageFetcherOptions }> = [];
  const tool = asTool(
    createWebFetchTool({
      fetchPage: async (url, options) => {
        seen.push({ url, ...(options ? { options } : {}) });
        return { ...okPage, url };
      },
    }),
  );
  assert.equal(tool.inputSchema.safeParse({ url: '' }).success, false);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x', maxChars: 499 }).success, false);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x', maxChars: 6001 }).success, false);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x', maxChars: 6000 }).success, true);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x', focus: '' }).success, false);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x', focus: '   ' }).success, false);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x', focus: 'x'.repeat(201) }).success, false);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x', focus: '主题歌' }).success, true);
  assert.equal(tool.inputSchema.safeParse({ url: 'https://x' }).success, true);

  const out = await run(tool, { url: 'https://zh.moegirl.org.cn/HULOTTE' });
  assert.equal(out.error, undefined);
  assert.equal(out.title, okPage.title);
  assert.equal(out.content, okPage.content);
  assert.equal(out.truncated, false);
  assert.equal(seen[0]?.options?.maxChars, 4000);
  const text = (tool.toModelOutput?.({ input: { url: okPage.url }, output: out }) as { value: string }).value;
  assert.match(text, /^网页正文：HULOTTE - 萌娘百科（https:\/\/zh\.moegirl\.org\.cn\/HULOTTE，共 60 字符）：/);
  assert.match(text, /With Ribbon \| 2011/);
  assert.ok(!text.includes('{"'));
  assert.ok(!text.includes('内容已截断'));
  assert.match(tool.summarize?.(out) ?? '', /网页读取：HULOTTE - 萌娘百科/);

  const truncated = await run(tool, {
    url: 'https://zh.moegirl.org.cn/HULOTTE',
    maxChars: 1000,
  });
  assert.equal(seen[1]?.options?.maxChars, 1000);
  const truncOut = { ...truncated, content: '截断正文', totalChars: 1000, truncated: true };
  const truncText = (tool.toModelOutput?.({ input: { url: okPage.url }, output: truncOut }) as { value: string }).value;
  assert.match(truncText, /已显示前 4 字符/);
  assert.match(truncText, /内容已截断/);
  assert.match(truncText, /focus/);
  assert.match(truncText, /6000/);
  assert.match(tool.summarize?.(truncOut) ?? '', /已截断/);
  assert.equal(tool.maxOutputBytes, 48 * 1024);
  assert.equal(tool.cacheTtlMs, 10 * 60_000);
  assert.equal(tool.mutates, false);
  assert.match(String(tool.description), /focus/);
  assert.match(String(tool.description), /4000/);
  assert.match(String(tool.description), /6000/);
});

test('web_fetch：抓取失败归一为 error；成功缓存、失败可重试（ToolExecutor）', async () => {
  let calls = 0;
  let fail = true;
  const tool = asTool(
    createWebFetchTool({
      fetchPage: async (url) => {
        calls += 1;
        if (fail) throw new Error('HTTP 403 Cloudflare');
        return { ...okPage, url };
      },
    }),
  );
  const executor = new ToolExecutor();
  const built = executor.build(tool) as unknown as {
    execute: (input: unknown, options: { toolCallId: string }) => Promise<{ error?: string; content: string }>;
  };
  const input = { url: 'https://zh.moegirl.org.cn/HULOTTE' };
  const bad = await built.execute(input, { toolCallId: 'w1' });
  assert.match(bad.error ?? '', /HTTP 403 Cloudflare/);
  const badText = (
    tool.toModelOutput?.({ input, output: bad }) as { value: string }
  ).value;
  assert.match(badText, /网页读取失败：HTTP 403 Cloudflare/);
  fail = false;
  const good = await built.execute(input, { toolCallId: 'w2' });
  assert.equal(good.error, undefined);
  assert.match(good.content, /With Ribbon/);
  assert.equal(calls, 2, '失败不缓存，重试重新执行');
  const cached = await built.execute(input, { toolCallId: 'w3' });
  assert.deepEqual(cached, good);
  assert.equal(calls, 2, '成功命中 ToolResultCache');
});

test('web_fetch：不同 maxChars 使用不同缓存 key；超大正文模型输出按 48KB 截断', async () => {
  let calls = 0;
  const tool = asTool(
    createWebFetchTool({
      fetchPage: async (url) => {
        calls += 1;
        return { ...okPage, url, content: 'x'.repeat(100), totalChars: 100 };
      },
    }),
  );
  const executor = new ToolExecutor();
  const built = executor.build(tool) as unknown as {
    execute: (input: unknown, options: { toolCallId: string }) => Promise<{ content: string }>;
  };
  const input = { url: 'https://zh.moegirl.org.cn/HULOTTE' };
  await built.execute(input, { toolCallId: 'c1' });
  await built.execute(input, { toolCallId: 'c2' });
  assert.equal(calls, 1, '同 URL 同 maxChars 缺省命中缓存');
  await built.execute({ ...input, maxChars: 1000 }, { toolCallId: 'c3' });
  await built.execute({ ...input, maxChars: 1000 }, { toolCallId: 'c4' });
  assert.equal(calls, 2, 'maxChars 不同是不同缓存 key');
  await built.execute({ ...input, maxChars: 4000 }, { toolCallId: 'c5' });
  assert.equal(calls, 3, '显式 4000 与缺省是不同 canonical input key');

  const hugeContent = '字'.repeat(20_000);
  const hugeOut = {
    url: input.url,
    finalUrl: input.url,
    status: 200,
    title: '长页面',
    content: hugeContent,
    totalChars: hugeContent.length,
    truncated: false,
  };
  const model = toolModelOutput(tool, input, hugeOut);
  assert.match(model.value, /输出已截断/);
  assert.ok(Buffer.byteLength(model.value, 'utf8') <= 48 * 1024);
});

test('web_fetch：provider 注入、focus 时源 maxChars=12000、聚焦/无匹配回退与默认 4000', async () => {
  const markdown = [
    '# 作品表',
    '',
    '| 发售日 | 作品名 | 说明 |',
    '| --- | --- | --- |',
    '| 2010-11-26 | With Ribbon | 出道作 |',
    '| 2021-05-28 | 俺の恋天使、はじめました。 | 恋天使 |',
    '',
    `无关内容 ${'很长'.repeat(400)}`,
  ].join('\n');
  const calls: Array<{ url: string; options?: WebPageFetcherOptions }> = [];
  const provider = {
    id: 'tinyfish',
    fetch: async (url: string, options?: WebPageFetcherOptions): Promise<WebPageContent> => {
      calls.push({ url, ...(options ? { options } : {}) });
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'text/markdown',
        title: '作品表',
        content: markdown,
        totalChars: markdown.length,
        truncated: false,
      };
    },
  };
  const tool = asTool(createWebFetchTool({ provider }));

  const focused = await run(tool, {
    url: 'https://example.com/works',
    focus: 'With Ribbon',
    maxChars: 500,
  });
  assert.equal(calls[0]?.options?.maxChars, 12000);
  assert.equal(focused.focused, true);
  assert.match(focused.content, /With Ribbon/);
  assert.match(focused.content, /发售日/);
  assert.ok(!focused.content.includes('恋天使'));
  assert.ok(!focused.content.includes('无关内容'));
  assert.equal(focused.totalChars, focused.content.length);
  assert.equal(focused.truncated, false);

  const miss = await run(tool, {
    url: 'https://example.com/works',
    focus: '完全不存在的词',
    maxChars: 500,
  });
  assert.equal(calls[1]?.options?.maxChars, 12000);
  assert.equal(miss.focused, false);
  assert.equal(miss.content.length, 500);
  assert.equal(miss.truncated, true);
  assert.ok(miss.totalChars > 500);

  const explicit = await run(tool, { url: 'https://example.com/works', maxChars: 1200 });
  assert.equal(calls[2]?.options?.maxChars, 1200);
  assert.equal(explicit.focused, undefined);
  assert.equal(explicit.content, markdown);

  await run(tool, { url: 'https://example.com/works' });
  assert.equal(calls[3]?.options?.maxChars, 4000);
});

test('web_fetch：provider=null 返回缺 key 错误且不抓取；不同 focus 是不同缓存 key', async () => {
  let fetchCalls = 0;
  const nullTool = asTool(
    createWebFetchTool({
      provider: null,
      fetchPage: async () => {
        fetchCalls += 1;
        return okPage;
      },
    }),
  );
  const missing = await run(nullTool, { url: 'https://example.com/page' });
  assert.match(missing.error ?? '', /未配置 TinyFish API Key/);
  assert.equal(missing.content, '');
  assert.equal(fetchCalls, 0);
  const missingText = (
    nullTool.toModelOutput?.({ input: { url: 'https://example.com/page' }, output: missing }) as {
      value: string;
    }
  ).value;
  assert.match(missingText, /网页读取失败：未配置 TinyFish API Key/);

  let providerCalls = 0;
  const content = '标题\n\nWith Ribbon\n\nOther';
  const tool = asTool(
    createWebFetchTool({
      provider: {
        id: 'fake',
        fetch: async (url) => {
          providerCalls += 1;
          return {
            url,
            finalUrl: url,
            status: 200,
            contentType: 'text/plain',
            title: '页面',
            content,
            totalChars: content.length,
            truncated: false,
          };
        },
      },
    }),
  );
  const executor = new ToolExecutor();
  const built = executor.build(tool) as unknown as {
    execute: (input: unknown, options: { toolCallId: string }) => Promise<{ content: string; focused?: boolean }>;
  };
  const base = { url: 'https://example.com/cache' };
  const a1 = await built.execute({ ...base, focus: 'With Ribbon' }, { toolCallId: 'f1' });
  const a2 = await built.execute({ ...base, focus: 'With Ribbon' }, { toolCallId: 'f2' });
  assert.equal(providerCalls, 1, '相同 focus 命中缓存');
  assert.equal(a1.focused, true);
  assert.deepEqual(a2, a1);
  await built.execute({ ...base, focus: 'Other' }, { toolCallId: 'f3' });
  assert.equal(providerCalls, 2, '不同 focus 是不同缓存 key');
  await built.execute(base, { toolCallId: 'f4' });
  assert.equal(providerCalls, 3, '有无 focus 是不同缓存 key');
});

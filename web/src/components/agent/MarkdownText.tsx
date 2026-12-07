import { memo, useDeferredValue, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * 清洗模型输出的伪 XML 包裹标签（deepseek 偶发把总结包进 <memory>/<tool_calls>/<call> 等），
 * 成对标签连同内容一起丢弃，残留单标签剥掉。保守名单，避免误伤正文里的合法尖括号内容。
 */
const JUNK_TAGS = [
  'memory',
  'tool_calls',
  'tool_call',
  'tool_use',
  'result',
  'call',
  'thinking',
  'analysis',
  'reflection',
];

function sanitize(text: string): string {
  const paired = new RegExp(`<(${JUNK_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`, 'g');
  const stray = new RegExp(`<\\/?(${JUNK_TAGS.join('|')})(?:\\s[^>]*)?>`, 'g');
  return text.replace(paired, '').replace(stray, '');
}

/** assistant 文本部件的 Markdown 渲染（GFM 表格/列表/加粗；代码块不走高亮，私用场景足够）。
 *  流式进行中（status=running）在末尾渲染闪烁光标，表明仍在输出。 */
export const MarkdownText = memo(function MarkdownText({
  text,
  status,
}: {
  text: string;
  status?: { type: string };
}) {
  // 流式文本每个 token 都会变化：低优先级渲染 + 清洗结果缓存，避免长回答把主线程占满。
  const deferredText = useDeferredValue(text);
  const cleaned = useMemo(() => sanitize(deferredText), [deferredText]);
  const streaming = status?.type === 'running';
  return (
    <div className="agent-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{cleaned}</ReactMarkdown>
      {streaming && <span className="agent-md-cursor" aria-hidden />}
    </div>
  );
});

/**
 * request_clarification：结构化澄清问题。
 * UI 渲染按钮式回答（点击后作为用户消息发回），模型只收到 ack。
 */
import { z } from 'zod';
import { createTool } from './spec.js';

const optionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
});

export const clarificationSchema = z.object({
  question: z.string().min(1),
  options: z.array(optionSchema).min(2).max(6),
});

export type Clarification = z.infer<typeof clarificationSchema>;

export function createRequestClarificationTool() {
  return createTool({
    id: 'request_clarification',
    description:
      '当用户意图不明确或存在多个方向、需要用户选择时，用结构化问题澄清（2-6 个选项）。' +
      '返回 question/options，UI 会渲染成按钮；调用后等待用户回答，不要继续猜测或自行选一个。',
    inputSchema: clarificationSchema,
    execute: async (input) => input,
    toModelOutput: ({ output }) => ({
      type: 'text',
      value: `已向用户提问：「${output.question}」，选项：${output.options
        .map((option) => option.label)
        .join(' / ')}。等待用户回答。`,
    }),
    summarize: (output) => `澄清问题：${output.question}`,
  });
}

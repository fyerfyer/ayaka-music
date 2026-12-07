import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LLM_PROVIDER_NAME,
  LlmGateway,
  isThinkingToolChoiceError,
  isUnsupportedThinkingOptionError,
  thinkingProviderOptions,
} from './gateway.js';

test('config：从注入的 settings getter 读取 ai.*', () => {
  const store = new Map<string, string>([
    ['ai.base_url', 'http://settings/v1'],
    ['ai.api_key', 'settings-key'],
    ['ai.model', 'settings-model'],
  ]);
  const gw = new LlmGateway((k) => store.get(k) ?? null);
  assert.deepEqual(gw.config(), {
    baseUrl: 'http://settings/v1',
    apiKey: 'settings-key',
    model: 'settings-model',
  });
});

test('config：缺 key 返回 null；空串 key 等同未配置', () => {
  assert.equal(new LlmGateway(() => null).config(), null);
  const empty = new Map<string, string>([['ai.api_key', '']]);
  assert.equal(new LlmGateway((k) => empty.get(k) ?? null).config(), null);
});

test('thinkingProviderOptions：key 必须是实际 provider 名称', () => {
  assert.equal(LLM_PROVIDER_NAME, 'llm');
  assert.deepEqual(thinkingProviderOptions('disabled'), {
    llm: { thinking: { type: 'disabled' } },
  });
  assert.equal(thinkingProviderOptions('enabled'), undefined);
});

test('错误归类：识别 DeepSeek thinking 与 tool_choice 冲突', () => {
  const error = new Error(
    'Thinking mode does not support this tool_choice (request_id: 723d20d5-2875-49a4-af94-906ba8f65529)',
  );
  assert.equal(isThinkingToolChoiceError(error), true);
  assert.equal(isUnsupportedThinkingOptionError(error), false);
});

test('错误归类：识别端点不支持 thinking 字段', () => {
  assert.equal(
    isUnsupportedThinkingOptionError(
      new Error('400 Unsupported parameter: thinking is not supported by this provider'),
    ),
    true,
  );
  assert.equal(isThinkingToolChoiceError(new Error('network timeout')), false);
});

test('错误归类：从嵌套 cause/responseBody 中提取信息', () => {
  const cause = new Error('{"error":{"message":"Thinking mode does not support this tool_choice"}}');
  const error = new Error('AI request failed', { cause });
  assert.equal(isThinkingToolChoiceError(error), true);
});

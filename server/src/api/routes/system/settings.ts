import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ConfigFileError,
  ConfigValidationError,
  SETTING_DEFS,
  SETTING_GROUPS,
  SETTING_TEST_SERVICES,
  getConfig,
  getSettingDef,
  type ConfigStore,
  type SecretMeta,
  type SettingControl,
  type SettingGroupInfo,
  type SettingKind,
  type SettingOption,
  type SettingPreset,
  type SettingSectionInfo,
  type SettingTestService,
} from '../../../config/index.js';
import { errMessage, statusError } from '../../../core/errors.js';
import type { DesktopLyricsBridge } from '../../../core/desktop-lyrics/index.js';
import type { LlmChat } from '../../../core/llm/gateway.js';
import { createJevClient } from '../../../core/llm/jev.js';
import { resolveWebSearchProvider } from '../../../core/agent/web-search/provider.js';
import { resolveWebFetchProvider } from '../../../core/agent/web-fetch/provider.js';
import { LrcApiSource } from '../../../core/lyrics/providers/lrcapi.js';
import { LrclibSource } from '../../../core/lyrics/providers/lrclib.js';

const putBodySchema = z.object({
  settings: z.record(z.string(), z.string()),
});

const testBodySchema = z.object({
  service: z.enum(SETTING_TEST_SERVICES),
});

interface SettingsFieldView {
  key: string;
  kind: SettingKind;
  label: string;
  description?: string;
  control?: SettingControl;
  options?: readonly SettingOption[];
  placeholder?: string;
  unit?: string;
  min?: number;
  max?: number;
  zeroOrRange?: { min: number; max: number };
  enums?: readonly string[];
  secret: boolean;
  defaultValue: string;
  test?: SettingTestService;
  presets?: readonly SettingPreset[];
}

interface SettingsSectionView extends Omit<SettingSectionInfo, 'fields'> {
  fields: SettingsFieldView[];
}

interface SettingsGroupView extends Omit<SettingGroupInfo, 'sections'> {
  sections: SettingsSectionView[];
}

function fieldView(store: ConfigStore, key: string): SettingsFieldView {
  const def = getSettingDef(key);
  if (!def) throw new Error(`设置目录引用了不存在的字段: ${key}`);
  return {
    key,
    kind: def.kind,
    label: def.label,
    ...(def.description ? { description: def.description } : {}),
    ...(def.control ? { control: def.control } : {}),
    ...(def.options ? { options: def.options } : {}),
    ...(def.placeholder !== undefined ? { placeholder: def.placeholder } : {}),
    ...(def.unit ? { unit: def.unit } : {}),
    ...(def.min !== undefined ? { min: def.min } : {}),
    ...(def.max !== undefined ? { max: def.max } : {}),
    ...(def.zeroOrRange ? { zeroOrRange: def.zeroOrRange } : {}),
    ...(def.enums ? { enums: def.enums } : {}),
    secret: def.secret,
    defaultValue: store.getDefaultFlat(key),
    ...(def.test ? { test: def.test } : {}),
    ...(def.presets ? { presets: def.presets } : {}),
  };
}

function groupsView(store: ConfigStore): SettingsGroupView[] {
  return SETTING_GROUPS.map((group) => ({
    ...group,
    sections: group.sections.map((section) => ({
      ...section,
      fields: section.fields.map((key) => fieldView(store, key)),
    })),
  }));
}

async function testService(
  service: SettingTestService,
  store: ConfigStore,
  llm: LlmChat,
): Promise<{ message: string; detail?: string }> {
  switch (service) {
    case 'ai': {
      const config = llm.config();
      if (!config) throw statusError(400, '未配置 AI：请填写 ai.base_url / ai.api_key / ai.model');
      const reply = await llm.chat([{ role: 'user', content: '只回复 ok 两个字母' }], { temperature: 0 });
      return { message: `连接成功（${config.model}）`, detail: reply.slice(0, 80) };
    }
    case 'websearch': {
      const provider = resolveWebSearchProvider((key) => store.getFlat(key));
      if (!provider) throw statusError(400, '未配置 Web 搜索 API Key');
      const results = await provider.search('ayaka music pipe', 3);
      return {
        message: `连接成功（${provider.id}）`,
        detail: results[0] ? `${results[0].title} · ${results[0].url}` : '请求成功但没有结果',
      };
    }
    case 'webfetch': {
      const provider = resolveWebFetchProvider((key) => store.getFlat(key));
      if (!provider) {
        throw statusError(
          400,
          '未配置 TinyFish API Key（config/ayaka.yaml 的 agent.webfetch.api_key）',
        );
      }
      const page = await provider.fetch('https://example.com', {
        maxChars: 500,
        timeoutMs: 10_000,
      });
      const snippet = page.content.replace(/\s+/g, ' ').trim().slice(0, 120);
      const detail = `${page.title?.trim() || page.finalUrl}${snippet ? ` · ${snippet}` : ''}`;
      return {
        message: `读取成功（${provider.id}）`,
        detail: detail.slice(0, 200),
      };
    }
    case 'jev': {
      const client = createJevClient(getConfig().search.judge);
      if (!client) throw statusError(400, '未配置 Jev 端点或 API Key');
      const result = await client.evaluate('这是一条连接测试。', {
        ok: { type: 'boolean', instructions: '这是否是一条连接测试？' },
      });
      return { message: '连接成功', detail: JSON.stringify(result.answers).slice(0, 200) };
    }
    case 'lrcapi': {
      const source = new LrcApiSource(() => getConfig().lyrics.lrcapi);
      const probe = await source.probe();
      if (!probe.available) throw statusError(502, probe.note ?? 'LrcApi 不可达');
      return { message: 'LrcApi 可达', ...(probe.note ? { detail: probe.note } : {}) };
    }
    case 'lrclib': {
      const source = new LrclibSource(() => getConfig().lyrics.lrclib);
      const probe = await source.probe();
      if (!probe.available) throw statusError(502, probe.note ?? 'LRCLIB 不可达');
      return { message: 'LRCLIB 可达', ...(probe.note ? { detail: probe.note } : {}) };
    }
  }
}

/**
 * 应用设置：读写 config/ayaka.yaml（唯一运行时配置源）。
 * GET 返回 settings.yaml 生成的展示清单；secret 只回显“已配置/来自哪个环境变量”。
 * PUT 只处理前端提交的脏字段，key 就是 YAML 点路径，空串 = 删除覆盖。
 */
export function registerSettingsRoutes(
  app: FastifyInstance,
  store: ConfigStore,
  llm: LlmChat,
  desktopLyrics?: DesktopLyricsBridge,
): void {
  app.get('/api/settings', async () => {
    const settings: Record<string, string> = {};
    const secretMeta: Record<string, SecretMeta> = {};
    for (const def of SETTING_DEFS) {
      settings[def.key] = def.secret ? '' : (store.getFlat(def.key) ?? '');
      if (def.secret) secretMeta[def.key] = store.getSecretMeta(def.key);
    }
    return {
      settings,
      secretMeta,
      configPath: store.getPath(),
      groups: groupsView(store),
    };
  });

  app.put('/api/settings', async (req) => {
    const { settings } = putBodySchema.parse(req.body);
    try {
      const { updated } = store.applySettings(settings);
      if (updated.length > 0) app.log.info({ updated }, '设置已写入 YAML');
      if (updated.some((key) => key.startsWith('desktop_lyrics.')) && desktopLyrics) {
        // 主题切换可能需要重启 Waylyrics；设置页保存等待应用结果，状态卡才不会滞后。
        await desktopLyrics
          .applySettings(updated)
          .catch((err: unknown) => app.log.warn({ err }, '桌面歌词设置应用失败'));
      }
      return { ok: true, updated };
    } catch (err) {
      if (err instanceof ConfigValidationError || err instanceof ConfigFileError) {
        throw statusError(400, err.message);
      }
      throw err;
    }
  });

  // 设置页连通性测试：先保存脏字段再由前端调用；测试使用最新配置。
  app.post('/api/settings/test', async (req) => {
    const { service } = testBodySchema.parse(req.body);
    try {
      const result = await testService(service, store, llm);
      return { ok: true, service, ...result };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status) throw err;
      throw statusError(502, `${service} 测试失败：${errMessage(err)}`);
    }
  });
}

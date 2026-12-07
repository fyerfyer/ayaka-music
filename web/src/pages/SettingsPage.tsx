import {
  Alert,
  Badge,
  Button,
  Chip,
  Code,
  Group,
  Paper,
  Stack,
  Text,
  ThemeIcon,
  Title,
  UnstyledButton,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconDeviceDesktop,
  IconDownload,
  IconFolder,
  IconMicrophone,
  IconMusic,
  IconPlugConnected,
  IconPlugConnectedX,
  IconRobot,
  IconSearch,
  IconServer,
  IconSparkles,
  IconWaveSine,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../api';
import { useScrollRestoration } from '../lib/useScrollRestoration';
import type {
  HealthPlugin,
  LyricsSourceStatus,
  SecretMeta,
  SettingFieldView,
  SettingGroupView,
  SettingsTestResponse,
} from '../api/types';
import { ApiError } from '../api/client';
import { SettingField } from '../components/settings/SettingField';
import { notifyInfo } from '../lib/notify';

const GROUP_ICONS: Record<string, ReactNode> = {
  download: <IconDownload size={18} />,
  folder: <IconFolder size={18} />,
  sparkles: <IconSparkles size={18} />,
  robot: <IconRobot size={18} />,
  search: <IconSearch size={18} />,
  microphone: <IconMicrophone size={18} />,
  'wave-sine': <IconWaveSine size={18} />,
  desktop: <IconDeviceDesktop size={18} />,
  plug: <IconPlugConnected size={18} />,
  server: <IconServer size={18} />,
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function StatusBadge({ ok, label }: { ok: boolean | undefined; label: string }) {
  return (
    <Badge size="sm" variant="light" color={ok ? 'green' : 'red'}>
      {label}
    </Badge>
  );
}

function SectionCard({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Paper withBorder radius="md" p="lg" className="settings-card">
      <Stack gap={4} mb="sm">
        <Title order={5}>{title}</Title>
        {description && (
          <Text size="xs" c="dimmed">
            {description}
          </Text>
        )}
      </Stack>
      {children}
    </Paper>
  );
}

function PluginHealthRows({ plugins }: { plugins?: HealthPlugin[] }) {
  if (!plugins || plugins.length === 0) {
    return (
      <Text size="xs" c="dimmed">
        没有已加载的音源插件。
      </Text>
    );
  }
  return (
    <>
      {plugins.map((plugin) => (
        <div key={plugin.platform} className="setting-row">
          <div className="setting-row-label">
            <Text size="sm" fw={550}>{plugin.displayName ?? plugin.platform}</Text>
            <Text size="xs" c="dimmed">
              {plugin.health?.message ?? plugin.lastError ?? '未声明健康检查'}
            </Text>
          </div>
          <StatusBadge
            ok={plugin.status === 'ok'}
            label={plugin.status === 'ok' ? '正常' : plugin.status === 'degraded' ? '降级' : '不可用'}
          />
        </div>
      ))}
    </>
  );
}

function PresetChips({
  field,
  value,
  onChange,
}: {
  field: SettingFieldView;
  value: string;
  onChange: (value: string) => void;
}) {
  const presets = field.presets ?? [];
  if (presets.length === 0) return null;
  const current = presets.find((preset) => value.startsWith(preset.value))?.label ?? '自定义';
  return (
    <Group gap="xs" mb="sm">
      <Text size="xs" c="dimmed">常用值</Text>
      <Chip.Group multiple={false} value={current} onChange={(label) => {
        const preset = presets.find((entry) => entry.label === label);
        if (preset) onChange(preset.value);
      }}>
        <Group gap={6}>
          {presets.map((preset) => (
            <Chip key={preset.label} size="xs" value={preset.label}>
              {preset.label}
            </Chip>
          ))}
          <Chip size="xs" value="自定义">自定义</Chip>
        </Group>
      </Chip.Group>
    </Group>
  );
}

function FieldList({
  fields,
  draft,
  dirty,
  secretMeta,
  set,
  reset,
  tests,
  testing,
  test,
}: {
  fields: SettingFieldView[];
  draft: Record<string, string>;
  dirty: Record<string, true>;
  secretMeta: Record<string, SecretMeta>;
  set: (key: string, value: string) => void;
  reset: (field: SettingFieldView) => void;
  tests: Record<string, SettingsTestResponse>;
  testing: string | null;
  test: (service: string) => void;
}) {
  return (
    <Stack gap={0}>
      {fields.map((field) => {
        const testService = field.test;
        return (
          <SettingField
            key={field.key}
            def={field}
            value={draft[field.key] ?? ''}
            dirty={Boolean(dirty[field.key])}
            secret={secretMeta[field.key]}
            onChange={(value) => set(field.key, value)}
            onReset={() => reset(field)}
            {...(testService
              ? {
                  onTest: () => test(testService),
                  testLoading: testing === testService,
                  ...(tests[testService] ? { testResult: tests[testService] } : {}),
                }
              : {})}
          />
        );
      })}
    </Stack>
  );
}

function groupFields(group: SettingGroupView): SettingFieldView[] {
  return group.sections.flatMap((section) => section.fields);
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const [activeGroup, setActiveGroup] = useState<string>('');
  const settingsQuery = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  useScrollRestoration(location.pathname, !settingsQuery.isLoading);
  // 状态查询只在对应面板激活时执行：避免打开设置页就探测 Python/歌词源。
  const desktopStatus = useQuery({
    queryKey: ['desktopLyricsStatus'],
    queryFn: api.desktopLyricsStatus,
    enabled: activeGroup === 'desktop' || activeGroup === 'sources',
    refetchInterval: activeGroup === 'desktop' ? 30_000 : false,
  });
  const alignStatus = useQuery({
    queryKey: ['lyricsAlignStatus'],
    queryFn: api.lyricsAlignStatus,
    enabled: activeGroup === 'lyrics' || activeGroup === 'system',
    retry: false,
  });
  const audioStatus = useQuery({
    queryKey: ['audioStatus'],
    queryFn: api.audioStatus,
    enabled: activeGroup === 'audio' || activeGroup === 'system',
    retry: false,
  });
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins });
  const lyricsSources = useQuery({
    queryKey: ['lyricsSources'],
    queryFn: api.lyricsSources,
    enabled: activeGroup === 'lyrics' || activeGroup === 'sources',
    retry: false,
  });
  const cacheStatus = useQuery({
    queryKey: ['systemCache'],
    queryFn: api.systemCache,
    enabled: activeGroup === 'system',
  });

  const data = settingsQuery.data;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState<Record<string, true>>({});
  const [lastSaved, setLastSaved] = useState<Set<string>>(new Set());
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [tests, setTests] = useState<Record<string, SettingsTestResponse>>({});
  const [testing, setTesting] = useState<string | null>(null);

  useEffect(() => {
    if (data) {
      setDraft(data.settings);
      setDirty({});
      setActiveGroup((current) => current || data.groups[0]?.id || '');
    }
  }, [data]);

  const dirtyCount = Object.keys(dirty).length;
  useEffect(() => {
    if (dirtyCount === 0) return;
    const guard = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirtyCount]);

  const save = useMutation({
    mutationFn: (values: Record<string, string>) => api.putSettings(values),
    onSuccess: (_result, values) => {
      const keys = Object.keys(values);
      setLastSaved(new Set(keys));
      setSavedAt(Date.now());
      setDirty({});
      notifyInfo('设置已保存', keys.length > 0 ? `已写入 ${keys.length} 项` : '没有需要保存的修改');
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['lyricsSources'] });
      if (keys.some((key) => key.startsWith('desktop_lyrics.'))) {
        void queryClient.invalidateQueries({ queryKey: ['desktopLyricsStatus'] });
      }
    },
  });

  const [probing, setProbing] = useState<'align' | 'audio' | null>(null);
  const [desktopBusy, setDesktopBusy] = useState<string | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const probeAlign = async (): Promise<void> => {
    setProbing('align');
    try {
      const result = await api.lyricsAlignProbe();
      queryClient.setQueryData(['lyricsAlignStatus'], result);
      notifyInfo(
        result.available ? '对齐环境可用' : '对齐环境不可用',
        result.error ?? `${result.model} · ${result.device}/${result.computeType}`,
      );
    } catch (err) {
      notifyInfo('对齐环境探测失败', errorText(err));
    } finally {
      setProbing(null);
    }
  };
  const probeAudio = async (): Promise<void> => {
    setProbing('audio');
    try {
      const result = await api.audioProbe();
      queryClient.setQueryData(['audioStatus'], result);
      notifyInfo(
        result.available ? '音频分析环境可用' : '音频分析环境不可用',
        result.error ?? (result.modelReady ? '模型已就绪' : '模型首次分析时下载'),
      );
    } catch (err) {
      notifyInfo('音频环境探测失败', errorText(err));
    } finally {
      setProbing(null);
    }
  };

  const runDesktopAction = async (key: string, run: () => Promise<unknown>): Promise<void> => {
    setDesktopBusy(key);
    try {
      const result = await run();
      if (
        result &&
        typeof result === 'object' &&
        'ok' in result &&
        (result as { ok?: boolean }).ok === false
      ) {
        throw new Error((result as { message?: string }).message ?? '操作失败');
      }
      notifyInfo('桌面歌词', '操作已执行');
      void queryClient.invalidateQueries({ queryKey: ['desktopLyricsStatus'] });
    } catch (err) {
      notifyInfo('桌面歌词操作失败', errorText(err));
    } finally {
      setDesktopBusy(null);
    }
  };

  const applyDesktopTheme = async (): Promise<void> => {
    setDesktopBusy('theme');
    try {
      const result = await api.desktopLyricsApplyTheme();
      void queryClient.invalidateQueries({ queryKey: ['desktopLyricsStatus'] });
      if (result.error) throw new Error(result.error);
      notifyInfo(
        '桌面歌词字号',
        result.customTheme
          ? '检测到自定义主题，已生成覆盖文件但未自动切换'
          : result.restartRequired
            ? '已生成字号覆盖；Waylyrics 已重启生效'
            : '字号覆盖已重载',
      );
    } catch (err) {
      notifyInfo('桌面歌词主题应用失败', errorText(err));
    } finally {
      setDesktopBusy(null);
    }
  };

  const pruneCache = async (): Promise<void> => {
    setCacheBusy(true);
    try {
      const result = await api.pruneSystemCache();
      const removed = Object.values(result.snapshot.result).reduce(
        (sum, item) => sum + item.removedFiles,
        0,
      );
      const bytes = Object.values(result.snapshot.result).reduce(
        (sum, item) => sum + item.removedBytes,
        0,
      );
      notifyInfo('缓存清理完成', `删除 ${removed} 个文件，释放 ${formatBytes(bytes)}`);
      void queryClient.invalidateQueries({ queryKey: ['systemCache'] });
    } catch (err) {
      notifyInfo('缓存清理失败', errorText(err));
    } finally {
      setCacheBusy(false);
    }
  };

  const fieldsByKey = useMemo(() => {
    const map = new Map<string, SettingFieldView>();
    for (const group of data?.groups ?? []) {
      for (const field of groupFields(group)) map.set(field.key, field);
    }
    return map;
  }, [data]);

  const groups = data?.groups ?? [];

  const set = (key: string, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    const def = fieldsByKey.get(key);
    const original = data?.settings[key] ?? '';
    setDirty((current) => {
      const next = { ...current };
      if (def?.secret) {
        // secret 的 GET 值恒为空；清空也必须算脏，才能删除本地覆盖
        next[key] = true;
      } else if (value === original) {
        delete next[key];
      } else {
        next[key] = true;
      }
      return next;
    });
    setTests((current) => {
      const service = def?.test;
      if (!service) return current;
      const next = { ...current };
      delete next[service];
      return next;
    });
  };

  const reset = (def: SettingFieldView) => {
    set(def.key, def.defaultValue);
  };

  const dirtyValues = (): Record<string, string> =>
    Object.fromEntries(Object.keys(dirty).map((key) => [key, draft[key] ?? '']));

  const saveNow = (): void => {
    save.mutate(dirtyValues());
  };

  const test = async (service: string): Promise<void> => {
    setTesting(service);
    try {
      if (dirtyCount > 0) await save.mutateAsync(dirtyValues());
      const result = await api.settingsTest(service);
      setTests((current) => ({ ...current, [service]: result }));
    } catch (err) {
      setTests((current) => ({
        ...current,
        [service]: { ok: false, service, message: errorText(err) },
      }));
    } finally {
      setTesting(null);
    }
  };

  if (settingsQuery.isLoading || !data) return <Text>加载中…</Text>;

  const totalDirtyInGroup = (group: SettingGroupView): number =>
    groupFields(group).filter((field) => dirty[field.key]).length;

  const renderFieldList = (fields: SettingFieldView[]): ReactNode => (
    <FieldList
      fields={fields}
      draft={draft}
      dirty={dirty}
      secretMeta={data.secretMeta}
      set={set}
      reset={reset}
      tests={tests}
      testing={testing}
      test={(service) => void test(service)}
    />
  );

  const renderSections = (group: SettingGroupView): ReactNode => (
    <Stack gap="md">
      {group.sections.map((section) => {
        const presetField = section.fields.find((field) => field.presets?.length);
        return (
          <SectionCard key={section.title} title={section.title} description={section.description}>
            {presetField && (
              <PresetChips
                field={presetField}
                value={draft[presetField.key] ?? ''}
                onChange={(value) => set(presetField.key, value)}
              />
            )}
            {renderFieldList(section.fields)}
            {section.note && (
              <Text size="xs" c="dimmed" mt="sm">
                {section.note}
              </Text>
            )}
          </SectionCard>
        );
      })}
    </Stack>
  );

  const sourceStatuses: LyricsSourceStatus[] = lyricsSources.data?.sources ?? [];

  const renderSources = (): ReactNode => (
    <Stack gap="md">
      <SectionCard title="音源插件" description="内置/配置包/用户目录加载的插件；修改 sources 段需重启">
        <Stack gap={0}>
          {(plugins.data?.plugins ?? []).map((plugin) => (
            <div key={plugin.platform} className="setting-row">
              <div className="setting-row-label">
                <Text size="sm" fw={550}>
                  {plugin.displayName ?? plugin.platform}
                </Text>
                <Text size="xs" c="dimmed">
                  {plugin.platform} · v{plugin.version}
                  {plugin.lastError ? ` · ${plugin.lastError}` : ''}
                </Text>
              </div>
              <Group gap={6}>
                <Badge size="xs" variant="light" color={plugin.enabled ? 'green' : 'gray'}>
                  {plugin.enabled ? '已启用' : '已禁用'}
                </Badge>
                {plugin.lastError && (
                  <Badge size="xs" variant="light" color="red">
                    加载异常
                  </Badge>
                )}
              </Group>
            </div>
          ))}
          {(plugins.data?.loadErrors ?? []).map((error) => (
            <Alert key={error.file} color="red" variant="light" icon={<IconAlertTriangle size={16} />} mt="sm">
              {error.file}: {error.message}
            </Alert>
          ))}
        </Stack>
      </SectionCard>

      <SectionCard title="外部服务" description="音源插件健康、歌词源与桌面歌词桥">
        <Stack gap={0}>
          <PluginHealthRows plugins={health.data?.plugins} />
          {sourceStatuses.map((source) => (
            <div key={source.id} className="setting-row">
              <div className="setting-row-label">
                <Text size="sm" fw={550}>{source.label}</Text>
                <Text size="xs" c="dimmed">
                  {source.enabled ? (source.note ?? '已启用') : '已关闭'}
                </Text>
              </div>
              <Group gap={6}>
                <StatusBadge
                  ok={source.enabled && source.available}
                  label={!source.enabled ? '未启用' : source.available ? '可用' : '不可达'}
                />
                {(source.id === 'lrcapi' || source.id === 'lrclib') && (
                  <Button size="compact-xs" variant="subtle" onClick={() => void test(source.id)} loading={testing === source.id}>
                    测试
                  </Button>
                )}
              </Group>
            </div>
          ))}
          <div className="setting-row">
            <div className="setting-row-label">
              <Text size="sm" fw={550}>waylyrics</Text>
              <Text size="xs" c="dimmed">
                {desktopStatus.data?.lastError ?? '被动模式桌面歌词窗口'}
              </Text>
            </div>
            <StatusBadge
              ok={desktopStatus.data?.waylyricsRunning}
              label={desktopStatus.data?.waylyricsRunning ? '运行中' : '未运行'}
            />
          </div>
        </Stack>
      </SectionCard>

      <SectionCard title="配置说明" description="插件 sources 配置 / LrcApi 容器参数">
        <Stack gap={8}>
          <Text size="sm">
            音源相关配置在 <Code>{data.configPath}</Code> 的 <Code>sources</Code> 段；修改后需重启服务。
            歌词源与外部服务可在本页修改，保存即时生效。
          </Text>
          <Text size="xs" c="dimmed">
            LrcApi 由 <Code>docker compose up -d lrcapi</Code> 启动，默认监听
            <Code> 127.0.0.1:28883</Code>；认证参数对应容器 <Code>API_AUTH</Code>。
          </Text>
        </Stack>
      </SectionCard>
    </Stack>
  );

  const alignStatusLabel = (): string => {
    const status = alignStatus.data;
    if (!status) return '未检测';
    if (!status.enabled) return '未启用';
    if (status.available === null) return '未启动（首次对齐时拉起）';
    if (!status.available) return `不可用：${status.error ?? '环境缺失'}`;
    return `${status.model} · ${status.device}/${status.computeType}${status.separateAvailable ? ' · Demucs 可用' : ' · Demucs 未安装'}`;
  };

  const audioStatusLabel = (): string => {
    const status = audioStatus.data;
    if (!status) return '未检测';
    if (!status.enabled) return '未启用';
    if (status.available === null) return '未检测（点击「检测环境」）';
    if (!status.available) return status.error ?? '未检测到 essentia / onnxruntime';
    return status.modelReady ? '模型已就绪' : '模型首次分析时自动下载（约 18MB）';
  };

  const renderSystem = (): ReactNode => (
    <Stack gap="md">
      <SectionCard title="配置文件" description="唯一运行时配置源">
        <Stack gap={8}>
          <Code block>{data.configPath}</Code>
          <Text size="xs" c="dimmed">
            设置目录在 <Code>server/settings.yaml</Code>；保存会保留 YAML 注释、原子写入，只修改脏字段，值等于默认值时会删除覆盖。
          </Text>
          <Text size="xs" c="dimmed">
            手工修改 YAML 需要重启；本页保存的字段即时生效（音源 sources 段除外）。
          </Text>
        </Stack>
      </SectionCard>
      <SectionCard title="运行状态" description="服务健康与依赖探测">
        <Stack gap={0}>
          <PluginHealthRows plugins={health.data?.plugins} />
          <div className="setting-row">
            <div className="setting-row-label">
              <Text size="sm" fw={550}>Whisper 对齐环境</Text>
              <Text size="xs" c="dimmed">{alignStatusLabel()}</Text>
            </div>
            <Group gap={6}>
              <StatusBadge
                ok={alignStatus.data?.available === true}
                label={alignStatus.data?.available === true ? '可用' : alignStatus.data?.running ? '运行中' : '未启动'}
              />
              <Button
                size="compact-xs"
                variant="subtle"
                loading={probing === 'align'}
                onClick={() => void probeAlign()}
              >
                检测环境
              </Button>
            </Group>
          </div>
          <div className="setting-row">
            <div className="setting-row-label">
              <Text size="sm" fw={550}>音频画像环境</Text>
              <Text size="xs" c="dimmed">{audioStatusLabel()}</Text>
            </div>
            <Group gap={6}>
              <StatusBadge
                ok={audioStatus.data?.available === true}
                label={
                  audioStatus.data?.available === true
                    ? '可用'
                    : audioStatus.data?.available === false
                      ? '不可用'
                      : '未检测'
                }
              />
              <Button
                size="compact-xs"
                variant="subtle"
                loading={probing === 'audio'}
                onClick={() => void probeAudio()}
              >
                检测环境
              </Button>
            </Group>
          </div>
        </Stack>
      </SectionCard>
      <SectionCard title="磁盘缓存" description="音频、歌词对齐、封面与知识库文件的自动回收">
        <Stack gap={8}>
          <Text size="sm">
            {cacheStatus.data?.lastRunAt
              ? `上次清理：${new Date(cacheStatus.data.lastRunAt).toLocaleString()}`
              : '尚未执行清理（服务启动后 10 秒自动跑一次）'}
          </Text>
          {cacheStatus.data?.result && (
            <Text size="xs" c="dimmed">
              {Object.entries(cacheStatus.data.result)
                .filter(([, value]) => value.removedFiles > 0)
                .map(([key, value]) => `${key}: -${value.removedFiles} 个 / ${formatBytes(value.removedBytes)}`)
                .join(' · ') || '没有可清理的过期文件'}
            </Text>
          )}
          {health.data?.memory && (
            <Text size="xs" c="dimmed">
              Node 内存 RSS {formatBytes(health.data.memory.rss)} · heap {formatBytes(health.data.memory.heapUsed)}
            </Text>
          )}
          <Group>
            <Button size="compact-xs" variant="light" loading={cacheBusy} onClick={() => void pruneCache()}>
              立即清理
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => void queryClient.invalidateQueries({ queryKey: ['systemCache'] })}
            >
              刷新状态
            </Button>
          </Group>
        </Stack>
      </SectionCard>
    </Stack>
  );

  const renderLyricsStatus = (): ReactNode => (
    <SectionCard title="歌词源状态" description="LrcApi/LRCLIB 探测与跨源搜词可用性">
      <Stack gap={0}>
        {sourceStatuses.map((source) => (
          <div key={source.id} className="setting-row">
            <div className="setting-row-label">
              <Text size="sm" fw={550}>{source.label}</Text>
              <Text size="xs" c="dimmed">{source.note ?? (source.enabled ? '已启用' : '已关闭')}</Text>
            </div>
            <Group gap={6}>
              <StatusBadge
                ok={source.enabled && source.available}
                label={!source.enabled ? '未启用' : source.available ? '可用' : '不可达'}
              />
              {(source.id === 'lrcapi' || source.id === 'lrclib') && (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  onClick={() => void test(source.id)}
                  loading={testing === source.id}
                >
                  测试
                </Button>
              )}
            </Group>
          </div>
        ))}
        <div className="setting-row">
          <div className="setting-row-label">
            <Text size="sm" fw={550}>Whisper 对齐</Text>
            <Text size="xs" c="dimmed">{alignStatusLabel()}</Text>
          </div>
          <Group gap={6}>
            <StatusBadge
              ok={alignStatus.data?.available === true}
              label={alignStatus.data?.available === true ? '可用' : alignStatus.data?.running ? '运行中' : '未启动'}
            />
            <Button
              size="compact-xs"
              variant="subtle"
              loading={probing === 'align'}
              onClick={() => void probeAlign()}
            >
              检测环境
            </Button>
          </Group>
        </div>
      </Stack>
    </SectionCard>
  );

  const renderAudioStatus = (): ReactNode => (
    <SectionCard title="音频分析状态" description="依赖探测与模型缓存">
      <div className="setting-row">
        <div className="setting-row-label">
          <Text size="sm" fw={550}>Essentia + Discogs-EffNet</Text>
          <Text size="xs" c="dimmed">
            {audioStatus.isLoading ? '正在读取状态…' : audioStatusLabel()}
          </Text>
        </div>
        <Group gap={6}>
          <StatusBadge
            ok={audioStatus.data?.available === true}
            label={
              audioStatus.data?.available === true
                ? '可用'
                : audioStatus.data?.available === false
                  ? '不可用'
                  : '未检测'
            }
          />
          <Button
            size="compact-xs"
            variant="subtle"
            loading={probing === 'audio'}
            onClick={() => void probeAudio()}
          >
            检测环境
          </Button>
        </Group>
      </div>
    </SectionCard>
  );

  const renderDesktopStatus = (): ReactNode => {
    const running = desktopStatus.data?.waylyricsRunning === true;
    const theme = desktopStatus.data?.theme;
    return (
      <SectionCard title="waylyrics 状态" description="进程、字号覆盖与常用动作">
        <Stack gap="sm">
          <div className="setting-row">
            <div className="setting-row-label">
              <Text size="sm" fw={550}>桌面歌词进程</Text>
              <Text size="xs" c="dimmed">
                {desktopStatus.data?.lastError ?? '由 ayaka-waylyrics.service 管理；也可手动启动 ~/.local/bin/waylyrics'}
              </Text>
            </div>
            <StatusBadge ok={running} label={running ? '运行中' : '未运行'} />
          </div>
          <div className="setting-row">
            <div className="setting-row-label">
              <Text size="sm" fw={550}>字号覆盖</Text>
              <Text size="xs" c="dimmed">
                {theme?.customTheme
                  ? `当前使用自定义主题 ${theme.configTheme}，不会自动覆盖`
                  : theme?.configTheme === 'ayaka-font'
                    ? `Waylyrics 原主题 + 字号覆盖已启用${theme.themeExists ? '' : '（文件尚未生成）'}`
                    : `当前主题 ${theme?.configTheme ?? '未配置'}；保存字号后会自动生成覆盖主题`}
              </Text>
            </div>
            <Button
              size="compact-xs"
              variant="light"
              loading={desktopBusy === 'theme'}
              onClick={() => void applyDesktopTheme()}
            >
              应用字号覆盖
            </Button>
          </div>
          <Group gap={6} wrap="wrap">
            <Button
              size="compact-xs"
              variant="light"
              loading={desktopBusy === 'start'}
              onClick={() => void runDesktopAction('start', api.desktopLyricsStart)}
            >
              启动
            </Button>
            <Button
              size="compact-xs"
              variant="light"
              loading={desktopBusy === 'restart'}
              onClick={() => void runDesktopAction('restart', api.desktopLyricsRestart)}
            >
              重启
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              color="red"
              loading={desktopBusy === 'stop'}
              disabled={!running}
              onClick={() => void runDesktopAction('stop', api.desktopLyricsStop)}
            >
              停止
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={!running}
              loading={desktopBusy === 'search'}
              onClick={() => void runDesktopAction('search', () => api.desktopLyricsAction('search-lyric'))}
            >
              搜索歌词
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={!running}
              loading={desktopBusy === 'passthrough'}
              onClick={() => void runDesktopAction('passthrough', () => api.desktopLyricsAction('switch-passthrough'))}
            >
              切换穿透
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              loading={desktopBusy === 'reload'}
              onClick={() => void runDesktopAction('reload', () => api.desktopLyricsAction('reload-theme'))}
            >
              重载主题
            </Button>
          </Group>
          <Text size="xs" c="dimmed">
            快捷键：Alt+P 切换穿透，Ctrl+Shift+T 重载主题；Waylyrics 窗口可拖动/缩放，
            双击托盘可开关。
          </Text>
        </Stack>
      </SectionCard>
    );
  };

  const activeGroupInfo = groups.find((group) => group.id === activeGroup);
  const renderActive = (): ReactNode => {
    if (!activeGroupInfo) return null;
    if (activeGroupInfo.panel === 'sources') return renderSources();
    if (activeGroupInfo.panel === 'system') return renderSystem();
    return (
      <Stack gap="md">
        {renderSections(activeGroupInfo)}
        {activeGroupInfo.panel === 'lyrics' && renderLyricsStatus()}
        {activeGroupInfo.panel === 'audio' && renderAudioStatus()}
        {activeGroupInfo.panel === 'desktop' && renderDesktopStatus()}
      </Stack>
    );
  };

  return (
    <div className="settings-page">
      <Stack gap={4} className="settings-nav">
        <Group gap={8} mb="sm">
          <ThemeIcon size="lg" radius="md" variant="light" color="grape">
            <IconMusic size={20} />
          </ThemeIcon>
          <div>
            <Title order={4}>设置</Title>
            <Text size="xs" c="dimmed">即时写入 config/ayaka.yaml</Text>
          </div>
        </Group>
        {groups.map((group) => {
          const count = totalDirtyInGroup(group);
          return (
            <UnstyledButton
              key={group.id}
              className="settings-nav-item"
              data-active={activeGroup === group.id || undefined}
              onClick={() => setActiveGroup(group.id)}
            >
              <ThemeIcon size="md" radius="md" variant={activeGroup === group.id ? 'filled' : 'light'} color="grape">
                {GROUP_ICONS[group.icon ?? ''] ?? <IconServer size={18} />}
              </ThemeIcon>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Group gap={6} wrap="nowrap">
                  <Text size="sm" fw={550}>{group.label}</Text>
                  {count > 0 && (
                    <Badge size="xs" color="yellow" variant="filled" circle>
                      {count}
                    </Badge>
                  )}
                </Group>
                <Text size="xs" c="dimmed" truncate>{group.description}</Text>
              </div>
            </UnstyledButton>
          );
        })}
      </Stack>

      <div className="settings-content">
        <Group justify="space-between" align="flex-start" mb="md">
          <div>
            <Title order={3}>{activeGroupInfo?.label ?? '设置'}</Title>
            <Text size="sm" c="dimmed">{activeGroupInfo?.description}</Text>
          </div>
          <Group gap={6}>
            {dirtyCount > 0 && (
              <Badge color="yellow" variant="light">{dirtyCount} 项未保存</Badge>
            )}
            {dirtyCount === 0 && savedAt !== null && (
              <Badge color="green" variant="light" leftSection={<IconPlugConnected size={12} />}>
                已保存
              </Badge>
            )}
            <Button
              variant="default"
              size="sm"
              disabled={dirtyCount === 0}
              onClick={() => {
                setDraft(data.settings);
                setDirty({});
              }}
            >
              放弃修改
            </Button>
            <Button size="sm" loading={save.isPending} disabled={dirtyCount === 0} onClick={saveNow}>
              保存
            </Button>
          </Group>
        </Group>

        {save.error && (
          <Alert color="red" variant="light" mb="md" icon={<IconPlugConnectedX size={16} />}>
            {(save.error as ApiError).message}
          </Alert>
        )}
        {lastSaved.size > 0 && dirtyCount === 0 && (
          <Text size="xs" c="dimmed" mb="sm">
            上次保存了 {lastSaved.size} 项；密钥类字段不会回显。
          </Text>
        )}

        {renderActive()}

        <Paper withBorder radius="md" p="sm" className="settings-savebar">
          <Group justify="space-between">
            <Text size="sm" c={dirtyCount > 0 ? 'yellow' : 'dimmed'}>
              {dirtyCount > 0 ? `${dirtyCount} 项修改未保存` : '所有修改已保存'}
            </Text>
            <Group gap={8}>
              {dirtyCount > 0 && (
                <Button
                  variant="subtle"
                  size="xs"
                  onClick={() => {
                    setDraft(data.settings);
                    setDirty({});
                  }}
                >
                  放弃
                </Button>
              )}
              <Button size="xs" loading={save.isPending} disabled={dirtyCount === 0} onClick={saveNow}>
                保存修改
              </Button>
            </Group>
          </Group>
        </Paper>
      </div>
    </div>
  );
}

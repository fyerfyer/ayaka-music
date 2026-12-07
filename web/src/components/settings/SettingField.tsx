import {
  ActionIcon,
  Badge,
  Button,
  Group,
  NumberInput,
  PasswordInput,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  TagsInput,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconRefresh, IconTrash } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import type {
  SecretMeta,
  SettingFieldView,
  SettingsTestResponse,
} from '../../api/types';

export interface SettingFieldProps {
  def: SettingFieldView;
  value: string;
  dirty: boolean;
  secret?: SecretMeta;
  onChange: (value: string) => void;
  onReset: () => void;
  onTest?: () => void;
  testResult?: SettingsTestResponse;
  testLoading?: boolean;
}

function SecretField({
  def,
  value,
  secret,
  dirty,
  onChange,
  onTest,
  testResult,
  testLoading,
}: SettingFieldProps) {
  const configured = secret?.configured === true;
  const env = secret?.env ?? [];
  const placeholder = configured
    ? env.length > 0
      ? `来自环境变量 ${env.join(' / ')}（不回显）`
      : '已配置，输入新值以替换'
    : def.placeholder ?? '未配置';

  return (
    <Stack gap={4} w="100%">
      <Group gap={6} wrap="nowrap" align="center">
        <PasswordInput
          style={{ flex: 1, minWidth: 220 }}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.currentTarget.value)}
          autoComplete="new-password"
        />
        {onTest && (
          <Button size="xs" variant="light" loading={testLoading} onClick={onTest}>
            测试
          </Button>
        )}
        {value !== '' ? (
          <Tooltip label="清空输入（保存后删除本地覆盖）">
            <ActionIcon variant="subtle" color="gray" onClick={() => onChange('')} aria-label="清除密钥">
              <IconTrash size={14} />
            </ActionIcon>
          </Tooltip>
        ) : configured ? (
          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => onChange('')}>
            清除本地值
          </Button>
        ) : null}
      </Group>
      <Group gap={6}>
        {configured ? (
          <Badge size="xs" color="green" variant="light">
            已配置
          </Badge>
        ) : (
          <Badge size="xs" color="gray" variant="light">
            未配置
          </Badge>
        )}
        {env.length > 0 && (
          <Text size="xs" c="dimmed">
            环境变量：{env.join(' / ')}
          </Text>
        )}
        {dirty && (
          <Badge size="xs" color="yellow" variant="light">
            未保存
          </Badge>
        )}
        {testResult && (
          <Badge size="xs" color={testResult.ok ? 'green' : 'red'} variant="light">
            {testResult.message}
          </Badge>
        )}
        {testResult?.detail && (
          <Text size="xs" c="dimmed" truncate>
            {testResult.detail}
          </Text>
        )}
      </Group>
    </Stack>
  );
}

/**
 * 通用设置行：label/description 在左，控件在右。
 * 具体控件由后端 settings.yaml 生成的 manifest 决定，避免设置页和校验逻辑各写一份。
 */
export function SettingField(props: SettingFieldProps) {
  const { def, value, dirty, onChange, onReset } = props;
  const control =
    def.control ??
    (def.kind === 'bool'
      ? 'switch'
      : def.kind === 'int' || def.kind === 'number'
        ? 'number'
        : def.kind === 'enum'
          ? 'select'
          : def.secret
            ? 'password'
            : def.kind === 'path'
              ? 'path'
              : 'text');

  const options: { value: string; label: string; description?: string }[] =
    def.options ?? (def.enums ?? []).map((item) => ({ value: item, label: item }));
  const selectData =
    value && !options.some((option) => option.value === value)
      ? [...options, { value, label: `${value}（当前）` }]
      : options;

  let widget: ReactNode;
  if (def.secret || control === 'password') {
    widget = <SecretField {...props} />;
  } else if (control === 'switch' || def.kind === 'bool') {
    widget = (
      <Switch
        checked={value !== 'false'}
        onChange={(event) => onChange(event.currentTarget.checked ? 'true' : 'false')}
        aria-label={def.label}
      />
    );
  } else if (control === 'segmented' && selectData.length > 0) {
    widget = (
      <SegmentedControl
        size="xs"
        value={value}
        onChange={onChange}
        data={selectData.map((option) => ({ value: option.value, label: option.label }))}
      />
    );
  } else if (control === 'select' && selectData.length > 0) {
    widget = (
      <Select
        w={220}
        size="sm"
        data={selectData.map((option) => ({
          value: option.value,
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
        }))}
        value={value || null}
        onChange={(next) => onChange(next ?? '')}
        allowDeselect={false}
        searchable={selectData.length > 8}
        comboboxProps={{ withinPortal: true }}
      />
    );
  } else if (control === 'tags' || def.kind === 'list') {
    widget = (
      <TagsInput
        w={360}
        size="sm"
        value={value ? value.split('\n').filter(Boolean) : []}
        placeholder={def.placeholder ?? '输入后回车添加'}
        onChange={(values) => onChange(values.join('\n'))}
        clearable
        splitChars={['\n']}
      />
    );
  } else if (control === 'number' || def.kind === 'int' || def.kind === 'number') {
    // zeroOrRange 的 0 是合法值（自动/不限），不能被 min=2000 之类的下限挡住。
    const min = def.zeroOrRange ? 0 : def.min;
    const max = def.zeroOrRange?.max ?? def.max;
    widget = (
      <NumberInput
        w={160}
        size="sm"
        min={min}
        max={max}
        clampBehavior="strict"
        allowDecimal={def.kind === 'number'}
        value={value === '' ? '' : Number(value)}
        onChange={(next) => onChange(next === '' || next === null ? '' : String(next))}
        suffix={def.unit ? ` ${def.unit}` : undefined}
      />
    );
  } else {
    widget = (
      <TextInput
        w={control === 'path' ? 360 : 320}
        size="sm"
        styles={control === 'path' ? { input: { fontFamily: 'monospace' } } : undefined}
        value={value}
        placeholder={def.placeholder}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    );
  }

  return (
    <div className="setting-row" data-dirty={dirty || undefined}>
      <div className="setting-row-label">
        <Group gap={6} wrap="nowrap">
          <Text size="sm" fw={550}>
            {def.label}
          </Text>
          {dirty && (
            <Badge size="xs" color="yellow" variant="light">
              未保存
            </Badge>
          )}
        </Group>
        {def.description && (
          <Text size="xs" c="dimmed">
            {def.description}
          </Text>
        )}
        {def.defaultValue !== '' && (
          <Text size="xs" c="dimmed">
            默认：{def.defaultValue}
            {def.unit ? ` ${def.unit}` : ''}
          </Text>
        )}
      </div>
      <Group gap={4} wrap="nowrap" align="flex-start" justify="flex-end" className="setting-row-control">
        {widget}
        {dirty && (
          <Tooltip label="恢复默认值">
            <ActionIcon size="sm" variant="subtle" color="gray" onClick={onReset} aria-label="恢复默认">
              <IconRefresh size={14} />
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
    </div>
  );
}

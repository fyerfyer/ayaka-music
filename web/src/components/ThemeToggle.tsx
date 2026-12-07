import {
  ActionIcon,
  Text,
  Tooltip,
  UnstyledButton,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { IconMoon, IconSun } from '@tabler/icons-react';

/** 亮/暗主题切换（Mantine 持久化到 localStorage，默认跟随系统）。 */
export function ThemeToggle({ withLabel = false }: { withLabel?: boolean }) {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme('light');
  const dark = computed === 'dark';
  const toggle = () => setColorScheme(dark ? 'light' : 'dark');

  if (withLabel) {
    return (
      <UnstyledButton
        className="sidebar-theme-pill"
        onClick={toggle}
        aria-label={dark ? '切换为亮色主题' : '切换为暗色主题'}
      >
        <span className="sidebar-theme-icon">{dark ? <IconSun size={16} /> : <IconMoon size={16} />}</span>
        <Text size="sm" fw={600} style={{ flex: 1 }}>
          切换主题
        </Text>
        <span className="sidebar-theme-dot" data-dark={dark || undefined} />
      </UnstyledButton>
    );
  }

  return (
    <Tooltip label={dark ? '切换为亮色' : '切换为暗色'}>
      <ActionIcon
        variant="subtle"
        radius="xl"
        onClick={toggle}
        aria-label="切换主题"
      >
        {dark ? <IconSun size={18} /> : <IconMoon size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}

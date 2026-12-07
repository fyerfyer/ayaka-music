import { Stack, Text, ThemeIcon, Title } from '@mantine/core';
import type { ReactNode } from 'react';

/** 统一空状态：图标 + 标题 + 说明 + 可选操作。 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <Stack align="center" justify="center" gap="xs" py={compact ? 'lg' : 72}>
      <ThemeIcon size={compact ? 42 : 52} radius="xl" variant="light" color="grape">
        {icon}
      </ThemeIcon>
      <Title order={4} fz={compact ? 'sm' : 'md'}>
        {title}
      </Title>
      {description && (
        <Text size="sm" c="dimmed" ta="center" maw={460}>
          {description}
        </Text>
      )}
      {action}
    </Stack>
  );
}

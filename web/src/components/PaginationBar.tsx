import { Button, Group, Pagination, Text } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';

export interface PaginationBarProps {
  page: number;
  /** 已知总页数时显示页码；未知（外部搜索源）时退化为上一页/下一页。 */
  totalPages?: number;
  hasPrev?: boolean;
  hasNext?: boolean;
  onChange: (page: number) => void;
  disabled?: boolean;
  /** 已知总数时在页码旁显示“共 N 首”。 */
  totalItems?: number;
  /** 嵌套在搜索结果里的歌手作品列表使用更小尺寸。 */
  compact?: boolean;
}

/** 统一的显式分页条；页码与“上一页/下一页”二选一，不再散落“加载更多”按钮。 */
export function PaginationBar({
  page,
  totalPages,
  hasPrev = page > 1,
  hasNext = false,
  onChange,
  disabled = false,
  totalItems,
  compact = false,
}: PaginationBarProps) {
  const known = totalPages !== undefined && totalPages > 1;
  if (!known && !hasPrev && !hasNext) return null;

  return (
    <Group justify="center" gap="sm" py="md" wrap="wrap">
      {known ? (
        <Pagination
          value={page}
          total={totalPages}
          onChange={onChange}
          disabled={disabled}
          withEdges
          siblings={compact ? 0 : 1}
          boundaries={compact ? 0 : 1}
          size={compact ? 'xs' : 'sm'}
          aria-label="分页"
        />
      ) : (
        <>
          <Button
            size={compact ? 'compact-xs' : 'compact-sm'}
            variant="default"
            leftSection={<IconChevronLeft size={14} />}
            disabled={disabled || !hasPrev}
            onClick={() => onChange(page - 1)}
          >
            上一页
          </Button>
          <Text size={compact ? 'xs' : 'sm'} c="dimmed">
            第 {page} 页
          </Text>
          <Button
            size={compact ? 'compact-xs' : 'compact-sm'}
            variant="default"
            rightSection={<IconChevronRight size={14} />}
            disabled={disabled || !hasNext}
            onClick={() => onChange(page + 1)}
          >
            下一页
          </Button>
        </>
      )}
      {totalItems !== undefined && totalItems > 0 && (
        <Text size="xs" c="dimmed">
          共 {totalItems} 条
        </Text>
      )}
    </Group>
  );
}

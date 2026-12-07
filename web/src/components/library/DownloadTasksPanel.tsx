import { useEffect } from 'react';
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Paper,
  Progress,
  Stack,
  Text,
  Tooltip,
} from '@mantine/core';
import { IconDownload, IconFolderOpen, IconRefresh, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import type { DownloadTask } from '../../api/types';
import { usePlayerStore } from '../../store/player';
import { EmptyState } from '../EmptyState';

const STATUS_LABEL: Record<DownloadTask['status'], string> = {
  pending: '排队中',
  downloading: '下载中',
  postprocessing: '后处理',
  done: '完成',
  failed: '失败',
  canceled: '已取消',
};

export function DownloadTasksPanel({ done = false }: { done?: boolean }) {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['downloads'], queryFn: api.downloads });
  const lastDownload = usePlayerStore((s) => s.lastDownload);

  useEffect(() => {
    if (!lastDownload) return;
    queryClient.setQueryData<{ tasks: DownloadTask[] }>(['downloads'], (old) => {
      if (!old) return old;
      const idx = old.tasks.findIndex((task) => task.id === lastDownload.id);
      if (idx === -1) return { tasks: [lastDownload, ...old.tasks] };
      const tasks = [...old.tasks];
      tasks[idx] = lastDownload;
      return { tasks };
    });
  }, [lastDownload, queryClient]);

  const tasks = (data?.tasks ?? []).filter((task) => (done ? task.status === 'done' : task.status !== 'done'));
  if (isLoading) {
    return (
      <Group justify="center" py="xl">
        <Text size="sm" c="dimmed">
          加载中…
        </Text>
      </Group>
    );
  }
  if (tasks.length === 0) {
    return (
      <EmptyState
        icon={<IconDownload size={22} />}
        title={done ? '还没有已下载曲目' : '没有进行中的下载'}
        description={done ? '在搜索结果、歌单或右键菜单里点「下载」。' : '新下载任务会出现在这里。'}
      />
    );
  }

  return (
    <Paper className="glass-panel" p="sm">
      {tasks.map((task) => (
        <Stack key={task.id} gap={4} px={4} py={6}>
          <Group gap="sm" wrap="nowrap">
            <Badge size="sm" variant="light" color="gray">
              {task.platform}
            </Badge>
            <Text size="sm" style={{ flex: 1 }} truncate>
              {task.track ? `${task.track.title} — ${task.track.artist}` : task.track_id}
            </Text>
            <Badge
              size="sm"
              color={
                task.status === 'done' ? 'green' : task.status === 'failed' ? 'red' : task.status === 'canceled' ? 'gray' : 'blue'
              }
            >
              {STATUS_LABEL[task.status]}
            </Badge>
            {task.status === 'failed' && (
              <Tooltip label={task.error ?? ''}>
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconRefresh size={12} />}
                  onClick={() => void api.retryDownload(task.id)}
                >
                  重试
                </Button>
              </Tooltip>
            )}
            {(task.status === 'pending' || task.status === 'downloading' || task.status === 'postprocessing') && (
              <ActionIcon variant="subtle" onClick={() => void api.cancelDownload(task.id)}>
                <IconX size={14} />
              </ActionIcon>
            )}
            {task.path && (
              <Tooltip label="打开所在目录">
                <ActionIcon variant="subtle" onClick={() => void api.revealDownload(task.id)}>
                  <IconFolderOpen size={14} />
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
          {(task.status === 'downloading' || task.status === 'pending' || task.status === 'postprocessing') && (
            <Progress value={task.progress * 100} size="xs" />
          )}
          {task.error && task.status === 'failed' && (
            <Text size="xs" c="red" truncate>
              {task.error}
            </Text>
          )}
          {task.path && task.status === 'done' && (
            <Text size="xs" c="dimmed" truncate>
              {task.path}
            </Text>
          )}
        </Stack>
      ))}
    </Paper>
  );
}

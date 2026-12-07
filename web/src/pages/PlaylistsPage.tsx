import { ActionIcon, Button, Group, Paper, Stack, Text, TextInput } from '@mantine/core';
import { IconPlaylist, IconPlus, IconTrash } from '@tabler/icons-react';
import { EmptyState } from '../components/EmptyState';
import { useConfirm } from '../components/ConfirmProvider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../api';
import { notifyError, notifyInfo } from '../lib/notify';
import { useScrollRestoration } from '../lib/useScrollRestoration';

export function PlaylistsPage() {
  const location = useLocation();
  const { data, isLoading } = useQuery({ queryKey: ['playlists'], queryFn: api.playlists });
  useScrollRestoration(location.pathname, !isLoading);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const createMutation = useMutation({
    mutationFn: () => api.createPlaylist(name.trim() || '新歌单'),
    onSuccess: async (created) => {
      setName('');
      notifyInfo('歌单', `已创建「${created.name}」`);
      await queryClient.invalidateQueries({ queryKey: ['playlists'] });
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (playlist: { id: number; name: string }) => api.deletePlaylist(playlist.id),
    onSuccess: (_result, playlist) => {
      notifyInfo('歌单', `已删除「${playlist.name}」`);
      return queryClient.invalidateQueries({ queryKey: ['playlists'] });
    },
    onError: (err) => notifyError('删除歌单失败', err),
  });

  return (
    <Stack className="app-page app-page-narrow">
      <Group>
        <Text size="sm" fw={650} c="dimmed">
          创建歌单
        </Text>
        <TextInput
          placeholder="新歌单名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && createMutation.mutate()}
        />
        <Button leftSection={<IconPlus size={16} />} onClick={() => createMutation.mutate()} loading={createMutation.isPending}>
          新建
        </Button>
      </Group>
      <Paper className="glass-panel" p="sm">
        {(data?.playlists ?? []).map((p) => (
          <Group key={p.id} py={6} px={4}>
            <Text component={Link} to={`/playlists/${p.id}`} fw={500}>
              {p.name}
            </Text>
            <Text size="sm" c="dimmed">
              {p.item_count ?? 0} 首
            </Text>
            <ActionIcon
              variant="subtle"
              color="red"
              onClick={() => {
                void confirm({
                  title: '删除歌单',
                  message: `确定删除歌单「${p.name}」？歌单内的曲目不会从音乐库删除。`,
                  confirmLabel: '删除歌单',
                  danger: true,
                }).then((ok) => {
                  if (ok) deleteMutation.mutate(p);
                });
              }}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Group>
        ))}
        {data && data.playlists.length === 0 && (
          <EmptyState
            icon={<IconPlaylist size={22} />}
            title="还没有歌单"
            description="先在上方输入名称创建一个，之后可以在搜索、Agent 推荐或右键菜单里把歌曲加进来。"
          />
        )}
      </Paper>
    </Stack>
  );
}

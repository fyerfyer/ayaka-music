import { useState } from 'react';
import { Button, Group, Modal, Select, Stack, Text, TextInput } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import { ApiError } from '../api/client';
import { notifyInfo } from '../lib/notify';

/** 批量加入歌单：与单曲弹窗同套逻辑，只是一次写入多条。 */
export function BatchAddToPlaylistModal({
  items,
  onClose,
}: {
  items: MusicItem[] | null;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState('');
  const queryClient = useQueryClient();
  const opened = Boolean(items && items.length > 0);
  const { data } = useQuery({ queryKey: ['playlists'], queryFn: api.playlists, enabled: opened });
  const close = () => {
    setName('');
    setSelected(null);
    onClose();
  };
  const addMutation = useMutation({
    mutationFn: async () => {
      if (!items || items.length === 0) return null;
      let playlistId = selected ? Number(selected) : null;
      let playlistName = selected
        ? data?.playlists.find((playlist) => String(playlist.id) === selected)?.name
        : undefined;
      let created = false;
      if (!playlistId) {
        const newName = name.trim() || '新歌单';
        const playlist = await api.createPlaylist(newName);
        playlistId = playlist.id;
        playlistName = playlist.name;
        created = true;
      }
      const result = await api.addToPlaylist(playlistId, items);
      return {
        playlistName: playlistName ?? '歌单',
        created,
        inserted: result.inserted,
        total: items.length,
      };
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['playlists'] });
      if (result) {
        const skipped = result.total - result.inserted;
        const tail = skipped > 0 ? `（${skipped} 首已存在）` : '';
        const message =
          result.inserted === 0
            ? `${result.total} 首歌曲都已在「${result.playlistName}」中`
            : result.created
              ? `已创建「${result.playlistName}」并加入 ${result.inserted} 首${tail}`
              : `已将 ${result.inserted} 首加入「${result.playlistName}」${tail}`;
        notifyInfo('歌单', message);
      }
      close();
    },
  });

  return (
    <Modal opened={opened} onClose={close} title={`加入歌单（${items?.length ?? 0} 首）`}>
      <Stack>
        <Select
          label="选择歌单"
          placeholder="选择已有歌单，或留空新建"
          data={(data?.playlists ?? []).map((playlist) => ({
            value: String(playlist.id),
            label: `${playlist.name}（${playlist.item_count ?? 0}）`,
          }))}
          value={selected}
          onChange={setSelected}
        />
        {!selected && (
          <TextInput
            label="新歌单名称"
            placeholder="留空则创建「新歌单」"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        )}
        {addMutation.error && (
          <Text size="sm" c="red">
            {(addMutation.error as ApiError).message}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            取消
          </Button>
          <Button onClick={() => addMutation.mutate()} loading={addMutation.isPending}>
            加入 {items?.length ?? 0} 首
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

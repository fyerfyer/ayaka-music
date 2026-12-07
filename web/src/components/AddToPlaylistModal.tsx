import { useState } from 'react';
import { Button, Group, Modal, Select, Stack, Text, TextInput } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import { ApiError } from '../api/client';
import { notifyInfo } from '../lib/notify';

export function AddToPlaylistModal({
  item,
  onClose,
}: {
  item: MusicItem | null;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState('');
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['playlists'], queryFn: api.playlists, enabled: !!item });
  const close = () => {
    setName('');
    setSelected(null);
    onClose();
  };
  const addMutation = useMutation({
    mutationFn: async () => {
      if (!item) return null;
      let playlistId = selected ? Number(selected) : null;
      let playlistName = selected
        ? data?.playlists.find((playlist) => String(playlist.id) === selected)?.name
        : undefined;
      let created = false;
      if (!playlistId) {
        const newName = name.trim() || item.title || '新歌单';
        const playlist = await api.createPlaylist(newName);
        playlistId = playlist.id;
        playlistName = playlist.name;
        created = true;
      }
      const result = await api.addToPlaylist(playlistId, [item]);
      return { playlistName: playlistName ?? '歌单', created, inserted: result.inserted };
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['playlists'] });
      if (result) {
        if (result.inserted === 0) {
          notifyInfo('歌单', `「${item?.title ?? '该歌曲'}」已在「${result.playlistName}」中`);
        } else {
          notifyInfo(
            '歌单',
            result.created
              ? `已创建「${result.playlistName}」并加入「${item?.title ?? '歌曲'}」`
              : `已将「${item?.title ?? '歌曲'}」加入「${result.playlistName}」`,
          );
        }
      }
      close();
    },
  });

  return (
    <Modal opened={!!item} onClose={close} title="加入歌单">
      <Stack>
        <Select
          label="选择歌单"
          placeholder="选择已有歌单，或留空新建"
          data={(data?.playlists ?? []).map((p) => ({ value: String(p.id), label: `${p.name}（${p.item_count ?? 0}）` }))}
          value={selected}
          onChange={setSelected}
        />
        {!selected && (
          <TextInput label="新歌单名称" placeholder="留空则以歌曲名命名" value={name} onChange={(e) => setName(e.target.value)} />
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
            加入
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

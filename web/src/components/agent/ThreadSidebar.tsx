import { Button, Divider, Group, Loader, Modal, Text, TextInput, Tooltip, ActionIcon, Alert } from '@mantine/core';
import { IconCheck, IconPencil, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { useState } from 'react';
import { useAgentRunsStore } from '../../store/player';
import { notifyError } from '../../lib/notify';

/**
 * 会话侧栏：assistant-ui RemoteThreadList 的内置状态机（threadItems/mainThreadId）
 * 提供列表、切换、新建、重命名、删除；本组件只负责 Mantine 外观。
 * "运行中"圆点：WS agent 事件实时驱动，item.isRunning 兜底。
 */
export function ThreadSidebar() {
  const aui = useAui();
  const items = useAuiState((s) => s.threads.threadItems);
  const mainId = useAuiState((s) => s.threads.mainThreadId);
  const loadError = useAuiState((s) => s.threads.loadError);
  const running = useAgentRunsStore((s) => s.running);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleting, setDeleting] = useState<{ id: string; title?: string } | null>(null);

  const visible = items.filter((item) => item.status !== 'archived');

  return (
    <div className="agent-sidebar">
      <Group justify="space-between" px="xs" py={6}>
        <Text size="xs" fw={700} c="dimmed" tt="uppercase">
          会话
        </Text>
        <Tooltip label="新会话">
          <ActionIcon
            size="sm"
            variant="light"
            radius="xl"
            onClick={() => aui.threads.switchToNewThread()}
          >
            <IconPlus size={14} />
          </ActionIcon>
        </Tooltip>
      </Group>
      <Divider />
      {loadError ? (
        <Alert color="red" mx="xs" my="xs">
          会话列表加载失败
        </Alert>
      ) : null}
      <div className="agent-sidebar-list">
        {visible.map((item) =>
          renamingId === item.id ? (
            <Group key={item.id} gap={4} px={6} py={4} wrap="nowrap">
              <TextInput
                size="xs"
                value={renameValue}
                autoFocus
                style={{ flex: 1 }}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && renameValue.trim()) {
                    aui.threads.item({ id: item.id }).rename(renameValue.trim());
                    setRenamingId(null);
                  }
                  if (e.key === 'Escape') setRenamingId(null);
                }}
              />
              <ActionIcon
                size="sm"
                variant="light"
                color="green"
                disabled={!renameValue.trim()}
                onClick={() => {
                  aui.threads.item({ id: item.id }).rename(renameValue.trim());
                  setRenamingId(null);
                }}
              >
                <IconCheck size={13} />
              </ActionIcon>
              <ActionIcon size="sm" variant="subtle" onClick={() => setRenamingId(null)}>
                <IconX size={13} />
              </ActionIcon>
            </Group>
          ) : (
            <Group
              key={item.id}
              gap={4}
              px={6}
              py={6}
              wrap="nowrap"
              className={`agent-thread-item${item.id === mainId ? ' active' : ''}`}
              onClick={() => void aui.threads.switchToThread(item.id)}
            >
              <Text size="sm" truncate style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}>
                {item.title || '未命名会话'}
              </Text>
              {running[item.remoteId ?? ''] || item.isRunning ? (
                <Loader size={12} color="grape" />
              ) : null}
              <ActionIcon
                size="sm"
                variant="subtle"
                className="agent-thread-item-action"
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingId(item.id);
                  setRenameValue(item.title ?? '');
                }}
              >
                <IconPencil size={12} />
              </ActionIcon>
              <ActionIcon
                size="sm"
                variant="subtle"
                color="red"
                className="agent-thread-item-action"
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleting({ id: item.id, title: item.title });
                }}
              >
                <IconTrash size={12} />
              </ActionIcon>
            </Group>
          ),
        )}
        {visible.length === 0 && (
          <Text size="xs" c="dimmed" px="xs" py="md">
            还没有会话，点右上角 + 开始
          </Text>
        )}
      </div>
      <Modal opened={deleting !== null} onClose={() => setDeleting(null)} title="删除会话" size="sm">
        <Text size="sm">
          确定删除会话「{deleting?.title || '未命名会话'}」？消息记录将一并删除，不可恢复。
        </Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" size="sm" onClick={() => setDeleting(null)}>
            取消
          </Button>
          <Button
            size="sm"
            color="red"
            onClick={() => {
              if (!deleting) return;
              try {
                aui.threads.item({ id: deleting.id }).delete();
                setDeleting(null);
              } catch (err) {
                notifyError('删除会话失败', err);
              }
            }}
          >
            删除
          </Button>
        </Group>
      </Modal>
    </div>
  );
}

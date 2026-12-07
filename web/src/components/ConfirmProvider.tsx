import { Button, Group, Modal, Stack, Text, ThemeIcon } from '@mantine/core';
import { IconAlertTriangle, IconHelpCircle } from '@tabler/icons-react';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 危险操作使用红色确认按钮与警示图标。 */
  danger?: boolean;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * 统一的应用内确认框：替代 window.confirm，给删除/覆盖等不可逆操作
 * 一致的危险色、图标、焦点与遮罩样式。
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const settledRef = useRef(false);

  const confirm = useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        settledRef.current = false;
        setPending({ options, resolve });
      }),
    [],
  );

  const settle = useCallback((value: boolean) => {
    if (settledRef.current) return;
    settledRef.current = true;
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
  }, []);

  const value = useMemo(() => confirm, [confirm]);
  const options = pending?.options;
  const danger = options?.danger !== false;

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      <Modal
        opened={pending !== null}
        onClose={() => settle(false)}
        centered
        radius="lg"
        size="sm"
        closeOnClickOutside={false}
        title={
          <Group gap="xs" wrap="nowrap">
            <ThemeIcon size={28} radius="xl" variant="light" color={danger ? 'red' : 'blue'}>
              {danger ? <IconAlertTriangle size={16} /> : <IconHelpCircle size={16} />}
            </ThemeIcon>
            <Text fw={650}>{options?.title ?? '确认操作'}</Text>
          </Group>
        }
      >
        <Stack gap="lg">
          <Text size="sm" c="dimmed" style={{ lineHeight: 1.7 }}>
            {options?.message}
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={() => settle(false)} data-autofocus>
              {options?.cancelLabel ?? '取消'}
            </Button>
            <Button
              className={danger ? 'confirm-danger' : undefined}
              color={danger ? 'red' : 'blue'}
              variant={danger ? 'filled' : 'light'}
              onClick={() => settle(true)}
            >
              {options?.confirmLabel ?? '确认'}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const value = useContext(ConfirmContext);
  if (!value) throw new Error('useConfirm 必须在 ConfirmProvider 内使用');
  return value;
}

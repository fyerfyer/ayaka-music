import { Portal, Paper, UnstyledButton, Text, Group } from '@mantine/core';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';

export interface ContextMenuItem {
  key: string;
  label?: string;
  icon?: ReactNode;
  rightSection?: ReactNode;
  color?: string;
  disabled?: boolean;
  divider?: boolean;
  onClick?: () => void;
}

interface MenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

interface ContextMenuApi {
  /** 在视口坐标打开菜单；传 event 时自动取 clientX/clientY。 */
  openMenu(x: number, y: number, items: ContextMenuItem[]): void;
  openMenuFromEvent(event: ReactMouseEvent, items: ContextMenuItem[]): void;
  closeMenu(): void;
}

const ContextMenuContext = createContext<ContextMenuApi | null>(null);

export function useContextMenu(): ContextMenuApi {
  const value = useContext(ContextMenuContext);
  if (!value) throw new Error('useContextMenu 必须在 ContextMenuProvider 内使用');
  return value;
}

const MENU_WIDTH = 238;
const VIEWPORT_GAP = 8;

interface MenuPosition {
  left: number;
  top: number;
  maxHeight: number;
}

/**
 * 轻量右键菜单：单实例 Portal，自动避开视口边缘；Esc/点击外部/菜单外滚动关闭。
 * Mantine 8.3 还没有 Menu.ContextMenu（Mantine 9 才有），这里保持主题一致并补键盘操作。
 */
export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [active, setActive] = useState(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Portal 子节点在首次提交时可能尚未挂载，用 state 记录节点让测量 effect 在节点出现后重跑。
  const [menuNode, setMenuNode] = useState<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<MenuPosition | null>(null);

  const setMenuElement = useCallback((node: HTMLDivElement | null) => {
    menuRef.current = node;
    setMenuNode(node);
  }, []);

  const closeMenu = useCallback(() => {
    setMenu(null);
    setPosition(null);
    setActive(0);
  }, []);

  const openMenu = useCallback((x: number, y: number, items: ContextMenuItem[]) => {
    const actionable = items.filter((item) => !item.divider && !item.disabled);
    if (actionable.length === 0) return;
    setActive(0);
    setPosition(null);
    setMenu({ x, y, items });
  }, []);

  const openMenuFromEvent = useCallback(
    (event: ReactMouseEvent, items: ContextMenuItem[]) => {
      event.preventDefault();
      event.stopPropagation();
      openMenu(event.clientX, event.clientY, items);
    },
    [openMenu],
  );

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      closeMenu();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [closeMenu, menu]);

  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu();
        return;
      }
      const actionable = menu.items.filter((item) => !item.divider && !item.disabled);
      if (actionable.length === 0) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((current) => {
          const valid = current >= 0 && current < actionable.length;
          if (!valid) return event.key === 'ArrowDown' ? 0 : actionable.length - 1;
          const next = event.key === 'ArrowDown' ? current + 1 : current - 1;
          return (next + actionable.length) % actionable.length;
        });
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const item = actionable[active];
        if (item?.onClick) {
          item.onClick();
          closeMenu();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, closeMenu, menu]);

  useEffect(() => {
    if (!menu) return;
    const onScroll = (event: Event) => {
      // 菜单自身内容溢出滚动不应关闭菜单，只有菜单外的滚动才关闭。
      if (menuRef.current?.contains(event.target as Node)) return;
      closeMenu();
    };
    const close = () => closeMenu();
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [closeMenu, menu]);

  useLayoutEffect(() => {
    if (!menu || !menuNode) return;
    const viewport = window.visualViewport;
    const viewportWidth = viewport?.width ?? window.innerWidth;
    const viewportHeight = viewport?.height ?? window.innerHeight;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportTop = viewport?.offsetTop ?? 0;
    const rect = menuNode.getBoundingClientRect();
    const maxHeight = Math.max(0, viewportHeight - VIEWPORT_GAP * 2);
    const height = Math.min(rect.height, maxHeight);
    const left = Math.max(
      viewportLeft + VIEWPORT_GAP,
      Math.min(menu.x, viewportLeft + viewportWidth - rect.width - VIEWPORT_GAP),
    );
    const fitsBelow = menu.y + height + VIEWPORT_GAP <= viewportTop + viewportHeight;
    const preferredTop = fitsBelow ? menu.y : menu.y - height;
    const top = Math.max(
      viewportTop + VIEWPORT_GAP,
      Math.min(preferredTop, viewportTop + viewportHeight - height - VIEWPORT_GAP),
    );
    setPosition({ left, top, maxHeight });
  }, [menu, menuNode]);

  useLayoutEffect(() => {
    if (!menu || !position || !menuNode) return;
    menuNode.focus({ preventScroll: true });
  }, [menu, menuNode, position]);

  const api = useMemo(
    () => ({ openMenu, openMenuFromEvent, closeMenu }),
    [closeMenu, openMenu, openMenuFromEvent],
  );

  let actionableIndex = -1;

  return (
    <ContextMenuContext.Provider value={api}>
      {children}
      {menu && (
        <Portal>
          <Paper
            ref={setMenuElement}
            className="app-context-menu"
            role="menu"
            tabIndex={-1}
            shadow="md"
            withBorder
            style={{
              position: 'fixed',
              left: position?.left ?? menu.x,
              top: position?.top ?? menu.y,
              width: MENU_WIDTH,
              maxHeight: position?.maxHeight ?? 'calc(100vh - 16px)',
              overflowY: 'auto',
              visibility: position ? 'visible' : 'hidden',
              pointerEvents: position ? undefined : 'none',
              zIndex: 5000,
            }}
          >
            {menu.items.map((item) => {
              if (item.divider) {
                return <div key={item.key} className="app-context-menu-divider" role="separator" />;
              }
              const index = item.disabled ? -1 : ++actionableIndex;
              const isActive = index >= 0 && index === active;
              return (
                <UnstyledButton
                  key={item.key}
                  className="app-context-menu-item"
                  data-active={isActive || undefined}
                  data-disabled={item.disabled || undefined}
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled) return;
                    item.onClick?.();
                    closeMenu();
                  }}
                  onMouseEnter={() => {
                    if (index >= 0) setActive(index);
                  }}
                >
                  <Group gap={10} wrap="nowrap">
                    <span className="app-context-menu-icon" style={item.color ? { color: item.color } : undefined}>
                      {item.icon}
                    </span>
                    <Text size="sm" c={item.color} style={{ flex: 1 }}>
                      {item.label}
                    </Text>
                    {item.rightSection}
                  </Group>
                </UnstyledButton>
              );
            })}
          </Paper>
        </Portal>
      )}
    </ContextMenuContext.Provider>
  );
}

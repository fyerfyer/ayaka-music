import { notifications } from '@mantine/notifications';

/** 统一的异步操作失败通知（播放/下载等 fire-and-forget 调用的错误上屏）。 */
export function notifyError(title: string, err: unknown): void {
  notifications.show({
    color: 'red',
    title,
    message: readableMessage(err),
  });
}

/** 批量操作完成的成功通知（如批量下载提交结果）。 */
export function notifyInfo(title: string, message: string): void {
  notifications.show({ color: 'green', title, message });
}

/** AI SDK 的流式错误 message 是 JSON 包装串（含 stack/url），剥出其中的 message 字段再展示。 */
function readableMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as { message?: unknown };
    return typeof parsed.message === 'string' ? parsed.message : raw;
  } catch {
    return raw;
  }
}

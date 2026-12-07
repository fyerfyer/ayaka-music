import net from 'node:net';
import { EventEmitter } from 'node:events';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * mpv JSON IPC 客户端：node:net 连接 unix socket，换行分隔 JSON 协议。
 * command() 按 request_id 配对响应；observe_property 的 property-change 事件
 * 统一以 ('property-change', name, data) 形式转发，其余事件按事件名转发。
 */
export class MpvIpc extends EventEmitter {
  private socket: net.Socket | null = null;
  private buffer = '';
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private observeId = 0;
  private readonly observeNames = new Map<number, string>();

  /** 轮询重连（mpv 创建 socket 需要短暂时间），超时抛错。 */
  async connect(socketPath: string, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastErr: Error | null = null;
    while (Date.now() < deadline) {
      try {
        await this.tryConnect(socketPath);
        return;
      } catch (err) {
        lastErr = err as Error;
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    throw lastErr ?? new Error(`连接 mpv IPC socket 超时: ${socketPath}`);
  }

  private tryConnect(socketPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(socketPath, () => {
        this.socket = socket;
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => this.onData(chunk));
        socket.on('error', () => {
          /* 错误伴随 close 事件统一处理 */
        });
        socket.on('close', () => this.onClose());
        resolve();
      });
      socket.on('error', reject);
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof msg.request_id === 'number' && this.pending.has(msg.request_id)) {
        const req = this.pending.get(msg.request_id)!;
        this.pending.delete(msg.request_id);
        clearTimeout(req.timer);
        if (msg.error === 'success') req.resolve(msg.data);
        else req.reject(new Error(`mpv 命令失败: ${String(msg.error)}`));
      } else if (msg.event === 'property-change') {
        const name = this.observeNames.get(msg.id as number) ?? String(msg.name ?? '');
        this.emit('property-change', name, msg.data);
      } else if (typeof msg.event === 'string') {
        this.emit(msg.event, msg);
      }
    }
  }

  command(...args: Array<string | number | boolean | null | unknown[]>): Promise<unknown> {
    if (!this.socket) return Promise.reject(new Error('mpv IPC 未连接'));
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`mpv 命令超时: ${String(args[0])}`));
      }, 15_000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.socket!.write(JSON.stringify({ command: args, request_id: requestId }) + '\n');
    });
  }

  async observeProperty(name: string): Promise<void> {
    const id = ++this.observeId;
    this.observeNames.set(id, name);
    await this.command('observe_property', id, name);
  }

  private onClose(): void {
    for (const req of this.pending.values()) {
      clearTimeout(req.timer);
      req.reject(new Error('mpv IPC 连接已断开'));
    }
    this.pending.clear();
    this.emit('close');
  }

  dispose(): void {
    this.socket?.destroy();
    this.socket = null;
  }
}

/**
 * Agent 流式传输基础设施：与编排无关的字节级可续传包装。
 * 默认是进程内 store（前端切走/刷新后凭 streamId 重放已生成字节并续传），
 * 同时暴露 port 注入点，便于测试或未来换成 Redis store。
 *
 * 内存在线数据有上限（stream 数 / 每 stream chunk 数 / 单 chunk 字节），并周期清理过期流，
 * 避免长进程里已完成的流无限占用内存。
 */
import {
  RESUMABLE_STREAM_ID_HEADER,
  createInMemoryResumableStreamStore,
  createResumableStreamContext,
  type InMemoryResumableStreamStoreOptions,
  type ResumableStreamContext,
  type ResumableStreamStatus,
} from 'assistant-stream/resumable';
import { statusError } from '../errors.js';

export interface ResumableStreamsPort {
  run(streamId: string, makeStream: () => ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>>;
  resume(streamId: string): Promise<ReadableStream<Uint8Array> | null>;
  status(streamId: string): Promise<ResumableStreamStatus>;
  delete?(streamId: string): Promise<void>;
}

export const DEFAULT_RESUMABLE_TTL_MS = 60 * 60 * 1000;
export const DEFAULT_RESUMABLE_LIMITS = {
  // 单用户场景；stream 数按线程数上限控制，TTL 由 store 周期清理。
  // maxEntriesPerStream 不能太小：UI 流按 token 分 chunk，长回答很容易超过 2000。
  maxStreams: 32,
  maxEntriesPerStream: 50_000,
  maxChunkBytes: 1024 * 1024,
  gcIntervalMs: 60_000,
} as const;

export function createMemoryResumableStreams(
  options: InMemoryResumableStreamStoreOptions = {},
): ResumableStreamsPort {
  const store = createInMemoryResumableStreamStore({
    defaultTtlMs: options.defaultTtlMs ?? DEFAULT_RESUMABLE_TTL_MS,
    maxStreams: options.maxStreams ?? DEFAULT_RESUMABLE_LIMITS.maxStreams,
    maxEntriesPerStream: options.maxEntriesPerStream ?? DEFAULT_RESUMABLE_LIMITS.maxEntriesPerStream,
    maxChunkBytes: options.maxChunkBytes ?? DEFAULT_RESUMABLE_LIMITS.maxChunkBytes,
    gcIntervalMs: options.gcIntervalMs ?? DEFAULT_RESUMABLE_LIMITS.gcIntervalMs,
  });
  return createResumableStreamContext({ store, ttlMs: options.defaultTtlMs ?? DEFAULT_RESUMABLE_TTL_MS });
}

let defaultPort: ResumableStreamsPort = createMemoryResumableStreams();

/** 进程级默认 port；测试/部署可替换（如 Redis store）。 */
export function configureResumableStreams(port: ResumableStreamsPort): void {
  defaultPort = port;
}

export function getResumableStreams(): ResumableStreamsPort {
  return defaultPort;
}

/**
 * 字节级可续传包装：响应体经 port（producer 与消费解耦——
 * 切走/断开期间 run 照常跑完落库），响应头带 x-resumable-stream-id。
 */
export async function wrapResumable(
  streamId: string,
  httpResponse: Response,
  port: ResumableStreamsPort = defaultPort,
): Promise<Response> {
  const consumer = await port.run(streamId, () => {
    if (!httpResponse.body) throw statusError(500, '流创建失败');
    return httpResponse.body as ReadableStream<Uint8Array>;
  });
  const headers = new Headers(httpResponse.headers);
  headers.set(RESUMABLE_STREAM_ID_HEADER, streamId);
  return new Response(consumer, { status: httpResponse.status, headers });
}

/** 续传指定流（不存在返回 null；路由层按状态决定 replay 或 204）。 */
export function resumeStream(
  streamId: string,
  port: ResumableStreamsPort = defaultPort,
): Promise<ReadableStream<Uint8Array> | null> {
  return port.resume(streamId);
}

export type ResumableStatus = ResumableStreamStatus;

/**
 * 流状态：streaming 才需要 replay；done/error/missing 时历史以 agent_messages 为准。
 * 完成态再重放会重复发送数 MB 字节流，且可能在已落库的最终消息之外再造一条同 id 消息。
 */
export function resumeStatus(
  streamId: string,
  port: ResumableStreamsPort = defaultPort,
): Promise<ResumableStatus> {
  return port.status(streamId) as Promise<ResumableStatus>;
}

export type { ResumableStreamContext };

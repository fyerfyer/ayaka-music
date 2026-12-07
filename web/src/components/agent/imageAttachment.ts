/**
 * Agent 图片附件适配器：把剪贴板/文件选择得到的图片压缩成适合视觉模型与 SQLite 历史存储的
 * data URL。assistant-ui 的 ComposerInput 已内置粘贴文件处理（addAttachmentOnPaste），
 * 这里只负责类型/大小校验与压缩；发送时仍按 UIMessage image part 传递，不做 OCR。
 */
import type { AttachmentAdapter, CompleteAttachment, PendingAttachment } from '@assistant-ui/react';

const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
/** 压缩前允许的原始文件上限；超过直接拒绝，避免浏览器解码超大图。 */
const MAX_INPUT_BYTES = 20 * 1024 * 1024;
/** 压缩后的单图上限；DeepSeek 单图上限远高于此，限制主要是为了历史落库与请求体。 */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_EDGE = 2048;

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `img-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  // 某些粘贴来源的 File.type 为空，用扩展名兜底；实际格式由浏览器/模型按内容识别。
  return /\.(png|jpe?g|webp|gif)$/i.test(file.name);
}

function canvasToDataUrl(canvas: HTMLCanvasElement, type: string, quality?: number): string {
  return canvas.toDataURL(type, quality);
}

function dataUrlByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return dataUrl.length;
  const base64 = dataUrl.slice(comma + 1);
  return Math.floor((base64.length * 3) / 4);
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      // 某些浏览器不支持 GIF/HEIC 等格式的 createImageBitmap，回退到 <img>。
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = url;
    });
  } finally {
    // <img> 已拿到解码后的位图，URL 可以立即释放。
    URL.revokeObjectURL(url);
  }
}

function bitmapSize(bitmap: ImageBitmap | HTMLImageElement): { width: number; height: number } {
  return {
    width: 'naturalWidth' in bitmap ? bitmap.naturalWidth : bitmap.width,
    height: 'naturalHeight' in bitmap ? bitmap.naturalHeight : bitmap.height,
  };
}

async function compressImage(file: File): Promise<{ dataUrl: string; filename: string }> {
  const bitmap = await loadBitmap(file);
  const { width, height } = bitmapSize(bitmap);
  if (width <= 0 || height <= 0) throw new Error('图片尺寸无效');
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 canvas，无法压缩图片');
  // JPEG 没有透明通道；统一铺白底，避免透明截图变黑。
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(bitmap as CanvasImageSource, 0, 0, targetWidth, targetHeight);
  if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close();

  let dataUrl = canvasToDataUrl(canvas, 'image/webp', 0.9);
  if (!dataUrl.startsWith('data:image/webp')) {
    // Safari/旧 Chromium 不支持 canvas webp 时回退 JPEG。
    dataUrl = canvasToDataUrl(canvas, 'image/jpeg', 0.9);
  }
  // 截图文字多时 webp 0.9 通常已足够；仍超限则逐步降质量。
  for (const quality of [0.8, 0.7, 0.6]) {
    if (dataUrlByteLength(dataUrl) <= MAX_OUTPUT_BYTES) break;
    dataUrl = canvasToDataUrl(canvas, 'image/jpeg', quality);
  }
  if (dataUrlByteLength(dataUrl) > MAX_OUTPUT_BYTES) {
    throw new Error('图片压缩后仍超过 4MB，请裁剪或换一张图');
  }
  const ext = dataUrl.startsWith('data:image/webp') ? 'webp' : 'jpg';
  const filename = file.name.replace(/\.[^.]+$/, '') || 'image';
  return { dataUrl, filename: `${filename}.${ext}` };
}

export class MusicImageAttachmentAdapter implements AttachmentAdapter {
  public accept = ACCEPT;

  public async add(state: { file: File }): Promise<PendingAttachment> {
    const { file } = state;
    if (!isImageFile(file)) {
      throw new Error('只支持 PNG / JPEG / WebP / GIF 图片');
    }
    if (file.size > MAX_INPUT_BYTES) {
      throw new Error('图片超过 20MB，请先压缩后再发送');
    }
    return {
      id: newId(),
      type: 'image',
      name: file.name || 'image',
      contentType: file.type || 'image/*',
      file,
      status: { type: 'requires-action', reason: 'composer-send' },
    };
  }

  public async send(
    attachment: PendingAttachment,
    options?: { signal?: AbortSignal },
  ): Promise<CompleteAttachment> {
    if (options?.signal?.aborted) throw new Error('图片处理已取消');
    const file = attachment.file;
    if (!file) throw new Error('附件缺少原始图片文件');
    const { dataUrl, filename } = await compressImage(file);
    return {
      ...attachment,
      name: filename,
      contentType: dataUrl.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg',
      status: { type: 'complete' },
      content: [{ type: 'image', image: dataUrl, filename }],
    };
  }

  public async remove(): Promise<void> {
    // 压缩在 send 阶段完成，pending 附件没有需要释放的服务端资源。
  }
}

export const musicImageAttachmentAdapter = new MusicImageAttachmentAdapter();

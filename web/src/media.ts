import { attachmentLimit, DiaryError, mediaIdPattern } from './domain';
import type { Attachment } from './domain';
import type { Repository } from './repository';

const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_EDGE = 2560;
const JPEG_QUALITY = 0.86;

const newId = () => `photo-${crypto.randomUUID()}`;

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close?: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch { /* fall back to an image element */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('decode'));
      element.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function normalizeFile(file: File): Promise<{ blob: Blob; width: number; height: number }> {
  if (!file || !/^image\/(jpeg|png|webp)$/i.test(file.type)) throw new DiaryError('INVALID_IMAGE', '只支持 JPG、PNG 或 WebP 图片。');
  if (!file.size || file.size > MAX_SOURCE_BYTES) throw new DiaryError('MEDIA_TOO_LARGE', '单张图片不能超过 20 MB。');
  let decoded;
  try { decoded = await decode(file); }
  catch { throw new DiaryError('INVALID_IMAGE', '无法读取这张图片，请换一张或先在相册中转换格式。'); }
  try {
    if (!decoded.width || !decoded.height) throw new DiaryError('INVALID_IMAGE', '图片尺寸不正确。');
    const scale = Math.min(1, MAX_EDGE / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new DiaryError('INVALID_IMAGE', '当前浏览器无法处理图片。');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height);
    context.drawImage(decoded.source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    if (!blob) throw new DiaryError('MEDIA_STORAGE', '图片压缩失败，请换一张图片重试。');
    return { blob, width, height };
  } finally { decoded.close?.(); }
}

export class MediaStore {
  private urls = new Map<string, string>();
  private repository: Repository;
  private api: { uploadMedia(id: string, blob: Blob): Promise<Attachment>; mediaBlob(id: string, variant: 'main' | 'thumb'): Promise<Blob> };

  constructor(repository: Repository, api: { uploadMedia(id: string, blob: Blob): Promise<Attachment>; mediaBlob(id: string, variant: 'main' | 'thumb'): Promise<Blob> }) {
    this.repository = repository;
    this.api = api;
  }

  private key(id: string, variant: 'main' | 'thumb') { return `${id}:${variant}`; }

  async addFiles(files: File[], remaining = attachmentLimit): Promise<Attachment[]> {
    if (files.length > remaining) throw new DiaryError('TOO_MANY_IMAGES', `每篇记录最多添加 ${attachmentLimit} 张图片。`);
    const added: Attachment[] = [];
    for (const file of files) {
      const normalized = await normalizeFile(file);
      const id = newId();
      if (!mediaIdPattern.test(id)) throw new DiaryError('INVALID_ATTACHMENT', '无法生成图片标识，请重试。');
      await this.repository.putMedia?.(this.key(id, 'main'), { blob: normalized.blob, uploaded: false, mime: 'image/jpeg' });
      added.push({ id, width: normalized.width, height: normalized.height });
    }
    return added;
  }

  async markPending(ids: string[]): Promise<void> {
    for (const id of ids) {
      const record = await this.repository.getMedia?.(this.key(id, 'main'));
      if (record && record.uploaded) await this.repository.putMedia?.(this.key(id, 'main'), { ...record, uploaded: false });
    }
  }

  async ensureUploaded(attachments: Attachment[] = []): Promise<void> {
    for (const attachment of attachments) {
      const record = await this.repository.getMedia?.(this.key(attachment.id, 'main'));
      if (!record || record.uploaded) continue;
      await this.api.uploadMedia(attachment.id, record.blob);
      await this.repository.putMedia?.(this.key(attachment.id, 'main'), { ...record, uploaded: true });
    }
  }

  async ensureDisplay(attachments: Attachment[] = [], variant: 'main' | 'thumb' = 'thumb'): Promise<void> {
    for (const attachment of attachments) {
      if (this.urls.has(this.key(attachment.id, variant))) continue;
      const main = await this.repository.getMedia?.(this.key(attachment.id, 'main'));
      let blob: Blob | null = null;
      if (variant === 'main' && main) blob = main.blob;
      else if (variant === 'thumb') {
        const cached = await this.repository.getMedia?.(this.key(attachment.id, 'thumb'));
        blob = cached?.blob || (main ? main.blob : null);
      }
      if (!blob) {
        const downloaded = await this.api.mediaBlob(attachment.id, variant);
        await this.repository.putMedia?.(this.key(attachment.id, variant), { blob: downloaded, uploaded: true, mime: downloaded.type || 'image/jpeg' });
        blob = downloaded;
      }
      this.urls.set(this.key(attachment.id, variant), URL.createObjectURL(blob));
    }
  }

  urlFor(attachments: Attachment[] = [], variant: 'main' | 'thumb' = 'thumb'): string[] {
    return attachments.map(attachment => this.urls.get(this.key(attachment.id, variant)) || '');
  }

  async mainBlob(id: string): Promise<Blob> {
    const main = await this.repository.getMedia?.(this.key(id, 'main'));
    if (main) return main.blob;
    const blob = await this.api.mediaBlob(id, 'main');
    await this.repository.putMedia?.(this.key(id, 'main'), { blob, uploaded: true, mime: blob.type || 'image/jpeg' });
    return blob;
  }

  async importBlob(id: string, blob: Blob): Promise<void> {
    if (!mediaIdPattern.test(id)) throw new DiaryError('INVALID_ATTACHMENT', '备份中的图片标识不正确。');
    const existing = await this.repository.getMedia?.(this.key(id, 'main'));
    if (existing) return;
    await this.repository.putMedia?.(this.key(id, 'main'), { blob, uploaded: false, mime: blob.type || 'image/jpeg' });
  }

  dispose() {
    this.urls.forEach(url => URL.revokeObjectURL(url));
    this.urls.clear();
  }
}

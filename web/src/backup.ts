import { strToU8, unzipSync, zipSync } from 'fflate';
import { DiaryError } from './domain';
import type { Entry } from './domain';
import type { MediaStore } from './media';
import type { DiaryStore } from './store';
import type { GoalStore } from './goal-store';

const decoder = new TextDecoder('utf-8', { fatal: true });

function imageMime(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  throw new DiaryError('INVALID_BACKUP', '备份中的图片格式不正确。现有记录没有变化。');
}

function combined(entrySummary: { imported: number; skipped: number }, goalSummary: { imported: number; skipped: number }) {
  return { imported: entrySummary.imported + goalSummary.imported, skipped: entrySummary.skipped + goalSummary.skipped };
}

async function importGoals(goalStore: GoalStore | null, text: string) {
  if (!goalStore) return { imported: 0, skipped: 0, addedIds: [] as string[] };
  return goalStore.importBackup(text);
}

async function importText(text: string, store: DiaryStore, goalStore: GoalStore | null) {
  store.validateBackup(text);
  if (goalStore) goalStore.validateBackup(text);
  const goalSummary = await importGoals(goalStore, text);
  try {
    const entrySummary = await store.importBackup(text);
    return combined(entrySummary, goalSummary);
  } catch (failure) {
    if (goalStore) await goalStore.removeRecords(goalSummary.addedIds);
    throw failure;
  }
}

export async function exportArchive(store: DiaryStore, media: MediaStore, goalStore: GoalStore | null = null): Promise<Blob> {
  const text = await store.exportBackup();
  const parsed = JSON.parse(text) as { entries: Entry[]; goals?: unknown; goalReviews?: unknown };
  if (goalStore) Object.assign(parsed, await goalStore.exportBackup());
  const files: Record<string, Uint8Array> = { 'backup.json': strToU8(JSON.stringify(parsed, null, 2)) };
  for (const entry of parsed.entries) {
    for (const attachment of entry.attachments || []) {
      let blob: Blob;
      try { blob = await media.mainBlob(attachment.id); }
      catch { throw new DiaryError('BACKUP_IMAGE_MISSING', '有图片尚未下载完整，请联网后重试导出。现有记录没有变化。'); }
      if (!blob.size || blob.size > 8 * 1024 * 1024) throw new DiaryError('BACKUP_IMAGE_MISSING', '有图片暂时无法写入备份，请稍后重试。');
      files[`images/${attachment.id}`] = new Uint8Array(await blob.arrayBuffer());
    }
  }
  return new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' });
}

export async function importArchive(file: Blob, store: DiaryStore, media: MediaStore, goalStore: GoalStore | null = null): Promise<{ imported: number; skipped: number }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) throw new DiaryError('INVALID_BACKUP', '备份文件为空。现有记录没有变化。');
  const zipped = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!zipped) {
    if (bytes.length > 55 * 1024 * 1024) throw new DiaryError('INVALID_BACKUP', '备份文件过大，现有记录没有变化。');
    let text: string;
    try { text = decoder.decode(bytes); } catch { throw new DiaryError('INVALID_BACKUP', '请选择有效的一万字日记备份。现有记录没有变化。'); }
    return importText(text, store, goalStore);
  }
  let files: Record<string, Uint8Array>;
  let expanded = 0;
  try {
    files = unzipSync(bytes, { filter: file => {
      expanded += file.originalSize;
      return expanded <= 310 * 1024 * 1024 && (file.name === 'backup.json' || /^images\/[A-Za-z0-9_-]{16,80}$/.test(file.name));
    } });
  } catch { throw new DiaryError('INVALID_BACKUP', '备份压缩包已损坏或过大，现有记录没有变化。'); }
  if (!files['backup.json']) throw new DiaryError('INVALID_BACKUP', '备份中缺少记录文件，现有记录没有变化。');
  let text: string;
  try { text = decoder.decode(files['backup.json']); }
  catch { throw new DiaryError('INVALID_BACKUP', '备份文字无法读取，现有记录没有变化。'); }
  const entries = store.validateBackup(text);
  if (goalStore) goalStore.validateBackup(text);
  const images: { id: string; data: Uint8Array; mime: string }[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    for (const attachment of entry.attachments) {
      if (seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      const data = files[`images/${attachment.id}`];
      if (!data || !data.length || data.length > 8 * 1024 * 1024) throw new DiaryError('INVALID_BACKUP', '备份缺少图片或图片已损坏，现有记录没有变化。');
      images.push({ id: attachment.id, data, mime: imageMime(data) });
    }
  }
  for (const image of images) {
    const copy = new Uint8Array(image.data.byteLength); copy.set(image.data);
    await media.importBlob(image.id, new Blob([copy.buffer], { type: image.mime }));
  }
  const goalSummary = await importGoals(goalStore, text);
  try {
    const entrySummary = await store.importBackup(text);
    return combined(entrySummary, goalSummary);
  } catch (failure) {
    if (goalStore) await goalStore.removeRecords(goalSummary.addedIds);
    throw failure;
  }
}

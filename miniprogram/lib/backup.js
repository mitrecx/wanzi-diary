const { DiaryError } = require('./diary-store');
const { zip, unzip, utf8Encode, utf8Decode } = require('./zip');

function bytesOf(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new DiaryError('INVALID_BACKUP', '备份文件无法读取。');
}

async function exportArchive(store, media) {
  const text = store.exportBackup();
  const entries = store.listEntries();
  const files = { 'backup.json': utf8Encode(text) };
  for (const entry of entries) {
    for (const attachment of entry.attachments || []) {
      await media.ensureDisplay([attachment], 'main');
      const raw = media.readBytes(attachment.id);
      const bytes = raw ? bytesOf(raw) : new Uint8Array(0);
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new DiaryError('BACKUP_IMAGE_MISSING', '有图片尚未下载完整，请联网后重试导出。现有记录没有变化。');
      files[`images/${attachment.id}`] = bytes;
    }
  }
  return zip(files);
}

function importArchive(input, store, media) {
  if (typeof input === 'string') return store.importBackup(input);
  const bytes = bytesOf(input);
  if (!bytes.length) throw new DiaryError('INVALID_BACKUP', '备份文件为空。现有记录没有变化。');
  if (!(bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    if (bytes.length > 55 * 1024 * 1024) throw new DiaryError('INVALID_BACKUP', '备份文件过大，现有记录没有变化。');
    let text;
    try { text = utf8Decode(bytes); } catch (error) { throw new DiaryError('INVALID_BACKUP', '这不是有效的一万字日记备份文件，现有记录没有变化。'); }
    return store.importBackup(text);
  }
  let files;
  try { files = unzip(bytes); }
  catch (error) { throw new DiaryError('INVALID_BACKUP', '备份压缩包已损坏，现有记录没有变化。'); }
  if (!files['backup.json']) throw new DiaryError('INVALID_BACKUP', '备份中缺少记录文件，现有记录没有变化。');
  let text;
  try { text = utf8Decode(files['backup.json']); }
  catch (error) { throw new DiaryError('INVALID_BACKUP', '备份文字无法读取，现有记录没有变化。'); }
  const entries = store.validateBackup(text);
  const images = [];
  const seen = new Set();
  for (const entry of entries) {
    for (const attachment of entry.attachments || []) {
      if (seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      const data = files[`images/${attachment.id}`];
      if (!data || !data.length || data.length > 8 * 1024 * 1024) throw new DiaryError('INVALID_BACKUP', '备份缺少图片或图片已损坏，现有记录没有变化。');
      images.push({ attachment, data });
    }
  }
  images.forEach(image => media.importLocal(image.attachment.id, image.data, image.attachment.width, image.attachment.height));
  return store.importBackup(text);
}

module.exports = { exportArchive, importArchive };

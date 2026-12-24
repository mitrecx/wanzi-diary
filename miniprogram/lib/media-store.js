const { DiaryError, MEDIA_ID } = require('./diary-store');

const RECORD_PREFIX = 'wanzi:v1:media:';
const REMOTE_PREFIX = 'wanzi:v1:media-remote:';

function createId() {
  const random = () => Math.random().toString(36).slice(2, 10);
  return `photo-${Date.now().toString(36)}-${random()}${random()}-${random()}`;
}

function bytesOf(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(0);
}

function inferBytes(value) {
  const bytes = bytesOf(value);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return '';
}

function arrayBufferOf(value) {
  const bytes = bytesOf(value);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function inferType(path) {
  const value = String(path || '').toLowerCase();
  if (value.endsWith('.png')) return 'image/png';
  if (value.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function createMediaStore({ platform, storage, api, root, createId: makeId = createId, now = () => new Date() }) {
  const fs = platform.getFileSystemManager();
  const base = root || `${platform.env.USER_DATA_PATH}/wanzi-media`;

  function safeId(id) {
    if (typeof id !== 'string' || !MEDIA_ID.test(id)) throw new DiaryError('INVALID_ATTACHMENT', '图片标识不正确。');
    return id;
  }

  function filePath(id, suffix = '') {
    return `${base}/${safeId(id)}${suffix}.jpg`;
  }

  function exists(path) {
    try { fs.accessSync(path); return true; } catch (error) { return false; }
  }

  function readRecord(id) {
    try {
      const value = storage.get(RECORD_PREFIX + id);
      return value && typeof value === 'object' ? value : null;
    } catch (error) { return null; }
  }

  function writeRecord(id, value) {
    try { storage.set(RECORD_PREFIX + id, value); }
    catch (error) { throw new DiaryError('STORAGE_FULL', '图片信息暂时无法保存，请检查本机空间后重试。'); }
  }

  function ensureDir() {
    try { fs.mkdirSync(base, true); } catch (error) {}
  }

  function copy(source, target) {
    ensureDir();
    try { fs.copyFileSync(source, target); }
    catch (error) { throw new DiaryError('MEDIA_STORAGE', '图片保存失败，请检查本机空间后重试。'); }
  }

  function compress(source) {
    return new Promise(resolve => {
      if (!platform.compressImage) { resolve(source); return; }
      platform.compressImage({
        src: source, quality: 82,
        success: result => resolve(result.tempFilePath || source),
        fail: () => resolve(source)
      });
    });
  }

  function imageInfo(source) {
    return new Promise((resolve, reject) => {
      if (!platform.getImageInfo) { reject(new DiaryError('INVALID_IMAGE', '无法读取图片尺寸。')); return; }
      platform.getImageInfo({
        src: source,
        success: result => resolve({ width: result.width, height: result.height }),
        fail: () => reject(new DiaryError('INVALID_IMAGE', '无法读取图片，请重新选择。'))
      });
    });
  }

  async function addFromTemp(file, remaining = 9) {
    if (!file || !file.tempFilePath) throw new DiaryError('INVALID_IMAGE', '没有选择有效图片。');
    if (remaining <= 0) throw new DiaryError('TOO_MANY_IMAGES', '每篇记录最多添加 9 张图片。');
    const source = await compress(file.tempFilePath);
    const dimensions = file.width > 0 && file.height > 0 ? { width: file.width, height: file.height } : await imageInfo(source);
    const id = safeId(makeId());
    const target = filePath(id);
    copy(source, target);
    writeRecord(id, { id, width: dimensions.width, height: dimensions.height, mime: inferType(source), uploaded: false, local: true, createdAt: now().toISOString() });
    return { id, width: dimensions.width, height: dimensions.height };
  }

  async function ensureUploaded(attachments = []) {
    for (const attachment of attachments) {
      const id = safeId(attachment.id);
      const record = readRecord(id);
      if (!record || record.uploaded) continue;
      if (!api.uploadMedia) throw new DiaryError('NOT_CONFIGURED', '图片上传服务尚未配置。');
      const path = filePath(id);
      if (!exists(path)) throw new DiaryError('MEDIA_LOCAL_MISSING', '这张图片在本机已丢失，请删除后重新添加。');
      let bytes;
      try { bytes = fs.readFileSync(path); }
      catch (error) { throw new DiaryError('MEDIA_STORAGE', '无法读取本机图片，请稍后重试。'); }
      await api.uploadMedia(id, bytes, record.mime || 'image/jpeg');
      writeRecord(id, { ...record, uploaded: true });
    }
  }

  function markUploaded(id) {
    const record = readRecord(id);
    if (record) writeRecord(id, { ...record, uploaded: true });
  }

  function markPending(id) {
    const record = readRecord(id);
    if (record) writeRecord(id, { ...record, uploaded: false });
  }

  function localPath(id, variant = 'main') {
    safeId(id);
    const record = readRecord(id);
    const direct = filePath(id);
    if (record && exists(direct)) return direct;
    const cached = filePath(id, `-${variant}`);
    if (exists(cached)) return cached;
    return '';
  }

  function pendingDownload(id, variant) {
    const key = `${REMOTE_PREFIX}${id}:${variant}`;
    let pending = pendingDownloads.get(key);
    if (pending) return pending;
    pending = (async () => {
      if (!api.downloadMedia) return '';
      const temp = await api.downloadMedia(id, variant);
      if (!temp) return '';
      const target = filePath(id, `-${variant}`);
      copy(temp, target);
      return target;
    })().catch(() => '').finally(() => pendingDownloads.delete(key));
    pendingDownloads.set(key, pending);
    return pending;
  }

  const pendingDownloads = new Map();

  async function ensureDisplay(attachments = [], variant = 'thumb') {
    let changed = false;
    for (const attachment of attachments) {
      if (localPath(attachment.id, variant)) continue;
      const path = await pendingDownload(attachment.id, variant);
      if (path) changed = true;
    }
    return changed;
  }

  function readBytes(id) {
    const path = localPath(id, 'main');
    if (!path) return null;
    try { return fs.readFileSync(path); } catch (error) { return null; }
  }

  function importLocal(id, bytes, width, height) {
    safeId(id);
    const mime = inferBytes(bytes);
    if (!mime || !Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw new DiaryError('INVALID_BACKUP', '备份中的图片格式不正确。');
    ensureDir();
    try { fs.writeFileSync(filePath(id), arrayBufferOf(bytes)); }
    catch (error) { throw new DiaryError('MEDIA_STORAGE', '图片写入本机失败，请检查存储空间。'); }
    const existing = readRecord(id);
    if (!existing) writeRecord(id, { id, width, height, mime, uploaded: false, local: true, createdAt: now().toISOString() });
    return filePath(id);
  }

  return { addFromTemp, ensureUploaded, markUploaded, markPending, localPath, ensureDisplay, readBytes, importLocal, filePath, root: base };
}

module.exports = { createMediaStore, inferType, inferBytes };

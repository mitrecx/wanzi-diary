const { DiaryError } = require('./diary-store');
const { zip, unzip, utf8Encode, utf8Decode } = require('./zip');

function bytesOf(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new DiaryError('INVALID_BACKUP', '备份文件无法读取。');
}

function combinedSummary(entrySummary, goalSummary) {
  return {
    imported: entrySummary.imported + goalSummary.importedGoals + goalSummary.importedReviews,
    skipped: entrySummary.skipped + goalSummary.skippedGoals + goalSummary.skippedReviews,
  };
}

function emptyGoalSummary() { return { importedGoals: 0, importedReviews: 0, skippedGoals: 0, skippedReviews: 0 }; }

function importGoalData(goalStore, goalData) {
  if (!goalStore) return emptyGoalSummary();
  return goalStore.importData(goalData);
}

function addedGoalIds(summary) { return [...(summary.addedGoalIds || []), ...(summary.addedReviewIds || [])]; }

function importText(text, store, goalStore) {
  store.validateBackup(text);
  const goalData = goalStore ? goalStore.validateBackup(text) : { goals: [], reviews: [] };
  const goalSummary = importGoalData(goalStore, goalData);
  try {
    const entrySummary = store.importBackup(text);
    return combinedSummary(entrySummary, goalSummary);
  } catch (error) {
    if (goalStore) goalStore.removeRecords(addedGoalIds(goalSummary));
    throw error;
  }
}

async function exportArchive(store, media, goalStore = null) {
  const parsed = JSON.parse(store.exportBackup());
  if (goalStore) Object.assign(parsed, goalStore.exportBackup());
  const text = JSON.stringify(parsed, null, 2);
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

function importArchive(input, store, media, goalStore = null) {
  if (typeof input === 'string') return importText(input, store, goalStore);
  const bytes = bytesOf(input);
  if (!bytes.length) throw new DiaryError('INVALID_BACKUP', '备份文件为空。现有记录没有变化。');
  if (!(bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    if (bytes.length > 55 * 1024 * 1024) throw new DiaryError('INVALID_BACKUP', '备份文件过大，现有记录没有变化。');
    let text;
    try { text = utf8Decode(bytes); } catch (error) { throw new DiaryError('INVALID_BACKUP', '这不是有效的一万字日记备份文件，现有记录没有变化。'); }
    return importText(text, store, goalStore);
  }
  let files;
  try { files = unzip(bytes); }
  catch (error) { throw new DiaryError('INVALID_BACKUP', '备份压缩包已损坏，现有记录没有变化。'); }
  if (!files['backup.json']) throw new DiaryError('INVALID_BACKUP', '备份中缺少记录文件，现有记录没有变化。');
  let text;
  try { text = utf8Decode(files['backup.json']); }
  catch (error) { throw new DiaryError('INVALID_BACKUP', '备份文字无法读取，现有记录没有变化。'); }
  const entries = store.validateBackup(text);
  const goalData = goalStore ? goalStore.validateBackup(text) : { goals: [], reviews: [] };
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
  const goalSummary = importGoalData(goalStore, goalData);
  try {
    const entrySummary = store.importBackup(text);
    return combinedSummary(entrySummary, goalSummary);
  } catch (error) {
    if (goalStore) goalStore.removeRecords(addedGoalIds(goalSummary));
    throw error;
  }
}

module.exports = { exportArchive, importArchive };

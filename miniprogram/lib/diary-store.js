const { formatDate, isValidDate, shiftDate, countWords } = require('./calendar');

const RECORD_PREFIX = 'wanzi:v1:record:';
const DRAFT_PREFIX = 'wanzi:v1:draft:';
const MOODS = ['', 'calm', 'happy', 'moved', 'low', 'tired'];
const LIMITS = { diary: 10000, moment: 1000 };

class DiaryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DiaryError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new DiaryError(code, message);
}

function copy(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function validId(value) {
  return typeof value === 'string' && /^(diary:\d{4}-\d{2}-\d{2}|moment-[a-zA-Z0-9_-]{1,90})$/.test(value);
}

function validTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function normalizeInput(input, allowEmpty = false) {
  if (!input || !Object.prototype.hasOwnProperty.call(LIMITS, input.type)) fail('INVALID_TYPE', '请选择日记或片段。');
  if (!isValidDate(input.date)) fail('INVALID_DATE', '请选择有效日期。');
  if (typeof input.content !== 'string') fail('EMPTY_CONTENT', '写一点内容再保存吧。');
  const content = input.content.replace(/\r\n?/g, '\n');
  if (!allowEmpty && !content.trim()) fail('EMPTY_CONTENT', '写一点内容再保存吧。');
  if (Array.from(content).length > LIMITS[input.type]) fail('TOO_LONG', input.type === 'diary' ? '日记最多一万字，请精简后保存。' : '片段最多一千字，请精简后保存。');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (Array.from(title).length > 40) fail('TITLE_TOO_LONG', '标题最多 40 字。');
  const mood = input.mood || '';
  if (!MOODS.includes(mood)) fail('INVALID_MOOD', '请选择一种已有的心情。');
  return { type: input.type, date: input.date, title: input.type === 'diary' ? title : '', content, mood };
}

function validateRecord(record) {
  const normalized = normalizeInput(record);
  if (!validId(record.id) || (record.type === 'diary' && record.id !== `diary:${record.date}`) || (record.type === 'moment' && !record.id.startsWith('moment-'))) fail('INVALID_ID', '记录标识不正确。');
  if (!Number.isInteger(record.revision) || record.revision < 1 || !validTimestamp(record.createdAt) || !validTimestamp(record.updatedAt)) fail('INVALID_RECORD', '记录格式不正确。');
  return { ...normalized, id: record.id, revision: record.revision, createdAt: record.createdAt, updatedAt: record.updatedAt };
}

function createDiaryStore(storage, options = {}) {
  const now = options.now || (() => new Date());
  const createId = options.createId || (() => `moment-${now().getTime().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const today = () => formatDate(now());
  const listeners = new Set();

  function notify() {
    listeners.forEach(listener => { try { listener(); } catch (error) {} });
  }

  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }

  function read(key) {
    try {
      return storage.get(key);
    } catch (error) {
      fail('STORAGE_READ', '暂时无法读取本机记录，请重新打开后重试。');
    }
  }

  function write(key, value) {
    try {
      storage.set(key, copy(value));
    } catch (error) {
      const message = String(error.errMsg || error.message || error);
      fail(/limit|exceed|quota|full/i.test(message) ? 'STORAGE_FULL' : 'STORAGE_WRITE', '本机保存失败，内容仍在编辑框中。请先备份并检查存储空间，再重试。');
    }
  }

  function remove(key) {
    try {
      storage.remove(key);
    } catch (error) {
      fail('STORAGE_WRITE', '删除没有完成，请重试。');
    }
  }

  function getEntry(id) {
    if (!validId(id)) fail('INVALID_ID', '记录标识不正确。');
    const stored = read(RECORD_PREFIX + id);
    if (stored == null) return null;
    try {
      return validateRecord(stored);
    } catch (error) {
      fail('CORRUPT_RECORD', '有一条本机记录无法读取，请先导出备份后再处理。');
    }
  }

  function listEntries() {
    let keys;
    try {
      keys = storage.keys();
    } catch (error) {
      fail('STORAGE_READ', '暂时无法读取本机记录，请重新打开后重试。');
    }
    return keys.filter(key => key.startsWith(RECORD_PREFIX)).map(key => getEntry(key.slice(RECORD_PREFIX.length))).filter(Boolean);
  }

  function saveEntry(input) {
    const normalized = normalizeInput(input);
    let id = normalized.type === 'diary' ? `diary:${normalized.date}` : input.id;
    if (normalized.type === 'diary' && input.id && input.id !== id) fail('INVALID_ID', '编辑时不能更换日记日期。');
    if (!id) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const candidate = createId();
        if (validId(candidate) && !read(RECORD_PREFIX + candidate)) { id = candidate; break; }
      }
    }
    if (!validId(id) || (normalized.type === 'moment' && !id.startsWith('moment-'))) fail('INVALID_ID', '暂时无法创建记录，请重试。');
    const existing = getEntry(id);
    if (!existing && normalized.date > today()) fail('FUTURE_DATE', '还不能记录未来的日期。');
    const revision = input.revision == null ? 0 : input.revision;
    if (!Number.isInteger(revision) || revision < 0 || (existing ? existing.revision !== revision : revision !== 0)) fail('CONFLICT', '这条记录已发生变化，请重新打开后再编辑。');
    if (existing && (existing.type !== normalized.type || existing.date !== normalized.date)) fail('INVALID_DATE', '编辑时不能更换记录日期。');
    const timestamp = now().toISOString();
    const record = { ...normalized, id, revision: revision + 1, createdAt: existing ? existing.createdAt : timestamp, updatedAt: timestamp };
    write(RECORD_PREFIX + id, record);
    notify();
    return copy(record);
  }

  function deleteEntry(id, revision) {
    const existing = getEntry(id);
    if (!existing) fail('NOT_FOUND', '这条记录已不存在。');
    if (existing.revision !== revision) fail('CONFLICT', '这条记录已发生变化，请重新打开后再删除。');
    remove(RECORD_PREFIX + id);
    notify();
  }

  function applyRemote(id, record, expected) {
    const current = getEntry(id);
    if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
    if (record) {
      const validated = validateRecord(record);
      if (validated.id !== id) fail('INVALID_ID', '云端返回的记录标识不正确。');
      write(RECORD_PREFIX + id, { ...validated, revision: current ? current.revision + 1 : 1 });
    } else if (current) remove(RECORD_PREFIX + id);
    return true;
  }

  function listDay(date) {
    if (!isValidDate(date)) fail('INVALID_DATE', '请选择有效日期。');
    const entries = listEntries().filter(entry => entry.date === date);
    return {
      diary: entries.find(entry => entry.type === 'diary') || null,
      moments: entries.filter(entry => entry.type === 'moment').sort((first, second) => first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id))
    };
  }

  function listMonth(month) {
    if (!/^\d{4}-\d{2}$/.test(month) || !isValidDate(`${month}-01`)) fail('INVALID_DATE', '请选择有效月份。');
    const days = {};
    listEntries().filter(entry => entry.date.startsWith(month)).forEach(entry => {
      if (!days[entry.date]) days[entry.date] = { date: entry.date, hasDiary: false, momentCount: 0, wordCount: 0 };
      const summary = days[entry.date];
      if (entry.type === 'diary') summary.hasDiary = true;
      else summary.momentCount += 1;
      summary.wordCount += countWords(entry.content);
    });
    return Object.values(days).sort((first, second) => first.date.localeCompare(second.date));
  }

  function getStats() {
    const entries = listEntries();
    const dates = new Set(entries.map(entry => entry.date));
    let cursor = dates.has(today()) ? today() : shiftDate(today(), -1);
    let streakDays = 0;
    while (dates.has(cursor)) { streakDays += 1; cursor = shiftDate(cursor, -1); }
    return {
      diaryCount: entries.filter(entry => entry.type === 'diary').length,
      momentCount: entries.filter(entry => entry.type === 'moment').length,
      dayCount: dates.size,
      wordCount: entries.reduce((total, entry) => total + countWords(entry.content), 0),
      streakDays
    };
  }

  function draftKey(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9:_-]{1,120}$/.test(id)) fail('INVALID_ID', '草稿标识不正确。');
    return DRAFT_PREFIX + id;
  }

  function saveDraft(id, input) {
    const normalized = normalizeInput(input, true);
    write(draftKey(id), { ...normalized, id: input.id || '', revision: input.revision || 0, updatedAt: now().toISOString() });
  }

  function getDraft(id) {
    const draft = read(draftKey(id));
    if (draft == null) return null;
    try {
      const normalized = normalizeInput(draft, true);
      return { ...normalized, id: draft.id || '', revision: draft.revision || 0, updatedAt: draft.updatedAt };
    } catch (error) {
      return null;
    }
  }

  function clearDraft(id) {
    remove(draftKey(id));
  }

  function exportBackup() {
    return JSON.stringify({ format: 'wanzi-diary', version: 1, exportedAt: now().toISOString(), entries: listEntries().sort((first, second) => first.id.localeCompare(second.id)) }, null, 2);
  }

  function importBackup(text) {
    let entries;
    try {
      if (typeof text !== 'string' || text.length > 10 * 1024 * 1024) throw new Error('size');
      const backup = JSON.parse(text);
      if (!backup || backup.format !== 'wanzi-diary' || backup.version !== 1 || !Array.isArray(backup.entries) || backup.entries.length > 20000) throw new Error('format');
      entries = backup.entries.map(entry => validateRecord(entry));
      if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error('duplicate');
    } catch (error) {
      fail('INVALID_BACKUP', '这不是有效的一万字日记备份文件，现有记录没有变化。');
    }
    const additions = entries.filter(entry => !read(RECORD_PREFIX + entry.id));
    const written = [];
    try {
      additions.forEach(entry => { write(RECORD_PREFIX + entry.id, entry); written.push(entry.id); });
    } catch (error) {
      let rollbackFailed = false;
      written.reverse().forEach(id => { try { remove(RECORD_PREFIX + id); } catch (rollbackError) { rollbackFailed = true; } });
      if (rollbackFailed) fail('IMPORT_PARTIAL', '恢复被中断，部分新记录可能已保存。原有记录未被覆盖，请先核对日历再重试。');
      throw error;
    }
    if (written.length) notify();
    return { imported: written.length, skipped: entries.length - additions.length };
  }

  function getCapacity() {
    try {
      const info = storage.info();
      return { usedKB: info.currentSize, limitKB: info.limitSize, percent: Math.min(100, Math.round(info.currentSize / info.limitSize * 100)) };
    } catch (error) {
      return null;
    }
  }

  return { saveEntry, getEntry, deleteEntry, listEntries, listDay, listMonth, getStats, saveDraft, getDraft, clearDraft, exportBackup, importBackup, getCapacity, applyRemote, subscribe };
}

module.exports = { createDiaryStore, DiaryError, LIMITS, MOODS, validateRecord };

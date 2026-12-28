const { formatDate, isValidDate, shiftDate } = require('./calendar');
const { DiaryError } = require('./diary-store');

const GOAL_PREFIX = 'wanzi:v1:goal:';
const REVIEW_PREFIX = 'wanzi:v1:goal-review:';
const GOAL_ID = /^goal-[a-zA-Z0-9_-]{1,90}$/;
const REVIEW_ID = /^review-[a-zA-Z0-9_-]{1,90}$/;
const TITLE_LIMIT = 40;
const DAY_COUNT_LIMIT = 3650;
const REVIEW_LIMIT = 1000;
const STATUSES = ['active', 'completed', 'abandoned'];

function fail(code, message) {
  throw new DiaryError(code, message);
}

function copy(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function validGoalId(value) {
  return typeof value === 'string' && GOAL_ID.test(value);
}

function validReviewId(value) {
  return typeof value === 'string' && REVIEW_ID.test(value);
}

function validTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function normalizedTitle(value) {
  if (typeof value !== 'string') fail('INVALID_TITLE', '请填写目标标题。');
  const title = value.trim();
  if (!title) fail('EMPTY_TITLE', '请填写目标标题。');
  if (Array.from(title).length > TITLE_LIMIT) fail('TITLE_TOO_LONG', '目标标题最多 40 字。');
  return title;
}

function normalizedDeadline(value) {
  if (!isValidDate(value)) fail('INVALID_DEADLINE', '请选择有效的截止日期。');
  return value;
}

function normalizedReview(value) {
  if (typeof value !== 'string') fail('EMPTY_REVIEW', '写一点复盘内容再保存。');
  const content = value.replace(/\r\n?/g, '\n');
  if (!content.trim()) fail('EMPTY_REVIEW', '写一点复盘内容再保存。');
  if (Array.from(content).length > REVIEW_LIMIT) fail('REVIEW_TOO_LONG', '复盘记录最多一千字，请精简后保存。');
  return content;
}

function validateGoal(record) {
  if (!record || typeof record !== 'object' || !validGoalId(record.id)) fail('INVALID_GOAL', '目标格式不正确。');
  const title = normalizedTitle(record.title);
  const deadline = normalizedDeadline(record.deadline);
  if (!STATUSES.includes(record.status)) fail('INVALID_GOAL', '目标状态不正确。');
  if (record.status === 'active' ? record.endedAt !== null : !validTimestamp(record.endedAt)) fail('INVALID_GOAL', '目标状态不正确。');
  if (!Number.isInteger(record.revision) || record.revision < 1 || !validTimestamp(record.createdAt) || !validTimestamp(record.updatedAt)) fail('INVALID_GOAL', '目标格式不正确。');
  return { id: record.id, title, deadline, status: record.status, endedAt: record.endedAt, revision: record.revision, createdAt: record.createdAt, updatedAt: record.updatedAt };
}

function validateReview(record) {
  if (!record || typeof record !== 'object' || !validReviewId(record.id) || !validGoalId(record.goalId)) fail('INVALID_REVIEW', '复盘记录格式不正确。');
  const content = normalizedReview(record.content);
  if (!isValidDate(record.date)) fail('INVALID_REVIEW', '复盘日期不正确。');
  if (!Number.isInteger(record.revision) || record.revision < 1 || !validTimestamp(record.createdAt) || !validTimestamp(record.updatedAt)) fail('INVALID_REVIEW', '复盘记录格式不正确。');
  return { id: record.id, goalId: record.goalId, date: record.date, content, revision: record.revision, createdAt: record.createdAt, updatedAt: record.updatedAt };
}

function remainingDays(deadline, today) {
  const [year, month, day] = deadline.split('-').map(Number);
  const [currentYear, currentMonth, currentDay] = today.split('-').map(Number);
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(currentYear, currentMonth - 1, currentDay)) / 86400000);
}

function statusLabel(status) {
  if (status === 'completed') return '已完成';
  if (status === 'abandoned') return '已放弃';
  return '进行中';
}

function parseDayCount(value) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) return null;
  const days = Number(text);
  return Number.isSafeInteger(days) && days >= 0 && days <= DAY_COUNT_LIMIT ? days : null;
}

function deadlineFromDays(days, today = formatDate(new Date())) {
  return shiftDate(today, days);
}

function pad2(value) { return String(value).padStart(2, '0'); }

function formatEndedTime(value) {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function endedLabel(goal) {
  if (!goal || !goal.endedAt) return '';
  const time = formatEndedTime(goal.endedAt);
  if (!time) return '';
  if (goal.status === 'completed') return `完成于 ${time}`;
  if (goal.status === 'abandoned') return `放弃于 ${time}`;
  return '';
}

function countdownLabel(goal, today = formatDate(new Date())) {
  if (goal.status === 'completed') return '已完成';
  if (goal.status === 'abandoned') return '已放弃';
  const days = remainingDays(goal.deadline, today);
  if (days > 0) return `剩余 ${days} 天`;
  if (days === 0) return '今天截止';
  return `已过期 ${Math.abs(days)} 天`;
}

function presentActiveGoals(goals, today = formatDate(new Date())) {
  return (goals || [])
    .filter(goal => goal && goal.status === 'active')
    .sort((first, second) => first.deadline.localeCompare(second.deadline) || first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id))
    .map(goal => ({
      id: goal.id,
      title: goal.title,
      deadline: goal.deadline,
      countdown: countdownLabel(goal, today),
      overdue: goal.deadline < today,
    }));
}

function localDateOf(value) {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return formatDate(date);
}

const EVENT_ORDER = { created: 0, deadline: 1, ended: 2 };

function goalCalendarEvents(goals = []) {
  const events = [];
  goals.forEach(goal => {
    if (!goal || !goal.id) return;
    const createdDate = localDateOf(goal.createdAt);
    if (createdDate) events.push({ key: `${goal.id}:created`, goalId: goal.id, title: goal.title, date: createdDate, kind: 'created', status: goal.status, deadline: goal.deadline, endedAt: null });
    if (goal.status === 'active') events.push({ key: `${goal.id}:deadline`, goalId: goal.id, title: goal.title, date: goal.deadline, kind: 'deadline', status: goal.status, deadline: goal.deadline, endedAt: null });
    const endedDate = localDateOf(goal.endedAt);
    if (endedDate) events.push({ key: `${goal.id}:ended`, goalId: goal.id, title: goal.title, date: endedDate, kind: 'ended', status: goal.status, deadline: goal.deadline, endedAt: goal.endedAt });
  });
  return events.sort((first, second) => first.date.localeCompare(second.date) || EVENT_ORDER[first.kind] - EVENT_ORDER[second.kind] || first.deadline.localeCompare(second.deadline) || first.goalId.localeCompare(second.goalId));
}

function presentGoalEvent(event, today = formatDate(new Date())) {
  if (event.kind === 'created') return { ...event, tag: '开始', meta: `截止 ${event.deadline}` };
  if (event.kind === 'deadline') return { ...event, tag: '截止', meta: countdownLabel({ status: 'active', deadline: event.deadline }, today) };
  return { ...event, tag: statusLabel(event.status), meta: formatEndedTime(event.endedAt).slice(11) };
}

function goalEventsOnDate(goals = [], date, today = formatDate(new Date())) {
  return goalCalendarEvents(goals).filter(event => event.date === date).map(event => presentGoalEvent(event, today));
}

function createGoalStore(storage, options = {}) {
  const now = options.now || (() => new Date());
  const createId = options.createId || (() => `goal-${now().getTime().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const createReviewId = options.createReviewId || (() => `review-${now().getTime().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const today = () => formatDate(now());
  const listeners = new Set();

  function notify() {
    listeners.forEach(listener => { try { listener(); } catch (error) {} });
  }

  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }

  function read(key) {
    try { return storage.get(key); }
    catch (error) { fail('STORAGE_READ', '暂时无法读取目标，请重新打开后重试。'); }
  }

  function write(key, value) {
    try { storage.set(key, copy(value)); }
    catch (error) {
      const message = String(error.errMsg || error.message || error);
      fail(/limit|exceed|quota|full/i.test(message) ? 'STORAGE_FULL' : 'STORAGE_WRITE', '保存失败，内容仍在编辑框中。请检查本机存储空间后重试。');
    }
  }

  function remove(key) {
    try { storage.remove(key); }
    catch (error) { fail('STORAGE_WRITE', '删除没有完成，请重试。'); }
  }

  function keys() {
    try { return storage.keys(); }
    catch (error) { fail('STORAGE_READ', '暂时无法读取目标，请重新打开后重试。'); }
  }

  function getGoal(id) {
    if (!validGoalId(id)) fail('INVALID_ID', '目标标识不正确。');
    const stored = read(GOAL_PREFIX + id);
    if (stored == null) return null;
    try { return validateGoal(stored); }
    catch (error) { fail('CORRUPT_GOAL', '有一个目标无法读取，请先导出备份后再处理。'); }
  }

  function getReview(id) {
    if (!validReviewId(id)) fail('INVALID_ID', '复盘记录标识不正确。');
    const stored = read(REVIEW_PREFIX + id);
    if (stored == null) return null;
    try { return validateReview(stored); }
    catch (error) { fail('CORRUPT_REVIEW', '有一条复盘记录无法读取，请先导出备份后再处理。'); }
  }

  function listGoals() {
    return keys().filter(key => key.startsWith(GOAL_PREFIX)).map(key => getGoal(key.slice(GOAL_PREFIX.length))).filter(Boolean);
  }

  function listReviews(goalId) {
    if (goalId !== undefined && !validGoalId(goalId)) fail('INVALID_ID', '目标标识不正确。');
    return keys().filter(key => key.startsWith(REVIEW_PREFIX)).map(key => getReview(key.slice(REVIEW_PREFIX.length))).filter(Boolean).filter(review => goalId === undefined || review.goalId === goalId).sort((first, second) => second.date.localeCompare(first.date) || second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
  }

  function createGoal(input) {
    const title = normalizedTitle(input && input.title);
    const deadline = normalizedDeadline(input && input.deadline);
    if (deadline < today()) fail('PAST_DEADLINE', '截止日期不能早于今天。');
    let id;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = createId();
      if (validGoalId(candidate) && !read(GOAL_PREFIX + candidate)) { id = candidate; break; }
    }
    if (!id) fail('INVALID_ID', '暂时无法创建目标，请重试。');
    const stamp = now().toISOString();
    const record = { id, title, deadline, status: 'active', endedAt: null, revision: 1, createdAt: stamp, updatedAt: stamp };
    write(GOAL_PREFIX + id, record);
    notify();
    return copy(record);
  }

  function updateGoal(id, input, expectedRevision) {
    const existing = getGoal(id);
    if (!existing) fail('NOT_FOUND', '这个目标已不存在。');
    if (existing.revision !== expectedRevision) fail('CONFLICT', '这个目标已发生变化，请刷新后再编辑。');
    if (existing.status !== 'active') fail('GOAL_ENDED', '已结束的目标不能修改。');
    const title = normalizedTitle(input && input.title);
    const deadline = normalizedDeadline(input && input.deadline);
    if (deadline !== existing.deadline && deadline < today()) fail('PAST_DEADLINE', '截止日期不能早于今天。');
    const record = { ...existing, title, deadline, revision: existing.revision + 1, updatedAt: now().toISOString() };
    write(GOAL_PREFIX + id, record);
    notify();
    return copy(record);
  }

  function setGoalStatus(id, status, expectedRevision) {
    const existing = getGoal(id);
    if (!existing) fail('NOT_FOUND', '这个目标已不存在。');
    if (existing.revision !== expectedRevision) fail('CONFLICT', '这个目标已发生变化，请刷新后再操作。');
    if (!STATUSES.includes(status)) fail('INVALID_STATUS', '目标状态不正确。');
    if (existing.status !== 'active') fail('GOAL_ENDED', '已结束的目标不能重新开始或变更状态。');
    const stamp = now().toISOString();
    const record = { ...existing, status, endedAt: status === 'active' ? null : (existing.status === status && existing.endedAt ? existing.endedAt : stamp), revision: existing.revision + 1, updatedAt: stamp };
    write(GOAL_PREFIX + id, record);
    notify();
    return copy(record);
  }

  function deleteGoal(id, expectedRevision) {
    const existing = getGoal(id);
    if (!existing) fail('NOT_FOUND', '这个目标已不存在。');
    if (existing.revision !== expectedRevision) fail('CONFLICT', '这个目标已发生变化，请刷新后再删除。');
    if (existing.status !== 'active') fail('GOAL_ENDED', '已结束的目标不能删除。');
    const reviews = listReviews(id);
    remove(GOAL_PREFIX + id);
    reviews.forEach(review => remove(REVIEW_PREFIX + review.id));
    notify();
    return reviews.map(review => review.id);
  }

  function createReview(input) {
    if (!input || !validGoalId(input.goalId)) fail('INVALID_ID', '目标标识不正确。');
    const goal = getGoal(input.goalId);
    if (!goal) fail('NOT_FOUND', '这个目标已不存在。');
    if (goal.status !== 'active') fail('GOAL_ENDED', '已结束的目标不能新增复盘。');
    const content = normalizedReview(input && input.content);
    let id;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = createReviewId();
      if (validReviewId(candidate) && !read(REVIEW_PREFIX + candidate)) { id = candidate; break; }
    }
    if (!id) fail('INVALID_ID', '暂时无法保存复盘，请重试。');
    const stamp = now().toISOString();
    const record = { id, goalId: goal.id, date: today(), content, revision: 1, createdAt: stamp, updatedAt: stamp };
    write(REVIEW_PREFIX + id, record);
    notify();
    return copy(record);
  }

  function updateReview(id, content, expectedRevision) {
    const existing = getReview(id);
    if (!existing) fail('NOT_FOUND', '这条复盘记录已不存在。');
    if (existing.revision !== expectedRevision) fail('CONFLICT', '这条复盘记录已发生变化，请刷新后再编辑。');
    const normalized = normalizedReview(content);
    const record = { ...existing, content: normalized, revision: existing.revision + 1, updatedAt: now().toISOString() };
    write(REVIEW_PREFIX + id, record);
    notify();
    return copy(record);
  }

  function deleteReview(id, expectedRevision) {
    const existing = getReview(id);
    if (!existing) fail('NOT_FOUND', '这条复盘记录已不存在。');
    if (existing.revision !== expectedRevision) fail('CONFLICT', '这条复盘记录已发生变化，请刷新后再删除。');
    remove(REVIEW_PREFIX + id);
    notify();
  }

  function discardReview(id) {
    if (!validReviewId(id)) return;
    if (read(REVIEW_PREFIX + id) == null) return;
    remove(REVIEW_PREFIX + id);
    notify();
  }

  function applyRemote(kind, id, record, expected) {
    const current = kind === 'goal' ? getGoal(id) : getReview(id);
    if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
    if (record) {
      const validated = kind === 'goal' ? validateGoal(record) : validateReview(record);
      if (validated.id !== id) fail('INVALID_ID', '云端返回的记录标识不正确。');
      write((kind === 'goal' ? GOAL_PREFIX : REVIEW_PREFIX) + id, { ...validated, revision: current ? current.revision + 1 : 1 });
    } else if (current) {
      remove((kind === 'goal' ? GOAL_PREFIX : REVIEW_PREFIX) + id);
      if (kind === 'goal') listReviews(id).forEach(review => remove(REVIEW_PREFIX + review.id));
    }
    return true;
  }

  function exportBackup() {
    return {
      goals: listGoals().sort((first, second) => first.id.localeCompare(second.id)),
      goalReviews: listReviews().sort((first, second) => first.id.localeCompare(second.id)),
    };
  }

  function validateBackupObject(backup) {
    const rawGoals = backup && backup.goals;
    const rawReviews = backup && backup.goalReviews;
    if (rawGoals === undefined && rawReviews === undefined) return { goals: [], reviews: [] };
    if (!Array.isArray(rawGoals) || !Array.isArray(rawReviews) || rawGoals.length > 20000 || rawReviews.length > 50000) fail('INVALID_BACKUP', '这不是有效的一万字日记备份文件，现有记录没有变化。');
    const goals = rawGoals.map(validateGoal);
    const reviews = rawReviews.map(validateReview);
    if (new Set(goals.map(goal => goal.id)).size !== goals.length || new Set(reviews.map(review => review.id)).size !== reviews.length) fail('INVALID_BACKUP', '备份中的目标或复盘有重复内容，现有记录没有变化。');
    const goalIds = new Set(goals.map(goal => goal.id));
    if (reviews.some(review => !goalIds.has(review.goalId))) fail('INVALID_BACKUP', '备份中的复盘记录缺少对应目标，现有记录没有变化。');
    return { goals, reviews };
  }

  function validateBackup(text) {
    try {
      if (typeof text !== 'string' || text.length > 50 * 1024 * 1024) throw new Error('size');
      return validateBackupObject(JSON.parse(text));
    } catch (error) {
      if (error && error.code === 'INVALID_BACKUP') throw error;
      fail('INVALID_BACKUP', '这不是有效的一万字日记备份文件，现有记录没有变化。');
    }
  }

  function importData(data) {
    const written = [];
    const addedGoalIds = [];
    const addedReviewIds = [];
    let skippedGoals = 0;
    let skippedReviews = 0;
    try {
      data.goals.forEach(goal => {
        if (read(GOAL_PREFIX + goal.id)) { skippedGoals += 1; return; }
        write(GOAL_PREFIX + goal.id, goal);
        written.push(GOAL_PREFIX + goal.id);
        addedGoalIds.push(goal.id);
      });
      data.reviews.forEach(review => {
        if (read(REVIEW_PREFIX + review.id)) { skippedReviews += 1; return; }
        write(REVIEW_PREFIX + review.id, review);
        written.push(REVIEW_PREFIX + review.id);
        addedReviewIds.push(review.id);
      });
    } catch (error) {
      let rollbackFailed = false;
      written.reverse().forEach(key => { try { remove(key); } catch (rollbackError) { rollbackFailed = true; } });
      if (rollbackFailed) fail('IMPORT_PARTIAL', '恢复被中断，部分新目标可能已保存。原有内容未被覆盖，请先核对后再重试。');
      throw error;
    }
    if (written.length) notify();
    return { importedGoals: addedGoalIds.length, importedReviews: addedReviewIds.length, skippedGoals, skippedReviews, addedGoalIds, addedReviewIds };
  }

  function removeRecords(ids) {
    ids.forEach(id => {
      if (validGoalId(id)) { try { remove(GOAL_PREFIX + id); } catch (error) {} }
      else if (validReviewId(id)) { try { remove(REVIEW_PREFIX + id); } catch (error) {} }
    });
    if (ids.length) notify();
  }

  return { getGoal, getReview, listGoals, listReviews, createGoal, updateGoal, setGoalStatus, deleteGoal, createReview, updateReview, deleteReview, discardReview, applyRemote, exportBackup, validateBackup, validateBackupObject, importData, removeRecords, subscribe };
}

module.exports = { createGoalStore, DiaryError, validateGoal, validateReview, remainingDays, countdownLabel, presentActiveGoals, statusLabel, formatEndedTime, endedLabel, parseDayCount, deadlineFromDays, goalCalendarEvents, goalEventsOnDate, presentGoalEvent, GOAL_ID, REVIEW_ID, TITLE_LIMIT, REVIEW_LIMIT, DAY_COUNT_LIMIT };

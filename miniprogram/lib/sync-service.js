const { DiaryError, validateRecord } = require('./diary-store');
const { validateGoal, validateReview } = require('./goal-store');

const SETTINGS_KEY = 'wanzi:v1:sync:settings';
const STATE_PREFIX = 'wanzi:v1:sync:entry:';
const GOAL_STATE_PREFIX = 'wanzi:v1:sync:goal:';
const REVIEW_STATE_PREFIX = 'wanzi:v1:sync:review:';

function copy(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function sameContent(first, second) {
  if (!first || !second) return !first && !second;
  return ['id', 'type', 'date', 'title', 'content', 'place', 'weather'].every(field => (first[field] || '') === (second[field] || '')) && JSON.stringify(first.attachments || []) === JSON.stringify(second.attachments || []);
}
function goalKind(id) { return id.startsWith('goal-') ? 'goal' : 'review'; }
function goalStatePrefix(kind) { return kind === 'goal' ? GOAL_STATE_PREFIX : REVIEW_STATE_PREFIX; }
function goalContent(kind, record) {
  if (!record) return null;
  return kind === 'goal'
    ? { title: record.title || '', deadline: record.deadline || '', status: record.status || '', endedAt: record.endedAt || null }
    : { goalId: record.goalId || '', date: record.date || '', content: record.content || '' };
}
function sameGoalContent(kind, first, second) {
  const left = goalContent(kind, first);
  const right = goalContent(kind, second);
  return JSON.stringify(left) === JSON.stringify(right);
}
function goalPayload(record) {
  return { title: record.title, deadline: record.deadline, status: record.status, endedAt: record.endedAt, createdAt: record.createdAt };
}
function reviewPayload(record) {
  return { goalId: record.goalId, date: record.date, content: record.content, createdAt: record.createdAt };
}

function validateRemote(remote) {
  if (!remote || typeof remote.id !== 'string' || !Number.isSafeInteger(remote.revision) || remote.revision < 1 || !Number.isSafeInteger(remote.sequence) || remote.sequence < 1 || typeof remote.deleted !== 'boolean') throw new DiaryError('SYNC_RESPONSE', '服务器返回格式不正确，请稍后重试。');
  if (!remote.deleted) {
    const entry = validateRecord(remote.entry);
    if (entry.id !== remote.id || entry.revision !== remote.revision) throw new DiaryError('SYNC_RESPONSE', '服务器返回的记录版本不正确。');
  } else if (!/^(diary:\d{4}-\d{2}-\d{2}|moment-[a-zA-Z0-9_-]{1,90})$/.test(remote.id) || remote.entry !== null) throw new DiaryError('SYNC_RESPONSE', '服务器返回的删除标记不正确。');
  return copy(remote);
}

function validateGoalRemote(remote) {
  if (!remote || !['goal', 'review'].includes(remote.kind) || typeof remote.id !== 'string' || !Number.isSafeInteger(remote.revision) || remote.revision < 1 || !Number.isSafeInteger(remote.sequence) || remote.sequence < 1 || typeof remote.deleted !== 'boolean') throw new DiaryError('SYNC_RESPONSE', '服务器返回格式不正确，请稍后重试。');
  const kind = remote.kind;
  if (kind === 'goal' && !remote.id.startsWith('goal-')) throw new DiaryError('SYNC_RESPONSE', '服务器返回的目标标识不正确。');
  if (kind === 'review' && !remote.id.startsWith('review-')) throw new DiaryError('SYNC_RESPONSE', '服务器返回的复盘标识不正确。');
  try {
    if (remote.deleted) {
      if ((kind === 'goal' ? remote.goal : remote.review) !== null) throw new Error('deleted');
    } else {
      const record = kind === 'goal' ? validateGoal(remote.goal) : validateReview(remote.review);
      if (record.id !== remote.id || record.revision !== remote.revision) throw new Error('version');
    }
  } catch (failure) {
    throw new DiaryError('SYNC_RESPONSE', '服务器返回的目标记录不正确，请稍后重试。');
  }
  return copy(remote);
}

function createSyncService({ storage, store, api, media = null, goalStore = null, isEditing = () => false, now = () => new Date(), createId = () => `mutation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}` }) {
  let running = null;
  let error = '';
  let errorCode = '';
  let legacyLocal = false;
  try { legacyLocal = store.listEntries().length > 0 || Boolean(goalStore && goalStore.listGoals().length > 0); } catch (failure) {}
  const listeners = new Set();

  function ensureNotEditing() {
    if (isEditing()) throw new DiaryError('EDITOR_BUSY', '正在编辑，退出编辑页后会继续同步。');
  }

  function read(key) {
    try { return storage.get(key); }
    catch (failure) { throw new DiaryError('SYNC_STORAGE', '无法读取同步状态，记录仍会保留。'); }
  }

  function write(key, value) {
    try { storage.set(key, copy(value)); }
    catch (failure) { throw new DiaryError('SYNC_STORAGE', '无法保存同步状态，请检查本机空间后重试。'); }
  }

  function drop(key) {
    try { storage.remove(key); } catch (failure) {}
  }

  function settings() {
    const value = read(SETTINGS_KEY);
    if (!value) {
      const initial = { mode: legacyLocal ? 'local' : 'cloud', cursor: 0, goalCursor: 0, userId: '', lastSyncedAt: '' };
      try { write(SETTINGS_KEY, initial); } catch (failure) {}
      return initial;
    }
    if (!['local', 'cloud'].includes(value.mode) || !Number.isSafeInteger(value.cursor) || value.cursor < 0 || typeof value.userId !== 'string' || !(value.goalCursor === undefined || (Number.isSafeInteger(value.goalCursor) && value.goalCursor >= 0))) throw new DiaryError('SYNC_STORAGE', '同步设置无法读取，请先导出本机备份。');
    if (value.goalCursor === undefined) value.goalCursor = 0;
    return value;
  }

  function allIds() {
    return [...new Set(store.listEntries().map(entry => entry.id).concat(storage.keys().filter(key => key.startsWith(STATE_PREFIX)).map(key => key.slice(STATE_PREFIX.length))))];
  }

  function allGoalIds() {
    if (!goalStore) return [];
    return [...new Set(goalStore.listGoals().map(goal => goal.id).concat(goalStore.listReviews().map(review => review.id), storage.keys().filter(key => key.startsWith(GOAL_STATE_PREFIX)).map(key => key.slice(GOAL_STATE_PREFIX.length)), storage.keys().filter(key => key.startsWith(REVIEW_STATE_PREFIX)).map(key => key.slice(REVIEW_STATE_PREFIX.length))))];
  }

  function state(id) {
    const value = read(STATE_PREFIX + id) || {};
    if (value.base) validateRemote(value.base);
    if (value.conflict) validateRemote(value.conflict);
    return value;
  }

  function goalState(kind, id) {
    const value = read(goalStatePrefix(kind) + id) || {};
    if (value.base) validateGoalRemote(value.base);
    if (value.conflict) validateGoalRemote(value.conflict);
    return value;
  }

  function isDirty(id, value = state(id)) {
    return !sameContent(store.getEntry(id), value.base && !value.base.deleted ? value.base.entry : null);
  }

  function goalLocal(kind, id) {
    if (!goalStore) return null;
    return kind === 'goal' ? goalStore.getGoal(id) : goalStore.getReview(id);
  }

  function goalIsDirty(kind, id, value = goalState(kind, id)) {
    const base = value.base && !value.base.deleted ? (kind === 'goal' ? value.base.goal : value.base.review) : null;
    return !sameGoalContent(kind, goalLocal(kind, id), base);
  }

  function orderedGoalIds() {
    return allGoalIds().sort((first, second) => (first.startsWith('goal-') === second.startsWith('goal-') ? first.localeCompare(second) : first.startsWith('goal-') ? -1 : 1));
  }

  function status() {
    try {
      const configuration = settings();
      let pending = 0;
      let conflicts = 0;
      allIds().forEach(id => { const value = state(id); if (value.conflict) conflicts += 1; else if (value.mutation || isDirty(id, value)) pending += 1; });
      allGoalIds().forEach(id => { const kind = goalKind(id); const value = goalState(kind, id); if (value.conflict) conflicts += 1; else if (value.mutation || goalIsDirty(kind, id, value)) pending += 1; });
      return { ...configuration, pending, conflicts, syncing: Boolean(running), error, errorCode, configured: !api.isConfigured || api.isConfigured() };
    } catch (failure) {
      return { mode: 'local', pending: 0, conflicts: 0, syncing: Boolean(running), error: failure.message, errorCode: failure.code || 'SYNC_STORAGE', configured: false };
    }
  }

  function notify() { listeners.forEach(listener => { try { listener(status()); } catch (failure) {} }); }
  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  store.subscribe(notify);
  if (goalStore) goalStore.subscribe(notify);

  async function authenticate() {
    const identity = await api.authenticate();
    if (!identity || typeof identity.userId !== 'string' || !identity.userId) throw new DiaryError('SYNC_RESPONSE', '登录身份无法确认，请重试。');
    const configuration = settings();
    if (configuration.userId && configuration.userId !== identity.userId) throw new DiaryError('ACCOUNT_CHANGED', '登录账号与本机同步记录不一致，已停止上传。请使用原微信账号。');
    if (!configuration.userId) write(SETTINGS_KEY, { ...configuration, userId: identity.userId });
  }

  function reconcile(remote) {
    const value = state(remote.id);
    if (value.base && remote.revision < value.base.revision) throw new DiaryError('SERVER_ROLLBACK', '服务器记录版本发生回退，已暂停同步，请联系维护者核对备份。');
    if (value.base && remote.revision === value.base.revision) return;
    const local = store.getEntry(remote.id);
    const incoming = remote.deleted ? null : remote.entry;
    if (value.conflict || (isDirty(remote.id, value) && !sameContent(local, incoming))) {
      write(STATE_PREFIX + remote.id, { ...value, conflict: remote });
      return;
    }
    if (!store.applyRemote(remote.id, incoming, local)) return;
    write(STATE_PREFIX + remote.id, { base: remote });
  }

  function cleanupGoalReviewStates(goalId) {
    if (!goalStore) return;
    const ids = new Set(goalStore.listReviews(goalId).map(review => review.id));
    try { storage.keys().filter(key => key.startsWith(REVIEW_STATE_PREFIX)).forEach(key => ids.add(key.slice(REVIEW_STATE_PREFIX.length))); } catch (failure) {}
    ids.forEach(id => {
      const value = read(REVIEW_STATE_PREFIX + id) || {};
      if (value.base && value.base.kind === 'review' && value.base.review && value.base.review.goalId === goalId) drop(REVIEW_STATE_PREFIX + id);
    });
  }

  function reconcileGoal(remote) {
    const kind = remote.kind;
    const id = remote.id;
    const prefix = goalStatePrefix(kind);
    const value = goalState(kind, id);
    if (value.base && remote.revision < value.base.revision) throw new DiaryError('SERVER_ROLLBACK', '服务器目标记录版本发生回退，已暂停同步，请联系维护者核对备份。');
    if (value.base && remote.revision === value.base.revision) return;
    const local = goalLocal(kind, id);
    const incoming = remote.deleted ? null : (kind === 'goal' ? remote.goal : remote.review);
    if (value.conflict || (goalIsDirty(kind, id, value) && !sameGoalContent(kind, local, incoming))) {
      write(prefix + id, { ...value, conflict: remote });
      return;
    }
    const reviewIds = kind === 'goal' && remote.deleted && local ? goalStore.listReviews(id).map(review => review.id) : [];
    if (!goalStore.applyRemote(kind, id, incoming, local)) return;
    write(prefix + id, { base: remote });
    if (kind === 'goal' && remote.deleted) {
      reviewIds.forEach(reviewId => drop(REVIEW_STATE_PREFIX + reviewId));
      cleanupGoalReviewStates(id);
    }
  }

  async function push(id, value) {
    let operation = value.mutation;
    if (!operation) {
      const local = store.getEntry(id);
      operation = { mutationId: createId(), entryId: id, baseRevision: value.base ? value.base.revision : 0, deleted: !local, entry: copy(local), local: copy(local) };
      write(STATE_PREFIX + id, { ...value, mutation: operation });
    }
    let remote;
    try {
      if (media && operation.local && operation.local.attachments && operation.local.attachments.length) await media.ensureUploaded(operation.local.attachments);
      const { local, ...payload } = operation;
      const response = await api.push(payload);
      if (settings().mode !== 'cloud') return;
      ensureNotEditing();
      remote = validateRemote(response.current);
    } catch (failure) {
      if (failure.code === 'MEDIA_MISSING' && media && operation.local && operation.local.attachments) {
        operation.local.attachments.forEach(item => media.markPending(item.id));
        throw new DiaryError('MEDIA_PENDING', '有图片尚未上传完整，已保留在本机并会在稍后重试。');
      }
      if (failure.code !== 'CONFLICT' || !failure.current) throw failure;
      remote = validateRemote(failure.current);
      if (!sameContent(store.getEntry(id), remote.deleted ? null : remote.entry)) {
        write(STATE_PREFIX + id, { base: value.base || null, conflict: remote });
        return;
      }
    }
    if (remote.id !== id) throw new DiaryError('SYNC_RESPONSE', '服务器返回了不匹配的记录，同步已停止。');
    store.applyRemote(id, remote.deleted ? null : remote.entry, operation.local);
    write(STATE_PREFIX + id, { base: remote });
  }

  async function pushGoal(kind, id, value) {
    const prefix = goalStatePrefix(kind);
    let operation = value.mutation;
    if (!operation) {
      const local = goalLocal(kind, id);
      const body = local ? (kind === 'goal' ? goalPayload(local) : reviewPayload(local)) : null;
      operation = { mutationId: createId(), entityKind: kind, entityId: id, baseRevision: value.base ? value.base.revision : 0, deleted: !local, ...(body ? (kind === 'goal' ? { goal: body } : { review: body }) : {}), local: copy(local) };
      write(prefix + id, { ...value, mutation: operation });
    }
    let remote;
    try {
      const { local, ...payload } = operation;
      const response = await api.pushGoal(payload);
      if (settings().mode !== 'cloud') return;
      ensureNotEditing();
      remote = validateGoalRemote(response.current);
    } catch (failure) {
      if (failure.code === 'GOAL_DELETED' && kind === 'review') {
        if (goalStore) goalStore.discardReview(id);
        drop(prefix + id);
        return;
      }
      if (failure.code !== 'CONFLICT' || !failure.current) throw failure;
      remote = validateGoalRemote(failure.current);
      const incoming = remote.deleted ? null : (kind === 'goal' ? remote.goal : remote.review);
      if (!sameGoalContent(kind, goalLocal(kind, id), incoming)) {
        write(prefix + id, { base: value.base || null, conflict: remote });
        return;
      }
    }
    if (remote.id !== id || remote.kind !== kind) throw new DiaryError('SYNC_RESPONSE', '服务器返回了不匹配的目标记录，同步已停止。');
    const incoming = remote.deleted ? null : (kind === 'goal' ? remote.goal : remote.review);
    const reviewIds = kind === 'goal' && remote.deleted && operation.local ? goalStore.listReviews(id).map(review => review.id) : [];
    goalStore.applyRemote(kind, id, incoming, operation.local);
    write(prefix + id, { base: remote });
    if (kind === 'goal' && remote.deleted) {
      reviewIds.forEach(reviewId => drop(REVIEW_STATE_PREFIX + reviewId));
      cleanupGoalReviewStates(id);
    }
  }

  async function run() {
    if (settings().mode !== 'cloud') return;
    if (api.isConfigured && !api.isConfigured()) throw new DiaryError('NOT_CONFIGURED', '云端服务尚未配置，记录仍会保留。');
    ensureNotEditing();
    await authenticate();
    ensureNotEditing();
    for (const id of allIds()) {
      if (settings().mode !== 'cloud') return;
      const value = state(id);
      if (value.mutation && !value.conflict) await push(id, value);
    }
    if (goalStore) {
      for (const id of orderedGoalIds()) {
        if (settings().mode !== 'cloud') return;
        const kind = goalKind(id);
        const value = goalState(kind, id);
        if (value.mutation && !value.conflict) await pushGoal(kind, id, value);
      }
    }
    let hasMore = true;
    while (hasMore && settings().mode === 'cloud') {
      const cursor = settings().cursor;
      const page = await api.pull(cursor);
      if (settings().mode !== 'cloud') return;
      ensureNotEditing();
      if (!page || !Array.isArray(page.entries) || !Number.isSafeInteger(page.cursor) || page.cursor < cursor || typeof page.hasMore !== 'boolean' || (page.hasMore && page.cursor === cursor)) throw new DiaryError('SYNC_RESPONSE', '同步分页无法确认，已保留本地记录，请重试。');
      const changes = page.entries.map(validateRemote);
      if (changes.some(entry => entry.sequence <= cursor || entry.sequence > page.cursor)) throw new DiaryError('SYNC_RESPONSE', '同步记录的顺序不正确，请稍后重试。');
      for (const remote of changes) reconcile(remote);
      write(SETTINGS_KEY, { ...settings(), cursor: page.cursor });
      hasMore = page.hasMore;
    }
    if (goalStore) {
      let goalMore = true;
      while (goalMore && settings().mode === 'cloud') {
        const goalCursor = settings().goalCursor || 0;
        const page = await api.pullGoals(goalCursor);
        if (settings().mode !== 'cloud') return;
        ensureNotEditing();
        if (!page || !Array.isArray(page.changes) || !Number.isSafeInteger(page.cursor) || page.cursor < goalCursor || typeof page.hasMore !== 'boolean' || (page.hasMore && page.cursor === goalCursor)) throw new DiaryError('SYNC_RESPONSE', '目标同步分页无法确认，已保留本地内容，请重试。');
        const changes = page.changes.map(validateGoalRemote);
        if (changes.some(change => change.sequence <= goalCursor || change.sequence > page.cursor)) throw new DiaryError('SYNC_RESPONSE', '目标同步记录的顺序不正确，请稍后重试。');
        for (const remote of changes) reconcileGoal(remote);
        write(SETTINGS_KEY, { ...settings(), goalCursor: page.cursor });
        goalMore = page.hasMore;
      }
    }
    for (const id of allIds()) {
      if (settings().mode !== 'cloud') return;
      const value = state(id);
      if (!value.conflict && isDirty(id, value)) await push(id, value);
    }
    if (goalStore) {
      for (const id of orderedGoalIds()) {
        if (settings().mode !== 'cloud') return;
        const kind = goalKind(id);
        const value = goalState(kind, id);
        if (!value.conflict && goalIsDirty(kind, id, value)) await pushGoal(kind, id, value);
      }
    }
    write(SETTINGS_KEY, { ...settings(), lastSyncedAt: now().toISOString() });
  }

  function sync() {
    if (running) return running;
    if (settings().mode !== 'cloud') return Promise.resolve(status());
    error = '';
    errorCode = '';
    running = Promise.resolve().then(run).catch(failure => {
      error = failure.message || '同步暂时没有完成，内容仍在本机，可稍后重试。';
      errorCode = failure.code || 'NETWORK';
    }).finally(() => { running = null; notify(); });
    notify();
    return running;
  }

  async function enable() {
    if (api.isConfigured && !api.isConfigured()) throw new DiaryError('NOT_CONFIGURED', '云端服务尚未配置，本地保存可正常使用。');
    await authenticate();
    write(SETTINGS_KEY, { ...settings(), mode: 'cloud' });
    return sync();
  }

  function disable() { write(SETTINGS_KEY, { ...settings(), mode: 'local' }); error = ''; errorCode = ''; notify(); }
  function conflicts() {
    const entries = allIds().map(id => ({ id, ...state(id), local: store.getEntry(id) })).filter(value => value.conflict).map(value => ({ id: value.id, kind: 'entry', local: value.local, remote: value.conflict }));
    const goals = allGoalIds().map(id => { const kind = goalKind(id); const value = goalState(kind, id); return { id, kind, ...value, local: goalLocal(kind, id) }; }).filter(value => value.conflict).map(value => ({ id: value.id, kind: value.kind, local: value.local, remote: value.conflict }));
    return [...entries, ...goals];
  }

  async function resolveConflict(id, choice, expectedRevision) {
    if (running) throw new DiaryError('SYNC_BUSY', '正在同步，请稍后处理版本冲突。');
    if (!['local', 'remote'].includes(choice)) throw new DiaryError('INVALID_CHOICE', '请选择需要保留的版本。');
    if (id.startsWith('goal-') || id.startsWith('review-')) {
      if (!goalStore) throw new DiaryError('NOT_FOUND', '这条目标记录已不存在。');
      const kind = goalKind(id);
      const prefix = goalStatePrefix(kind);
      const value = goalState(kind, id);
      if (!value.conflict) return;
      if (expectedRevision !== undefined && value.conflict.revision !== expectedRevision) throw new DiaryError('CONFLICT_CHANGED', '云端版本又有变化，请重新核对两份内容。');
      if (choice === 'remote') {
        const local = goalLocal(kind, id);
        const incoming = value.conflict.deleted ? null : (kind === 'goal' ? value.conflict.goal : value.conflict.review);
        const reviewIds = kind === 'goal' && value.conflict.deleted && local ? goalStore.listReviews(id).map(review => review.id) : [];
        goalStore.applyRemote(kind, id, incoming, local);
        if (kind === 'goal' && value.conflict.deleted) { reviewIds.forEach(reviewId => drop(REVIEW_STATE_PREFIX + reviewId)); cleanupGoalReviewStates(id); }
      }
      write(prefix + id, { base: value.conflict });
      notify();
      await sync();
      return;
    }
    const value = state(id);
    if (!value.conflict) return;
    if (expectedRevision !== undefined && value.conflict.revision !== expectedRevision) throw new DiaryError('CONFLICT_CHANGED', '云端版本又有变化，请重新核对两份内容。');
    if (choice === 'remote') store.applyRemote(id, value.conflict.deleted ? null : value.conflict.entry, store.getEntry(id));
    write(STATE_PREFIX + id, { base: value.conflict });
    notify();
    await sync();
  }

  return { enable, disable, sync, status, conflicts, resolveConflict, subscribe };
}

module.exports = { createSyncService };

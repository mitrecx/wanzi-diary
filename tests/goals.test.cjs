const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createGoalStore, countdownLabel, remainingDays, endedLabel, formatEndedTime, parseDayCount, deadlineFromDays, goalCalendarEvents, goalEventsOnDate, presentGoalEvent, presentActiveGoals } = require('../miniprogram/lib/goal-store');
const { createSyncService } = require('../miniprogram/lib/sync-service');
const { exportArchive, importArchive } = require('../miniprogram/lib/backup');
const { createMemoryStorage } = require('./helpers/storage.cjs');
const { loadPage } = require('./helpers/page.cjs');

const now = () => new Date(2026, 11, 27, 12, 0, 0);
let deviceSequence = 0;
function storeOn(storage = createMemoryStorage(), options = {}) {
  let goalSequence = 0;
  let reviewSequence = 0;
  return createGoalStore(storage, {
    now,
    createId: () => `goal-device-${++goalSequence}`,
    createReviewId: () => `review-device-${++reviewSequence}`,
    ...options,
  });
}

function createGoalServer() {
  const goals = new Map();
  const reviews = new Map();
  const mutations = new Map();
  let sequence = 0;
  let online = true;
  let userId = 'user-one';
  let loseResponse = false;
  let pushLog = [];
  function check() { if (!online) throw new Error('网络不可用'); }
  function conflict(message, current) { return Object.assign(new Error(message), { code: 'CONFLICT', current: current ? structuredClone(current) : null }); }
  function tombstone(kind, row) {
    const current = { kind, id: row.id, revision: row.revision + 1, sequence: ++sequence, deleted: true, goal: null, review: null };
    if (kind === 'goal') goals.set(row.id, current); else reviews.set(row.id, current);
    return current;
  }
  function recordFrom(existing, operation) {
    const stamp = new Date().toISOString();
    if (operation.entityKind === 'goal') {
      const body = operation.goal;
      return { kind: 'goal', id: operation.entityId, revision: operation.baseRevision + 1, sequence: ++sequence, deleted: false, review: null, goal: { id: operation.entityId, ...body, revision: operation.baseRevision + 1, createdAt: existing && existing.goal ? existing.goal.createdAt : body.createdAt, updatedAt: stamp } };
    }
    const body = operation.review;
    const existingReview = existing && existing.review;
    return { kind: 'review', id: operation.entityId, revision: operation.baseRevision + 1, sequence: ++sequence, deleted: false, goal: null, review: { id: operation.entityId, ...body, revision: operation.baseRevision + 1, createdAt: existingReview ? existingReview.createdAt : body.createdAt, updatedAt: stamp } };
  }
  return {
    goals, reviews, mutations, pushLog,
    setOnline(value) { online = value; },
    setUser(value) { userId = value; },
    loseNextResponse() { loseResponse = true; },
    api: {
      isConfigured: () => true,
      async authenticate() { check(); return { userId }; },
      async pull() { return { entries: [], cursor: 0, hasMore: false }; },
      async push() { throw new Error('不应调用记录同步'); },
      async pullGoals(cursor) {
        check();
        const changes = [...goals.values(), ...reviews.values()].filter(row => row.sequence > cursor).sort((first, second) => first.sequence - second.sequence);
        const page = changes.slice(0, 2);
        return { changes: structuredClone(page), cursor: page.length ? page[page.length - 1].sequence : sequence, hasMore: changes.length > page.length };
      },
      async pushGoal(operation) {
        check();
        pushLog.push(`${operation.entityKind}:${operation.entityId}`);
        if (mutations.has(operation.mutationId)) return structuredClone(mutations.get(operation.mutationId));
        const container = operation.entityKind === 'goal' ? goals : reviews;
        const existing = container.get(operation.entityId);
        if (operation.entityKind === 'review' && !operation.deleted) {
          const parent = goals.get(operation.review.goalId);
          if (!parent || parent.deleted) throw Object.assign(new Error('所属目标已删除'), { code: 'GOAL_DELETED' });
        }
        if ((existing ? existing.revision : 0) !== operation.baseRevision) throw conflict('记录发生冲突', existing);
        let current;
        if (operation.deleted) {
          if (!existing) throw Object.assign(new Error('不存在'), { code: 'NOT_FOUND' });
          current = tombstone(operation.entityKind, existing);
          if (operation.entityKind === 'goal') {
            for (const review of reviews.values()) if (!review.deleted && review.review && review.review.goalId === operation.entityId) tombstone('review', review);
          }
        } else {
          current = recordFrom(existing, operation);
          container.set(operation.entityId, current);
        }
        const response = { current: structuredClone(current) };
        mutations.set(operation.mutationId, response);
        if (loseResponse) { loseResponse = false; throw new Error('服务器已接收，但响应丢失'); }
        return structuredClone(response);
      }
    }
  };
}

function device(server, storage = createMemoryStorage(), options = {}) {
  let mutationSequence = 0;
  let goalSequence = 0;
  const deviceId = ++deviceSequence;
  const store = createDiaryStore(storage, { now });
  const goalStore = createGoalStore(storage, { now, createId: () => `goal-sync-${deviceId}-${++goalSequence}`, createReviewId: () => `review-sync-${deviceId}-${++goalSequence}` });
  const sync = createSyncService({ storage, store, goalStore, api: server.api, now, createId: () => `operation-goal-${deviceId}-${++mutationSequence}`, ...options });
  return { storage, store, goalStore, sync };
}

test('目标保存校验、状态流转与剩余天数计算', () => {
  const storage = createMemoryStorage();
  const store = storeOn(storage);
  assert.throws(() => store.createGoal({ title: '  ', deadline: '2027-01-01' }), { code: 'EMPTY_TITLE' });
  assert.throws(() => store.createGoal({ title: '字'.repeat(41), deadline: '2027-01-01' }), { code: 'TITLE_TOO_LONG' });
  assert.throws(() => store.createGoal({ title: '目标', deadline: '2026-12-26' }), { code: 'PAST_DEADLINE' });
  const goal = store.createGoal({ title: ' 读完三本书 ', deadline: '2027-01-31' });
  assert.equal(goal.title, '读完三本书');
  assert.equal(goal.status, 'active');
  assert.equal(goal.endedAt, null);
  const second = store.createGoal({ title: '跑完半马', deadline: '2026-12-27' });
  assert.notEqual(goal.id, second.id);
  assert.throws(() => store.updateGoal(goal.id, { title: '改个标题', deadline: '2027-01-31' }, 0), { code: 'CONFLICT' });
  const edited = store.updateGoal(goal.id, { title: '读完六本书', deadline: '2027-02-28' }, 1);
  assert.equal(edited.revision, 2);
  assert.throws(() => store.updateGoal(goal.id, { title: '改', deadline: '2026-01-01' }, 2), { code: 'PAST_DEADLINE' });
  const completed = store.setGoalStatus(goal.id, 'completed', 2);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.endedAt, now().toISOString());
  assert.equal(endedLabel(completed), '完成于 2026-12-27 12:00');
  assert.equal(endedLabel({ ...completed, status: 'abandoned', endedAt: new Date(2026, 11, 28, 8, 5).toISOString() }), '放弃于 2026-12-28 08:05');
  assert.equal(endedLabel({ ...completed, status: 'active', endedAt: null }), '');
  assert.equal(formatEndedTime('not-a-time'), '');
  assert.throws(() => store.updateGoal(goal.id, { title: '完成后编辑', deadline: '2027-02-28' }, 3), { code: 'GOAL_ENDED' });
  assert.throws(() => store.setGoalStatus(goal.id, 'active', 3), { code: 'GOAL_ENDED' });
  assert.equal(store.getGoal(goal.id).status, 'completed');
  assert.throws(() => store.deleteGoal(goal.id, 3), { code: 'GOAL_ENDED' });
  assert.equal(store.getGoal(goal.id).status, 'completed');
  // 过期目标只改标题时无需被迫改截止日期
  const overdueStorage = createMemoryStorage();
  const overdue = createGoalStore(overdueStorage, { now: () => new Date(2027, 0, 5, 12, 0, 0), createId: () => 'goal-overdue' });
  assert.equal(countdownLabel({ status: 'active', deadline: '2027-01-01' }, '2027-01-05'), '已过期 4 天');
  assert.equal(countdownLabel({ status: 'active', deadline: '2027-01-05' }, '2027-01-05'), '今天截止');
  assert.equal(countdownLabel({ status: 'active', deadline: '2027-01-08' }, '2027-01-05'), '剩余 3 天');
  assert.equal(countdownLabel({ status: 'completed', deadline: '2027-01-01' }, '2027-01-05'), '已完成');
  assert.equal(remainingDays('2028-03-01', '2028-02-28'), 2);
  assert.equal(remainingDays('2027-01-01', '2026-12-31'), 1);
  assert.equal(parseDayCount('10'), 10);
  assert.equal(parseDayCount(' 10 '), null);
  assert.equal(parseDayCount('0'), 0);
  assert.equal(parseDayCount('3651'), null);
  assert.equal(parseDayCount('1.5'), null);
  assert.equal(parseDayCount('abc'), null);
  assert.equal(parseDayCount(30), 30);
  assert.equal(deadlineFromDays(0, '2026-12-28'), '2026-12-28');
  assert.equal(deadlineFromDays(10, '2026-12-28'), '2027-01-07');
  assert.equal(deadlineFromDays(1, '2026-12-31'), '2027-01-01');
  assert.equal(deadlineFromDays(30, '2026-12-28'), '2027-01-27');
  assert.deepEqual(overdue.listGoals(), []);
});

test('目标日历事件包含创建、进行中截止与已结束事件', () => {
  const created = new Date(2026, 11, 20, 9, 30).toISOString();
  const ended = new Date(2026, 11, 25, 18, 5).toISOString();
  const active = { id: 'goal-active', title: '进行中', deadline: '2026-12-28', status: 'active', endedAt: null, revision: 1, createdAt: created, updatedAt: created };
  const completed = { id: 'goal-done', title: '已完成', deadline: '2027-01-01', status: 'completed', endedAt: ended, revision: 2, createdAt: created, updatedAt: ended };
  const events = goalCalendarEvents([active, completed]);
  assert.deepEqual(events.map(event => `${event.date}:${event.kind}:${event.goalId}`), ['2026-12-20:created:goal-active', '2026-12-20:created:goal-done', '2026-12-25:ended:goal-done', '2026-12-28:deadline:goal-active']);
  assert.equal(events.some(event => event.kind === 'deadline' && event.goalId === 'goal-done'), false);
  const day = goalEventsOnDate([active, completed], '2026-12-20', '2026-12-28');
  assert.deepEqual(day.map(event => event.tag), ['开始', '开始']);
  assert.deepEqual(day.map(event => event.meta), ['截止 2026-12-28', '截止 2027-01-01']);
  const deadlineView = presentGoalEvent(events.find(event => event.kind === 'deadline' && event.goalId === 'goal-active'), '2026-12-28');
  assert.equal(deadlineView.tag, '截止');
  assert.equal(deadlineView.meta, '今天截止');
  const endedView = presentGoalEvent(events.find(event => event.kind === 'ended'), '2026-12-28');
  assert.equal(endedView.tag, '已完成');
  assert.equal(endedView.meta, '18:05');
});

test('复盘记录限进行中目标新增，可编辑删除并随目标删除清理', () => {
  const store = storeOn();
  const goal = store.createGoal({ title: '阶段目标', deadline: '2027-01-31' });
  assert.throws(() => store.createReview({ goalId: goal.id, content: '   ' }), { code: 'EMPTY_REVIEW' });
  assert.throws(() => store.createReview({ goalId: goal.id, content: '字'.repeat(1001) }), { code: 'REVIEW_TOO_LONG' });
  assert.throws(() => store.createReview({ goalId: 'goal-missing', content: '进展' }), { code: 'NOT_FOUND' });
  const first = store.createReview({ goalId: goal.id, content: '开始阅读第一章' });
  assert.equal(first.date, '2026-12-27');
  const second = store.createReview({ goalId: goal.id, content: '读完一半' });
  assert.deepEqual(store.listReviews(goal.id).map(review => review.content).sort(), ['开始阅读第一章', '读完一半']);
  assert.throws(() => store.updateReview(first.id, '更新', 0), { code: 'CONFLICT' });
  const updated = store.updateReview(first.id, '开始阅读两章', 1);
  assert.equal(updated.revision, 2);
  assert.equal(updated.date, '2026-12-27');
  const abandoned = store.setGoalStatus(goal.id, 'abandoned', 1);
  assert.equal(abandoned.endedAt, now().toISOString());
  assert.equal(endedLabel(abandoned), '放弃于 2026-12-27 12:00');
  assert.throws(() => store.createReview({ goalId: goal.id, content: '已结束后不能再加' }), { code: 'GOAL_ENDED' });
  store.deleteReview(second.id, 1);
  assert.equal(store.listReviews(goal.id).length, 1);
  assert.throws(() => store.setGoalStatus(goal.id, 'active', 2), { code: 'GOAL_ENDED' });
  assert.throws(() => store.deleteGoal(goal.id, 2), { code: 'GOAL_ENDED' });
  assert.equal(store.getGoal(goal.id).status, 'abandoned');
  const temporary = store.createGoal({ title: '短暂目标', deadline: '2027-01-31' });
  store.createReview({ goalId: temporary.id, content: '一起删除的复盘' });
  store.deleteGoal(temporary.id, 1);
  assert.equal(store.getGoal(temporary.id), null);
  assert.equal(store.listReviews(temporary.id).length, 0);
});

test('本地仅保存的目标与复盘进入备份，校验失败不改动现有数据，旧备份仍可恢复', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-goal-backup-'));
  const { createMediaFixture } = require('./helpers/media.cjs');
  const sourceStorage = createMemoryStorage();
  const sourceGoalStore = storeOn(sourceStorage);
  const sourceStore = createDiaryStore(sourceStorage, { now });
  sourceStore.saveEntry({ type: 'diary', date: '2026-12-27', content: '备份里的日记' });
  const goal = sourceGoalStore.createGoal({ title: '备份目标', deadline: '2027-01-31' });
  sourceGoalStore.createReview({ goalId: goal.id, content: '备份复盘' });
  const fixture = createMediaFixture(directory, sourceStorage);
  const exported = await exportArchive(sourceStore, fixture.media, sourceGoalStore);
  const targetStorage = createMemoryStorage();
  const targetStore = createDiaryStore(targetStorage, { now });
  const targetGoalStore = storeOn(targetStorage);
  const targetMedia = createMediaFixture(directory, targetStorage);
  const summary = importArchive(exported, targetStore, targetMedia.media, targetGoalStore);
  assert.equal(summary.imported, 3);
  assert.equal(targetGoalStore.getGoal(goal.id).title, '备份目标');
  assert.equal(targetGoalStore.listReviews(goal.id)[0].content, '备份复盘');
  const again = importArchive(exported, targetStore, targetMedia.media, targetGoalStore);
  assert.equal(again.imported, 0);
  assert.equal(again.skipped, 3);
  const backup = targetGoalStore.exportBackup();
  const broken = { format: 'wanzi-diary', version: 1, entries: [], goals: backup.goals, goalReviews: [{ ...backup.goalReviews[0], goalId: 'goal-other' }] };
  const freshStorage = createMemoryStorage();
  const freshStore = createDiaryStore(freshStorage, { now });
  const freshGoals = storeOn(freshStorage);
  assert.throws(() => importArchive(JSON.stringify(broken), freshStore, targetMedia.media, freshGoals), { code: 'INVALID_BACKUP' });
  assert.deepEqual(freshGoals.listGoals(), []);
  // 旧版本备份不含 goals/goalReviews 时仍正常恢复
  const legacy = { format: 'wanzi-diary', version: 1, entries: [] };
  const restoredLegacy = importArchive(JSON.stringify(legacy), createDiaryStore(createMemoryStorage(), { now }), targetMedia.media, storeOn());
  assert.deepEqual(restoredLegacy, { imported: 0, skipped: 0 });
  fs.rmSync(directory, { recursive: true, force: true });
});

test('目标与复盘在设备间同步，离线新增、复盘合并、幂等重试与游标推进', async () => {
  const server = createGoalServer();
  const first = device(server);
  const goal = first.goalStore.createGoal({ title: '读完三本书', deadline: '2027-01-31' });
  const firstReview = first.goalStore.createReview({ goalId: goal.id, content: '第一章' });
  await first.sync.sync();
  assert.equal(server.goals.size, 1);
  assert.equal(server.reviews.size, 1);
  assert.equal(first.sync.status().pending, 0);
  const second = device(server);
  await second.sync.sync();
  assert.equal(second.goalStore.listGoals()[0].title, '读完三本书');
  assert.equal(second.goalStore.listReviews(goal.id)[0].content, '第一章');
  second.goalStore.createReview({ goalId: goal.id, content: '第二章' });
  await second.sync.sync();
  await first.sync.sync();
  assert.deepEqual(first.goalStore.listReviews(goal.id).map(review => review.content).sort(), ['第一章', '第二章']);
  server.loseNextResponse();
  first.goalStore.updateGoal(goal.id, { title: '读完六本书', deadline: '2027-02-28' }, first.goalStore.getGoal(goal.id).revision);
  await first.sync.sync();
  assert.ok(first.sync.status().error);
  assert.equal(first.goalStore.getGoal(goal.id).title, '读完六本书');
  await first.sync.sync();
  assert.equal(first.sync.status().error, '');
  assert.equal(first.sync.status().pending, 0);
  assert.equal(server.goals.get(goal.id).goal.title, '读完六本书');
  assert.ok(firstReview.id);
});

test('同端并发保留冲突并可由用户选择云端或本机版本', async () => {
  const server = createGoalServer();
  const first = device(server);
  const goal = first.goalStore.createGoal({ title: '最初目标', deadline: '2027-01-31' });
  await first.sync.sync();
  const second = device(server);
  await second.sync.sync();
  second.goalStore.updateGoal(goal.id, { title: '设备一的新内容', deadline: '2027-01-31' }, second.goalStore.getGoal(goal.id).revision);
  await second.sync.sync();
  first.goalStore.updateGoal(goal.id, { title: '设备二的旧编辑', deadline: '2027-01-31' }, first.goalStore.getGoal(goal.id).revision);
  await first.sync.sync();
  assert.equal(first.sync.status().conflicts, 1);
  const conflict = first.sync.conflicts()[0];
  assert.equal(conflict.kind, 'goal');
  assert.equal(conflict.local.title, '设备二的旧编辑');
  assert.equal(conflict.remote.goal.title, '设备一的新内容');
  await first.sync.resolveConflict(goal.id, 'remote');
  assert.equal(first.sync.status().conflicts, 0);
  assert.equal(first.goalStore.getGoal(goal.id).title, '设备一的新内容');
  first.goalStore.updateGoal(goal.id, { title: '设备二保留本机', deadline: '2027-01-31' }, first.goalStore.getGoal(goal.id).revision);
  await first.sync.sync();
  await second.sync.sync();
  second.goalStore.updateGoal(goal.id, { title: '设备一继续写', deadline: '2027-01-31' }, second.goalStore.getGoal(goal.id).revision);
  await second.sync.sync();
  first.goalStore.updateGoal(goal.id, { title: '设备二再次修改', deadline: '2027-01-31' }, first.goalStore.getGoal(goal.id).revision);
  await first.sync.sync();
  assert.equal(first.sync.status().conflicts, 1);
  assert.equal(first.sync.conflicts()[0].remote.goal.title, '设备一继续写');
  await first.sync.resolveConflict(goal.id, 'local');
  assert.equal(server.goals.get(goal.id).goal.title, '设备二再次修改');
});

test('删除目标同步删除复盘，目标已删除时另一端的待上传复盘以云端删除为准', async () => {
  const server = createGoalServer();
  const first = device(server);
  const goal = first.goalStore.createGoal({ title: '将被删除', deadline: '2027-01-31' });
  first.goalStore.createReview({ goalId: goal.id, content: '旧复盘' });
  await first.sync.sync();
  const second = device(server);
  await second.sync.sync();
  second.goalStore.createReview({ goalId: goal.id, content: '离线时写的复盘' });
  first.goalStore.deleteGoal(goal.id, first.goalStore.getGoal(goal.id).revision);
  await first.sync.sync();
  assert.equal(server.goals.get(goal.id).deleted, true);
  assert.equal(server.reviews.size, 1);
  assert.equal([...server.reviews.values()][0].deleted, true);
  await second.sync.sync();
  assert.equal(second.sync.status().error, '');
  assert.equal(second.sync.status().pending, 0);
  assert.equal(second.goalStore.getGoal(goal.id), null);
  assert.equal(second.goalStore.listReviews(goal.id).length, 0);
});

test('仅本地创建的目标在改为云端保存后上传，账号切换时阻止泄露', async () => {
  const server = createGoalServer();
  const first = device(server);
  first.sync.disable();
  const goal = first.goalStore.createGoal({ title: '本地目标', deadline: '2027-01-31' });
  first.goalStore.createReview({ goalId: goal.id, content: '本地复盘' });
  server.setOnline(false);
  await first.sync.sync();
  assert.equal(server.goals.size, 0);
  assert.equal(first.sync.status().mode, 'local');
  server.setOnline(true);
  await first.sync.enable();
  assert.equal(server.goals.size, 1);
  assert.equal(server.reviews.size, 1);
  const other = device(server, first.storage);
  await first.sync.sync();
  server.setUser('another-user');
  other.goalStore.createGoal({ title: '换号后的目标', deadline: '2027-01-31' });
  await other.sync.sync();
  assert.equal(other.sync.status().errorCode, 'ACCOUNT_CHANGED');
  assert.equal(server.goals.size, 1);
});

test('目标列表、详情与编辑页通过实际控件完成新建、复盘与结束保护', async () => {
  const { formatDate, shiftDate } = require('../miniprogram/lib/calendar');
  const realToday = formatDate(new Date());
  const storage = createMemoryStorage();
  const goalStore = storeOn(storage);
  const goal = goalStore.createGoal({ title: '已完成目标', deadline: shiftDate(realToday, 10) });
  const active = goalStore.createGoal({ title: '进行中目标', deadline: shiftDate(realToday, 1) });
  goalStore.setGoalStatus(goal.id, 'completed', 1);
  const app = { getGoalStore: () => goalStore, requestSync() {} };
  const list = loadPage('pages/goals/goals.js', app);
  list.onShow();
  assert.equal(list.data.activeGoals[0].id, active.id);
  assert.equal(list.data.activeGoals[0].countdown, '剩余 1 天');
  assert.equal(list.data.endedGoals[0].statusLabel, '已完成');
  assert.equal(list.data.endedGoals[0].endedLabel, '完成于 2026-12-27 12:00');
  list.onCreate();
  list.onOpen({ currentTarget: { dataset: { id: active.id } } });

  let navigatedBack = 0;
  const detail = loadPage('pages/goal-detail/goal-detail.js', app, { navigateBack() { navigatedBack += 1; } });
  detail.onLoad({ id: active.id });
  detail.onShow();
  assert.equal(detail.data.goal.countdown, '剩余 1 天');
  assert.equal(detail.data.goal.endedLabel, '');
  assert.equal(detail.data.goal.createdLabel, '2026-12-27 12:00');
  assert.equal(detail.data.reviewTotal, 1);
  detail.onReviewInput({ detail: { value: '第一次复盘' } });
  assert.equal(detail.data.canSaveReview, true);
  detail.onSaveReview();
  assert.equal(detail.data.reviews.length, 1);
  assert.equal(detail.data.reviews[0].content, '第一次复盘');
  assert.equal(detail.data.reviewTotal, 2);
  assert.equal(detail.data.reviewDraft, '');
  detail.onStartEdit({ currentTarget: { dataset: { id: detail.data.reviews[0].id } } });
  detail.onEditInput({ detail: { value: '修改后的复盘' } });
  detail.onSaveEdit();
  assert.equal(detail.data.reviews[0].content, '修改后的复盘');
  detail.onStatus({ currentTarget: { dataset: { status: 'completed' } } });
  assert.equal(detail.data.goal.status, 'completed');
  assert.equal(detail.data.goal.countdown, '已完成');
  assert.equal(detail.data.goal.endedLabel, '完成于 2026-12-27 12:00');
  assert.equal(detail.data.goal.statusLabel, '已完成');
  assert.equal(detail.data.reviews.length, 1);
  assert.equal(detail.data.reviewTotal, 3);
  detail.onStatus({ currentTarget: { dataset: { status: 'active' } } });
  assert.equal(goalStore.getGoal(active.id).status, 'completed');
  assert.match(detail.data.error, /已结束/);
  detail.onDeleteGoal();
  assert.equal(navigatedBack, 0);
  assert.equal(goalStore.getGoal(active.id).status, 'completed');
  detail.onDeleteReview({ currentTarget: { dataset: { id: detail.data.reviews[0].id } } });
  assert.equal(detail.data.reviews.length, 0);
  assert.equal(detail.data.reviewTotal, 2);
  assert.equal(detail.data.goal.endedLabel, '完成于 2026-12-27 12:00');

  const edit = loadPage('pages/goal-edit/goal-edit.js', app, { navigateBack() { navigatedBack += 1; } });
  edit.onLoad({});
  assert.equal(edit.data.dateValue, shiftDate(realToday, 30));
  assert.equal(edit.data.days, '30');
  assert.equal(edit.data.maxDate, shiftDate(realToday, 3650));
  assert.equal(edit.data.canSave, false);
  edit.onTitleInput({ detail: { value: '新建目标' } });
  assert.equal(edit.data.canSave, true);
  edit.onDaysInput({ detail: { value: '' } });
  assert.equal(edit.data.canSave, false);
  assert.match(edit.data.daysHint, /0 至 3650/);
  edit.onDaysInput({ detail: { value: '0' } });
  assert.equal(edit.data.dateValue, realToday);
  assert.equal(edit.data.daysHint, '');
  assert.equal(edit.data.canSave, true);
  edit.onDaysInput({ detail: { value: '10' } });
  assert.equal(edit.data.dateValue, shiftDate(realToday, 10));
  edit.onDeadlineChange({ detail: { value: shiftDate(realToday, 15) } });
  assert.equal(edit.data.days, '15');
  assert.equal(edit.data.dateValue, shiftDate(realToday, 15));
  edit.onSave();
  assert.equal(goalStore.listGoals().length, 3);
  const created = goalStore.listGoals().find(item => item.title === '新建目标');
  assert.equal(created.deadline, shiftDate(realToday, 15));
  const editExisting = loadPage('pages/goal-edit/goal-edit.js', app, { navigateBack() { navigatedBack += 1; } });
  editExisting.onLoad({ id: created.id });
  assert.equal(editExisting.data.dateValue, shiftDate(realToday, 15));
  assert.equal(editExisting.data.days, '15');
  editExisting.onTitleInput({ detail: { value: '改过标题' } });
  editExisting.onDaysInput({ detail: { value: '20' } });
  assert.equal(editExisting.data.dateValue, shiftDate(realToday, 20));
  editExisting.onSave();
  assert.equal(goalStore.getGoal(created.id).title, '改过标题');
  assert.equal(goalStore.getGoal(created.id).deadline, shiftDate(realToday, 20));
  const manualExisting = loadPage('pages/goal-edit/goal-edit.js', app, { navigateBack() { navigatedBack += 1; } });
  manualExisting.onLoad({ id: created.id });
  const picked = shiftDate(realToday, 25);
  manualExisting.onDeadlineChange({ detail: { value: picked } });
  assert.equal(manualExisting.data.days, '25');
  assert.equal(manualExisting.data.dateValue, picked);
  manualExisting.onSave();
  assert.equal(goalStore.getGoal(created.id).deadline, picked);
  const activeDetail = loadPage('pages/goal-detail/goal-detail.js', app, { navigateBack() { navigatedBack += 1; } });
  activeDetail.onLoad({ id: created.id });
  activeDetail.onShow();
  const backsBeforeDelete = navigatedBack;
  activeDetail.onDeleteGoal();
  assert.equal(navigatedBack, backsBeforeDelete + 1);
  assert.equal(goalStore.getGoal(created.id), null);
  assert.equal(goalStore.listGoals().length, 2);
  const endedEdit = loadPage('pages/goal-edit/goal-edit.js', app);
  endedEdit.onLoad({ id: goal.id });
  assert.match(endedEdit.data.error, /已结束/);
});

test('过期目标编辑保留原截止日期，只改标题可保存，改天数或日期后联动', () => {
  const { formatDate, shiftDate } = require('../miniprogram/lib/calendar');
  const realToday = formatDate(new Date());
  const overdueDeadline = shiftDate(realToday, -3);
  const base = new Date();
  base.setHours(12, 0, 0, 0);
  base.setDate(base.getDate() - 10);
  let sequence = 0;
  const goalStore = createGoalStore(createMemoryStorage(), { now: () => base, createId: () => `goal-overdue-${++sequence}` });
  const goal = goalStore.createGoal({ title: '过期目标', deadline: overdueDeadline });
  const app = { getGoalStore: () => goalStore, requestSync() {} };
  let navigatedBack = 0;
  const page = loadPage('pages/goal-edit/goal-edit.js', app, { navigateBack() { navigatedBack += 1; } });
  page.onLoad({ id: goal.id });
  assert.equal(page.data.dateValue, overdueDeadline);
  assert.equal(page.data.days, '');
  assert.match(page.data.daysHint, /已过期 3 天/);
  assert.equal(page.data.canSave, true);
  page.onTitleInput({ detail: { value: '只改标题' } });
  assert.equal(page.data.canSave, true);
  page.onSave();
  assert.equal(goalStore.getGoal(goal.id).title, '只改标题');
  assert.equal(goalStore.getGoal(goal.id).deadline, overdueDeadline);
  assert.equal(navigatedBack, 1);

  const next = loadPage('pages/goal-edit/goal-edit.js', app, { navigateBack() { navigatedBack += 1; } });
  next.onLoad({ id: goal.id });
  next.onDaysInput({ detail: { value: '2' } });
  assert.equal(next.data.dateValue, shiftDate(realToday, 2));
  assert.equal(next.data.daysHint, '');
  assert.equal(next.data.canSave, true);
  next.onSave();
  assert.equal(goalStore.getGoal(goal.id).deadline, shiftDate(realToday, 2));
});

test('今天页进行中目标筛选、排序与倒计时', () => {
  const createdAt = '2026-12-20T08:00:00.000Z';
  const goals = [
    { id: 'goal-later', title: '后续截止', deadline: '2027-01-10', status: 'active', endedAt: null, revision: 1, createdAt, updatedAt: createdAt },
    { id: 'goal-today', title: '今天截止', deadline: '2026-12-27', status: 'active', endedAt: null, revision: 1, createdAt: '2026-12-21T08:00:00.000Z', updatedAt: createdAt },
    { id: 'goal-overdue', title: '已过期', deadline: '2026-12-25', status: 'active', endedAt: null, revision: 1, createdAt, updatedAt: createdAt },
    { id: 'goal-done', title: '已完成', deadline: '2026-12-26', status: 'completed', endedAt: '2026-12-26T08:00:00.000Z', revision: 2, createdAt, updatedAt: createdAt },
    { id: 'goal-abandoned', title: '已放弃', deadline: '2026-12-24', status: 'abandoned', endedAt: '2026-12-24T08:00:00.000Z', revision: 2, createdAt, updatedAt: createdAt },
    { id: 'goal-today-b', title: '同截止后者', deadline: '2026-12-27', status: 'active', endedAt: null, revision: 1, createdAt: '2026-12-22T08:00:00.000Z', updatedAt: createdAt }
  ];
  const rows = presentActiveGoals(goals, '2026-12-27');
  assert.deepEqual(rows.map(row => row.id), ['goal-overdue', 'goal-today', 'goal-today-b', 'goal-later']);
  assert.deepEqual(rows.map(row => row.countdown), ['已过期 2 天', '今天截止', '今天截止', '剩余 14 天']);
  assert.deepEqual(rows.map(row => row.overdue), [true, false, false, false]);
  assert.deepEqual(presentActiveGoals([], '2026-12-27'), []);
  assert.deepEqual(presentActiveGoals(undefined, '2026-12-27'), []);
});

test('今天页显示进行中的目标，切到昨天隐藏，点击进入目标详情', () => {
  const { formatDate, shiftDate } = require('../miniprogram/lib/calendar');
  const realToday = formatDate(new Date());
  const base = new Date();
  base.setHours(12, 0, 0, 0);
  let sequence = 0;
  const goalStore = createGoalStore(createMemoryStorage(), { now: () => base, createId: () => `goal-home-${++sequence}` });
  const active = goalStore.createGoal({ title: '正在读的书', deadline: shiftDate(realToday, 2) });
  const finished = goalStore.createGoal({ title: '已结束的目标', deadline: realToday });
  goalStore.setGoalStatus(finished.id, 'completed', finished.revision);
  const store = createDiaryStore(createMemoryStorage());
  const navigations = [];
  const home = loadPage('pages/home/home.js', {
    getStore: () => store,
    getGoalStore: () => goalStore,
    globalData: {},
    requestSync() {}
  }, { navigateTo(options) { navigations.push(options.url); } });
  home.onLoad();
  home.onShow();
  assert.equal(home.data.isToday, true);
  assert.deepEqual(home.data.activeGoals.map(goal => goal.id), [active.id]);
  assert.equal(home.data.activeGoals[0].title, '正在读的书');
  assert.equal(home.data.activeGoals[0].countdown, '剩余 2 天');
  assert.equal(home.data.activeGoals[0].overdue, false);
  home.onPreviousDay();
  assert.equal(home.data.isToday, false);
  assert.deepEqual(home.data.activeGoals, []);
  home.onNextDay();
  assert.equal(home.data.isToday, true);
  assert.deepEqual(home.data.activeGoals.map(goal => goal.id), [active.id]);
  home.onOpenGoal({ currentTarget: { dataset: { id: active.id } } });
  assert.deepEqual(navigations, [`/pages/goal-detail/goal-detail?id=${encodeURIComponent(active.id)}`]);
});

test('没有进行中目标或缺少目标存储时不显示今天页目标', () => {
  const store = createDiaryStore(createMemoryStorage());
  const emptyGoals = createGoalStore(createMemoryStorage(), { now: () => new Date(2026, 11, 27, 12, 0, 0), createId: () => 'goal-empty' });
  const ended = emptyGoals.createGoal({ title: '已放弃', deadline: '2026-12-27' });
  emptyGoals.setGoalStatus(ended.id, 'abandoned', ended.revision);
  for (const app of [
    { getStore: () => store, getGoalStore: () => emptyGoals, globalData: {}, requestSync() {} },
    { getStore: () => store, globalData: {}, requestSync() {} }
  ]) {
    const home = loadPage('pages/home/home.js', app);
    home.onLoad();
    home.onShow();
    assert.deepEqual(home.data.activeGoals, []);
    assert.equal(home.data.error, '');
  }
});

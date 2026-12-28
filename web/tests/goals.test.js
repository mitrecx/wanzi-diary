import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../src/api';
import { exportArchive, importArchive } from '../src/backup';
import { DiaryError, normalize } from '../src/domain';
import { countdownLabel, deadlineFromDays, endedLabel, formatEndedTime, goalCalendarEvents, goalDayCountLimit, goalEventsOnDate, parseDayCount, presentActiveGoals, presentGoalEvent, remainingDays, validGoalRemote } from '../src/goal-domain';
import { GoalStore, activeGoalsOf, allReviewsOf, endedGoalsOf, goalPendingOf, reviewsOf } from '../src/goal-store';
import { MediaStore } from '../src/media';
import { IndexedRepository } from '../src/repository';
import { canonicalPath, parseRoute, routePath } from '../src/routes';
import { DiaryStore, SyncEngine } from '../src/store';

const identity = () => crypto.randomUUID();
const creation = () => new Date(2026, 11, 27, 12, 0, 0);

function setup(name = identity(), scope = 'server|alice') {
  let current = creation();
  const now = () => current;
  const repository = new IndexedRepository(scope, name);
  const api = { async uploadMedia(id) { return { id, width: 120, height: 80 }; }, async mediaBlob() { throw new Error('unused'); } };
  const store = new DiaryStore(repository, now);
  const goalStore = new GoalStore(repository, now);
  const media = new MediaStore(repository, api);
  return { repository, store, goalStore, media, scope, name, advance(ms) { current = new Date(current.getTime() + ms); } };
}

function conflictError(current) { return Object.assign(new DiaryError('CONFLICT', '记录发生冲突'), { current: structuredClone(current || null) }); }

function createGoalServer() {
  const goals = new Map();
  const reviews = new Map();
  const mutations = new Map();
  const pushLog = [];
  let sequence = 0;
  let loseNext = false;
  let nextConflict = null;
  function record(existing, mutation) {
    const stamp = new Date().toISOString();
    if (mutation.entityKind === 'goal') {
      const body = mutation.goal;
      return { kind: 'goal', id: mutation.entityId, revision: mutation.baseRevision + 1, sequence: ++sequence, deleted: false, review: null, goal: { id: mutation.entityId, title: body.title, deadline: body.deadline, status: body.status, endedAt: body.endedAt, revision: mutation.baseRevision + 1, createdAt: existing?.goal?.createdAt || body.createdAt, updatedAt: stamp } };
    }
    const body = mutation.review;
    return { kind: 'review', id: mutation.entityId, revision: mutation.baseRevision + 1, sequence: ++sequence, deleted: false, goal: null, review: { id: mutation.entityId, goalId: body.goalId, date: body.date, content: body.content, revision: mutation.baseRevision + 1, createdAt: existing?.review?.createdAt || body.createdAt, updatedAt: stamp } };
  }
  function tombstone(kind, existing) {
    const container = kind === 'goal' ? goals : reviews;
    const current = { kind, id: existing.id, revision: existing.revision + 1, sequence: ++sequence, deleted: true, goal: null, review: null };
    container.set(existing.id, current);
    return current;
  }
  const server = {
    goals, reviews, mutations, pushLog,
    loseNextResponse() { loseNext = true; },
    conflictNextPush(remote) { nextConflict = { mutate() { if (remote.kind === 'goal') goals.set(remote.id, structuredClone(remote)); else reviews.set(remote.id, structuredClone(remote)); }, remote }; },
    async pull() { return { entries: [], cursor: 0, hasMore: false }; },
    async push() { throw new Error('不应提交日记记录'); },
    async pullGoals(cursor) {
      const changes = [...goals.values(), ...reviews.values()].filter(change => change.sequence > cursor).sort((first, second) => first.sequence - second.sequence);
      const page = changes.slice(0, 2);
      return { changes: structuredClone(page), cursor: page.length ? page[page.length - 1].sequence : sequence, hasMore: changes.length > page.length };
    },
    async pushGoal(mutation) {
      pushLog.push(`${mutation.entityKind}:${mutation.entityId}`);
      if (mutations.has(mutation.mutationId)) return structuredClone(mutations.get(mutation.mutationId));
      if (nextConflict) {
        const pending = nextConflict; nextConflict = null;
        const current = pending.remote.kind === 'goal' ? goals.get(pending.remote.id) : reviews.get(pending.remote.id);
        throw conflictError(current);
      }
      if (mutation.entityKind === 'review' && !mutation.deleted) {
        const parent = goals.get(mutation.review.goalId);
        if (!parent || parent.deleted) throw Object.assign(new DiaryError('GOAL_DELETED', '目标已删除'), {});
      }
      const container = mutation.entityKind === 'goal' ? goals : reviews;
      const existing = container.get(mutation.entityId);
      if ((existing ? existing.revision : 0) !== mutation.baseRevision) throw conflictError(existing);
      let current;
      if (mutation.deleted) {
        current = tombstone(mutation.entityKind, existing);
        if (mutation.entityKind === 'goal') {
          for (const review of [...reviews.values()]) if (!review.deleted && review.review.goalId === mutation.entityId) tombstone('review', review);
        }
      } else {
        current = record(existing, mutation);
        container.set(mutation.entityId, current);
      }
      const response = { current: structuredClone(current) };
      mutations.set(mutation.mutationId, response);
      if (loseNext) { loseNext = false; throw new DiaryError('NETWORK', '响应丢失'); }
      return structuredClone(response);
    },
    externalGoal(goalId, patch) {
      const existing = goals.get(goalId);
      const updated = { ...existing, revision: existing.revision + 1, sequence: ++sequence, goal: { ...existing.goal, ...patch, revision: existing.revision + 1, updatedAt: new Date().toISOString() } };
      goals.set(goalId, updated);
      return structuredClone(updated);
    },
    externalDeleteGoal(goalId) {
      const existing = goals.get(goalId);
      const current = tombstone('goal', existing);
      for (const review of [...reviews.values()]) if (!review.deleted && review.review.goalId === goalId) tombstone('review', review);
      return structuredClone(current);
    },
    nextGoalRemote(goalId) { return structuredClone(goals.get(goalId)); }
  };
  return server;
}

describe('目标路由与领域规则', () => {
  it('目标路由可往返解析，非法目标路径回到今天', () => {
    expect(parseRoute('/goals')).toMatchObject({ view: 'goals', goal: { goalId: null, editing: false } });
    expect(canonicalPath(parseRoute('/goals'))).toBe('/goals');
    expect(canonicalPath(parseRoute('/goals/new'))).toBe('/goals/new');
    expect(parseRoute('/goals/goal-reading/edit').goal).toEqual({ goalId: 'goal-reading', editing: true });
    expect(canonicalPath(parseRoute('/goals/goal-reading'))).toBe('/goals/goal-reading');
    expect(routePath('goals')).toBe('/goals');
    expect(parseRoute('/goals/not-a-goal').view).toBe('journal');
  });
  it('今天页进行中目标只保留进行中并按截止日期、创建时间排序', () => {
    const make = (id, deadline, status = 'active', createdAt = '2026-12-20T08:00:00.000Z') => ({ id, title: id, deadline, status, endedAt: status === 'active' ? null : '2026-12-26T08:00:00.000Z', revision: 1, createdAt, updatedAt: createdAt });
    const goals = [
      make('goal-later', '2027-01-10'),
      make('goal-today', '2026-12-27', 'active', '2026-12-21T08:00:00.000Z'),
      make('goal-overdue', '2026-12-25'),
      make('goal-done', '2026-12-26', 'completed'),
      make('goal-today-b', '2026-12-27', 'active', '2026-12-22T08:00:00.000Z')
    ];
    const rows = presentActiveGoals(goals, '2026-12-27');
    expect(rows.map(row => row.id)).toEqual(['goal-overdue', 'goal-today', 'goal-today-b', 'goal-later']);
    expect(rows.map(row => row.countdown)).toEqual(['已过期 2 天', '今天截止', '今天截止', '剩余 14 天']);
    expect(rows.map(row => row.overdue)).toEqual([true, false, false, false]);
    expect(presentActiveGoals([], '2026-12-27')).toEqual([]);
  });
  it('剩余天数与状态标签覆盖今天、跨年和已结束', () => {
    const active = (deadline) => ({ id: 'goal-x', title: '目标', deadline, status: 'active', endedAt: null, revision: 1, createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z' });
    expect(countdownLabel(active('2026-12-28'), '2026-12-27')).toBe('剩余 1 天');
    expect(countdownLabel(active('2026-12-27'), '2026-12-27')).toBe('今天截止');
    expect(countdownLabel(active('2026-12-25'), '2026-12-27')).toBe('已过期 2 天');
    expect(countdownLabel(active('2027-01-01'), '2026-12-31')).toBe('剩余 1 天');
    expect(countdownLabel({ ...active('2026-12-25'), status: 'completed', endedAt: '2026-12-26T00:00:00.000Z' }, '2026-12-27')).toBe('已完成');
    const endedAt = new Date(2026, 11, 27, 8, 5).toISOString();
    expect(formatEndedTime(endedAt)).toBe('2026-12-27 08:05');
    expect(endedLabel({ ...active('2026-12-25'), status: 'completed', endedAt })).toBe('完成于 2026-12-27 08:05');
    expect(endedLabel({ ...active('2026-12-25'), status: 'abandoned', endedAt })).toBe('放弃于 2026-12-27 08:05');
    expect(endedLabel(active('2026-12-25'))).toBe('');
    expect(remainingDays('2028-03-01', '2028-02-28')).toBe(2);
    expect(parseDayCount('10')).toBe(10);
    expect(parseDayCount(goalDayCountLimit)).toBe(goalDayCountLimit);
    expect(parseDayCount(String(goalDayCountLimit + 1))).toBeNull();
    expect(parseDayCount('0')).toBe(0);
    expect(parseDayCount('1.5')).toBeNull();
    expect(parseDayCount('abc')).toBeNull();
    expect(deadlineFromDays(0, '2026-12-28')).toBe('2026-12-28');
    expect(deadlineFromDays(10, '2026-12-28')).toBe('2027-01-07');
    expect(deadlineFromDays(1, '2026-12-31')).toBe('2027-01-01');
    expect(() => validGoalRemote({ kind: 'goal', id: 'goal-x', revision: 1, sequence: 1, deleted: false, goal: null, review: null })).toThrow('版本不匹配');
  });
  it('目标日历事件覆盖创建、进行中截止与已结束事件', () => {
    const created = new Date(2026, 11, 20, 9, 30).toISOString();
    const ended = new Date(2026, 11, 25, 18, 5).toISOString();
    const active = { id: 'goal-active', title: '进行中', deadline: '2026-12-28', status: 'active', endedAt: null, revision: 1, createdAt: created, updatedAt: created };
    const completed = { id: 'goal-done', title: '已完成', deadline: '2027-01-01', status: 'completed', endedAt: ended, revision: 2, createdAt: created, updatedAt: ended };
    const events = goalCalendarEvents([active, completed]);
    expect(events.map(event => `${event.date}:${event.kind}:${event.goalId}`)).toEqual(['2026-12-20:created:goal-active', '2026-12-20:created:goal-done', '2026-12-25:ended:goal-done', '2026-12-28:deadline:goal-active']);
    expect(events.some(event => event.kind === 'deadline' && event.goalId === 'goal-done')).toBe(false);
    expect(goalEventsOnDate([active, completed], '2026-12-20', '2026-12-28').map(event => event.tag)).toEqual(['开始', '开始']);
    const deadlineView = presentGoalEvent(events.find(event => event.kind === 'deadline' && event.goalId === 'goal-active'), '2026-12-28');
    expect(deadlineView).toMatchObject({ tag: '截止', meta: '今天截止' });
    const endedView = presentGoalEvent(events.find(event => event.kind === 'ended'), '2026-12-28');
    expect(endedView).toMatchObject({ tag: '已完成', meta: '18:05' });
  });
});

describe('目标本机存储与备份', () => {
  it('保存目标与复盘、版本保护、状态流转和跨页面持久化', async () => {
    const name = identity();
    const { repository, goalStore, advance } = setup(name);
    await expect(goalStore.createGoal({ title: '  ', deadline: '2027-01-31' })).rejects.toMatchObject({ code: 'EMPTY_TITLE' });
    await expect(goalStore.createGoal({ title: '字'.repeat(41), deadline: '2027-01-31' })).rejects.toMatchObject({ code: 'TITLE_TOO_LONG' });
    await expect(goalStore.createGoal({ title: '目标', deadline: '2026-12-26' })).rejects.toMatchObject({ code: 'PAST_DEADLINE' });
    const goal = await goalStore.createGoal({ title: ' 读完三本书 ', deadline: '2027-01-31' });
    expect(goal.title).toBe('读完三本书');
    const second = await goalStore.createGoal({ title: '今天截止', deadline: '2026-12-27' });
    let state = await repository.read();
    expect(activeGoalsOf(state).map(item => item.title)).toEqual(['今天截止', '读完三本书']);
    await expect(goalStore.updateGoal(goal.id, { title: '旧版本', deadline: '2027-02-28' }, 99)).rejects.toMatchObject({ code: 'LOCAL_CONFLICT' });
    await goalStore.updateGoal(goal.id, { title: '读完六本书', deadline: '2027-02-28' }, state.goalItems[goal.id].version);
    state = await repository.read();
    await expect(goalStore.createReview(goal.id, '   ')).rejects.toMatchObject({ code: 'EMPTY_REVIEW' });
    await expect(goalStore.createReview(goal.id, '字'.repeat(1001))).rejects.toMatchObject({ code: 'REVIEW_TOO_LONG' });
    const first = await goalStore.createReview(goal.id, '开始阅读第一章');
    advance(1000);
    const secondReview = await goalStore.createReview(goal.id, '读完一半');
    state = await repository.read();
    expect(reviewsOf(state, goal.id).map(item => item.content)).toEqual(['读完一半', '开始阅读第一章']);
    await expect(goalStore.updateReview(first.id, '更新', 99)).rejects.toMatchObject({ code: 'LOCAL_CONFLICT' });
    await goalStore.updateReview(first.id, '开始阅读两章', state.goalItems[first.id].version);
    await goalStore.setGoalStatus(goal.id, 'completed', state.goalItems[goal.id].version);
    state = await repository.read();
    expect(endedGoalsOf(state).map(item => item.status)).toEqual(['completed']);
    expect(state.goalItems[goal.id].current.endedAt).toBe(new Date(creation().getTime() + 1000).toISOString());
    await expect(goalStore.createReview(goal.id, '结束后不能再记')).rejects.toMatchObject({ code: 'GOAL_ENDED' });
    await expect(goalStore.updateGoal(goal.id, { title: '不能修改', deadline: '2027-02-28' }, state.goalItems[goal.id].version)).rejects.toMatchObject({ code: 'GOAL_ENDED' });
    await expect(goalStore.setGoalStatus(goal.id, 'active', state.goalItems[goal.id].version)).rejects.toMatchObject({ code: 'GOAL_ENDED' });
    await expect(goalStore.removeGoal(goal.id, state.goalItems[goal.id].version)).rejects.toMatchObject({ code: 'GOAL_ENDED' });
    state = await repository.read();
    expect(state.goalItems[goal.id].current.status).toBe('completed');
    await goalStore.removeReview(secondReview.id, state.goalItems[secondReview.id].version);
    await goalStore.createReview(second.id, '随进行中目标删除的复盘');
    state = await repository.read();
    await goalStore.removeGoal(second.id, state.goalItems[second.id].version);
    const reopened = await new IndexedRepository('server|alice', name).read();
    expect(reopened.goalItems[goal.id].current.status).toBe('completed');
    expect(reopened.goalItems[second.id].current).toBeNull();
    expect(allReviewsOf(reopened).map(item => item.content)).toEqual(['开始阅读两章']);
    expect(goalPendingOf(reopened)).toBeGreaterThan(0);
    expect(activeGoalsOf(reopened)).toEqual([]);
  });

  it('备份包含目标和复盘，恢复不覆盖已有内容，旧备份与损坏备份都安全处理', async () => {
    const source = setup();
    await source.store.save({ type: 'diary', date: '2026-12-27', title: '', content: '备份日记', place: '', weather: '' }, 'diary:2026-12-27', 0);
    const goal = await source.goalStore.createGoal({ title: '备份目标', deadline: '2027-01-31' });
    await source.goalStore.createReview(goal.id, '备份复盘');
    const archive = await exportArchive(source.store, source.media, source.goalStore);
    const target = setup();
    expect(await importArchive(archive, target.store, target.media, target.goalStore)).toEqual({ imported: 3, skipped: 0 });
    let targetState = await target.repository.read();
    expect(targetState.goalItems[goal.id].current.title).toBe('备份目标');
    expect(reviewsOf(targetState, goal.id).map(item => item.content)).toEqual(['备份复盘']);
    expect(await importArchive(archive, target.store, target.media, target.goalStore)).toEqual({ imported: 0, skipped: 3 });
    const legacy = new Blob([JSON.stringify({ format: 'wanzi-diary', version: 1, entries: [] })], { type: 'application/json' });
    expect(await importArchive(legacy, target.store, target.media, target.goalStore)).toEqual({ imported: 0, skipped: 0 });
    const brokenGoal = { ...(await source.goalStore.exportBackup()) };
    brokenGoal.goalReviews = brokenGoal.goalReviews.map(item => ({ ...item, goalId: 'goal-missing' }));
    const broken = new Blob([JSON.stringify({ format: 'wanzi-diary', version: 1, entries: [{ id: 'diary:2026-12-26', type: 'diary', date: '2026-12-26', title: '', content: '不应导入', place: '', weather: '', attachments: [], revision: 1, createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z' }], ...brokenGoal })], { type: 'application/json' });
    const fresh = setup();
    await expect(importArchive(broken, fresh.store, fresh.media, fresh.goalStore)).rejects.toMatchObject({ code: 'INVALID_BACKUP' });
    expect((await fresh.repository.read()).items).toEqual({});
    expect((await fresh.repository.read()).goalItems).toEqual({});
  });
});

describe('Web 目标同步', () => {
  it('先上传目标再上传复盘，离线保存后在同步时合并，失败响应可幂等重试', async () => {
    const server = createGoalServer();
    const first = setup();
    const goal = await first.goalStore.createGoal({ title: '读完三本书', deadline: '2027-01-31' });
    await first.goalStore.createReview(goal.id, '第一章');
    const engine = new SyncEngine(first.store, server, () => false, null, first.goalStore);
    server.loseNextResponse();
    await engine.sync();
    expect(engine.error).toMatch(/响应丢失/);
    expect(goalPendingOf(await first.repository.read())).toBe(2);
    await engine.sync();
    expect(engine.error).toBe('');
    expect(goalPendingOf(await first.repository.read())).toBe(0);
    expect(server.goals.size).toBe(1);
    expect(server.reviews.size).toBe(1);
    const firstReview = server.pushLog.findIndex(entry => entry.startsWith('review:'));
    expect(firstReview).toBeGreaterThan(0);
    expect(server.pushLog.slice(0, firstReview).every(entry => entry.startsWith('goal:'))).toBe(true);
    const second = setup();
    const secondEngine = new SyncEngine(second.store, server, () => false, null, second.goalStore);
    await secondEngine.sync();
    expect((await second.repository.read()).goalItems[goal.id].current.title).toBe('读完三本书');
    const secondReview = await second.goalStore.createReview(goal.id, '第二章');
    await secondEngine.sync();
    await engine.sync();
    expect(reviewsOf(await first.repository.read(), goal.id).map(item => item.content).sort()).toEqual(['第一章', '第二章']);
    expect(secondReview.goalId).toBe(goal.id);
  });

  it('远端更新优先并在 Web 自动采用，推送冲突回传云端版本时也保持一致', async () => {
    const server = createGoalServer();
    const device = setup();
    const goal = await device.goalStore.createGoal({ title: '最初目标', deadline: '2027-01-31' });
    const engine = new SyncEngine(device.store, server, () => false, null, device.goalStore);
    await engine.sync();
    await device.goalStore.updateGoal(goal.id, { title: 'Web 本机编辑', deadline: '2027-01-31' }, (await device.repository.read()).goalItems[goal.id].version);
    server.externalGoal(goal.id, { title: '小程序上的新内容' });
    await engine.sync();
    expect(engine.notice).toContain('小程序');
    let state = await device.repository.read();
    expect(state.goalItems[goal.id].current.title).toBe('小程序上的新内容');
    expect(goalPendingOf(state)).toBe(0);
    await device.goalStore.updateGoal(goal.id, { title: 'Web 再次编辑', deadline: '2027-01-31' }, state.goalItems[goal.id].version);
    const remote = server.externalGoal(goal.id, { title: '小程序抢先更新', deadline: '2027-02-28' });
    server.conflictNextPush(remote);
    await engine.sync();
    expect(engine.notice).toContain('小程序');
    state = await device.repository.read();
    expect(state.goalItems[goal.id].current.title).toBe('小程序抢先更新');
    expect(state.goalItems[goal.id].current.deadline).toBe('2027-02-28');
    expect(goalPendingOf(state)).toBe(0);
  });

  it('删除目标同步删除复盘；目标已被远端删除时，待上传复盘不会卡住或复活', async () => {
    const server = createGoalServer();
    const device = setup();
    const goal = await device.goalStore.createGoal({ title: '将被删除', deadline: '2027-01-31' });
    await device.goalStore.createReview(goal.id, '旧复盘');
    const engine = new SyncEngine(device.store, server, () => false, null, device.goalStore);
    await engine.sync();
    let state = await device.repository.read();
    await device.goalStore.removeGoal(goal.id, state.goalItems[goal.id].version);
    await engine.sync();
    expect(server.goals.get(goal.id).deleted).toBe(true);
    expect([...server.reviews.values()][0].deleted).toBe(true);
    state = await device.repository.read();
    expect(state.goalItems[goal.id].current).toBeNull();
    expect(allReviewsOf(state)).toEqual([]);

    const other = setup();
    const otherGoal = await other.goalStore.createGoal({ title: '远端删除目标', deadline: '2027-01-31' });
    const otherEngine = new SyncEngine(other.store, server, () => false, null, other.goalStore);
    await otherEngine.sync();
    server.externalDeleteGoal(otherGoal.id);
    await other.goalStore.createReview(otherGoal.id, '离线时写的复盘');
    await otherEngine.sync();
    expect(otherEngine.error).toBe('');
    const finalState = await other.repository.read();
    expect(finalState.goalItems[otherGoal.id].current).toBeNull();
    expect(allReviewsOf(finalState)).toEqual([]);
    expect(goalPendingOf(finalState)).toBe(0);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('目标接口请求', () => {
  it('通过同源接口拉取和提交目标，并携带 CSRF 与账号绑定', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ changes: [], cursor: 3, hasMore: false }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const api = new Api(); api.csrfToken = 'csrf-private'; api.userId = 'alice';
    await api.pullGoals(3);
    expect(fetch.mock.calls[0][0]).toBe('/wanzi-api/v1/goals/sync/pull?after=3&limit=50');
    expect(fetch.mock.calls[0][1].headers['X-Wanzi-CSRF']).toBe('csrf-private');
    expect(fetch.mock.calls[0][1].headers['X-Wanzi-User']).toBe('alice');
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ current: { kind: 'goal', id: 'goal-x', revision: 1, sequence: 1, deleted: false, goal: null, review: null } }), { status: 200 }));
    const mutation = { mutationId: 'mutation-1', entityKind: 'goal', entityId: 'goal-x', baseRevision: 0, deleted: false, goal: { title: '目标', deadline: '2027-01-31', status: 'active', endedAt: null, createdAt: '2026-12-27T00:00:00.000Z' } };
    await api.pushGoal(mutation);
    expect(fetch.mock.calls[1][0]).toBe('/wanzi-api/v1/goals/sync/push');
    expect(fetch.mock.calls[1][1].method).toBe('POST');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(mutation);
  });
});

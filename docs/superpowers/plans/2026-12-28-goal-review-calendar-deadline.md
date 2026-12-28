# 目标复盘创建记录、日历目标事件与截止日期联动实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有目标功能上补充复盘创建记录、日历目标事件展示，以及截止日期与剩余天数的双行联动输入。

**Architecture:** 数据模型、同步协议和备份格式保持不变。目标日历事件与展示逻辑写在两端各自的 goal 领域模块中，日历页只负责聚合与渲染；目标编辑页用本地日期和天数状态互相推导，保留过期目标只改标题的兼容路径。

**Tech Stack:** 微信原生小程序（CommonJS + WXML/WXSS，Node test runner）、React 19 + TypeScript + Vite（Vitest）。

## Global Constraints

- 只在 `eric/goal-review-calendar-deadline` 分支修改；不新增数据库迁移、接口或同步字段。
- 日期按设备本地时区计算；`YYYY-MM-DD` 日期字符串比较保持现有规则。
- 天数合法范围改为 0–3650 的整数，0 表示今天截止；日期选择范围为今天至今天 + 3650 天。
- 复盘记录条数包含创建记录与结束记录；创建记录不可编辑删除。
- 日历中截止事件仅针对进行中目标；创建事件针对全部目标；结束事件针对已结束目标。
- 新增文案与文档使用中文；保持现有代码风格，不顺带重构。

---

### Task 1: 目标领域规则：允许 0 天、派生日历事件、月历目标标记

**Files:**
- Modify: `miniprogram/lib/goal-store.js`
- Modify: `miniprogram/lib/calendar.js`
- Modify: `web/src/goal-domain.ts`
- Test: `tests/goals.test.cjs`
- Test: `tests/calendar.test.cjs`
- Test: `web/tests/goals.test.js`

**Interfaces:**
- Produces（小程序 `goal-store.js` 导出）:
  - `parseDayCount(value)`：接受 `0`–`3650` 整数字符串/数字，非法返回 `null`。
  - `goalCalendarEvents(goals)` → `[{ key, goalId, title, date, kind, status, deadline, endedAt }]`，按日期、`created`→`deadline`→`ended`、截止日期、目标 ID 排序。
  - `goalEventsOnDate(goals, date, today)` → 带 `tag`、`meta` 的当天事件数组。
  - `presentGoalEvent(event, today)` → `{ ...event, tag, meta }`。
- Produces（`calendar.js`）：`createMonthGrid(month, today, summaries, goalDates = [])`，日期格新增 `hasGoal`。
- Produces（Web `goal-domain.ts` 导出）：
  - `GoalCalendarEvent`、`GoalCalendarEventView` 类型。
  - `goalCalendarEvents(goals: Goal[])`、`goalEventsOnDate(goals: Goal[], date: string, current: string)`、`presentGoalEvent(event: GoalCalendarEvent, current: string)`。
  - `countdownLabel(goal: Pick<Goal, 'status' | 'deadline'>, current: string)` 放宽入参类型。

- [ ] **Step 1: 写失败测试**

在 `tests/goals.test.cjs` 顶部导入行加入新导出：

```js
const { createGoalStore, countdownLabel, remainingDays, endedLabel, formatEndedTime, parseDayCount, deadlineFromDays, goalCalendarEvents, goalEventsOnDate, presentGoalEvent } = require('../miniprogram/lib/goal-store');
```

把现有 `assert.equal(parseDayCount('0'), null);` 改为：

```js
  assert.equal(parseDayCount('0'), 0);
  assert.equal(deadlineFromDays(0, '2026-12-28'), '2026-12-28');
```

在 `tests/goals.test.cjs` 的「剩余天数与状态标签…」测试后加入：

```js
test('目标日历事件包含创建、进行中截止与已结束事件', () => {
  const created = new Date(2026, 11, 20, 9, 30).toISOString();
  const ended = new Date(2026, 11, 25, 18, 5).toISOString();
  const active = { id: 'goal-active', title: '进行中', deadline: '2026-12-28', status: 'active', endedAt: null, revision: 1, createdAt: created, updatedAt: created };
  const completed = { id: 'goal-done', title: '已完成', deadline: '2027-01-01', status: 'completed', endedAt: ended, revision: 2, createdAt: created, updatedAt: ended };
  const events = goalCalendarEvents([active, completed]);
  assert.deepEqual(events.map(event => `${event.date}:${event.kind}:${event.goalId}`), ['2026-12-20:created:goal-active', '2026-12-20:created:goal-done', '2026-12-25:ended:goal-done', '2026-12-28:deadline:goal-active']);
  assert.equal(events.some(event => event.kind === 'deadline' && event.goalId === 'goal-done'), false);
  const day = goalEventsOnDate([active, completed], '2026-12-20', '2026-12-28');
  assert.deepEqual(day.map(event => event.tag), ['创建', '创建']);
  assert.deepEqual(day.map(event => event.meta), ['截止 2026-12-28', '截止 2027-01-01']);
  const deadlineView = presentGoalEvent(events.find(event => event.kind === 'deadline'), '2026-12-28');
  assert.equal(deadlineView.tag, '截止');
  assert.equal(deadlineView.meta, '今天截止');
  const endedView = presentGoalEvent(events.find(event => event.kind === 'ended'), '2026-12-28');
  assert.equal(endedView.tag, '已完成');
  assert.equal(endedView.meta, '18:05');
});
```

在 `tests/calendar.test.cjs` 加入：

```js
test('月历日期格标记目标事件日期', () => {
  const grid = createMonthGrid('2026-12', '2026-12-23', [], ['2026-12-23', '2027-01-02']);
  assert.equal(grid.find(cell => cell.date === '2026-12-23').hasGoal, true);
  assert.equal(grid.find(cell => cell.date === '2026-12-24').hasGoal, false);
  assert.equal(grid.find(cell => cell.date === '2027-01-02').hasGoal, true);
});
```

在 `web/tests/goals.test.js` 导入行加入 `goalCalendarEvents, goalEventsOnDate, presentGoalEvent`；把 `expect(parseDayCount('0')).toBeNull();` 改为：

```js
    expect(parseDayCount('0')).toBe(0);
    expect(deadlineFromDays(0, '2026-12-28')).toBe('2026-12-28');
```

在 `describe('目标路由与领域规则', ...)` 中加入：

```js
  it('目标日历事件覆盖创建、进行中截止与已结束事件', () => {
    const created = new Date(2026, 11, 20, 9, 30).toISOString();
    const ended = new Date(2026, 11, 25, 18, 5).toISOString();
    const active = { id: 'goal-active', title: '进行中', deadline: '2026-12-28', status: 'active', endedAt: null, revision: 1, createdAt: created, updatedAt: created };
    const completed = { id: 'goal-done', title: '已完成', deadline: '2027-01-01', status: 'completed', endedAt: ended, revision: 2, createdAt: created, updatedAt: ended };
    const events = goalCalendarEvents([active, completed]);
    expect(events.map(event => `${event.date}:${event.kind}:${event.goalId}`)).toEqual(['2026-12-20:created:goal-active', '2026-12-20:created:goal-done', '2026-12-25:ended:goal-done', '2026-12-28:deadline:goal-active']);
    expect(goalEventsOnDate([active, completed], '2026-12-20', '2026-12-28').map(event => event.tag)).toEqual(['创建', '创建']);
    const deadlineView = presentGoalEvent(events.find(event => event.kind === 'deadline'), '2026-12-28');
    expect(deadlineView).toMatchObject({ tag: '截止', meta: '今天截止' });
    const endedView = presentGoalEvent(events.find(event => event.kind === 'ended'), '2026-12-28');
    expect(endedView).toMatchObject({ tag: '已完成', meta: '18:05' });
  });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/goals.test.cjs tests/calendar.test.cjs`
Expected: FAIL（`parseDayCount('0')` 仍为 null，`hasGoal` 未定义，新增导出未定义）

Run: `npm run test:web -- --run web/tests/goals.test.js`
Expected: FAIL（`goalCalendarEvents` 未导出等）

- [ ] **Step 3: 实现小程序领域函数**

`miniprogram/lib/goal-store.js` 中把 `parseDayCount` 改为：

```js
function parseDayCount(value) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) return null;
  const days = Number(text);
  return Number.isSafeInteger(days) && days >= 0 && days <= DAY_COUNT_LIMIT ? days : null;
}
```

在 `countdownLabel` 后加入：

```js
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
    if (goal.status === 'active') {
      events.push({ key: `${goal.id}:deadline`, goalId: goal.id, title: goal.title, date: goal.deadline, kind: 'deadline', status: goal.status, deadline: goal.deadline, endedAt: null });
    } else {
      const endedDate = localDateOf(goal.endedAt);
      if (endedDate) events.push({ key: `${goal.id}:ended`, goalId: goal.id, title: goal.title, date: endedDate, kind: 'ended', status: goal.status, deadline: goal.deadline, endedAt: goal.endedAt });
    }
  });
  return events.sort((first, second) => first.date.localeCompare(second.date) || EVENT_ORDER[first.kind] - EVENT_ORDER[second.kind] || first.deadline.localeCompare(second.deadline) || first.goalId.localeCompare(second.goalId));
}

function presentGoalEvent(event, today = formatDate(new Date())) {
  if (event.kind === 'created') return { ...event, tag: '创建', meta: `截止 ${event.deadline}` };
  if (event.kind === 'deadline') return { ...event, tag: '截止', meta: countdownLabel({ status: 'active', deadline: event.deadline }, today) };
  return { ...event, tag: statusLabel(event.status), meta: formatEndedTime(event.endedAt).slice(11) };
}

function goalEventsOnDate(goals = [], date, today = formatDate(new Date())) {
  return goalCalendarEvents(goals).filter(event => event.date === date).map(event => presentGoalEvent(event, today));
}
```

更新 `module.exports`，加入 `goalCalendarEvents, goalEventsOnDate, presentGoalEvent`。

`miniprogram/lib/calendar.js` 中把 `createMonthGrid` 改为：

```js
function createMonthGrid(month, today = formatDate(new Date()), summaries = [], goalDates = []) {
  const first = utcDate(`${month}-01`);
  const offset = (first.getUTCDay() + 6) % 7;
  const [year, monthNumber] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const length = Math.max(35, Math.ceil((offset + days) / 7) * 7);
  const summaryMap = {};
  summaries.forEach(summary => { summaryMap[summary.date] = summary; });
  const goalSet = new Set(goalDates || []);
  return Array.from({ length }, (_, index) => {
    const date = shiftDate(`${month}-01`, index - offset);
    const summary = summaryMap[date] || {};
    return {
      date,
      day: Number(date.slice(8)),
      inMonth: date.slice(0, 7) === month,
      isToday: date === today,
      isFuture: date > today,
      hasDiary: Boolean(summary.hasDiary),
      momentCount: summary.momentCount || 0,
      hasGoal: goalSet.has(date)
    };
  });
}
```

- [ ] **Step 4: 实现 Web 领域函数**

`web/src/goal-domain.ts` 中把 `parseDayCount` 的 `days >= 1` 改为 `days >= 0`；把 `countdownLabel` 入参改为 `goal: Pick<Goal, 'status' | 'deadline'>`；在文件末尾加入：

```ts
export type GoalCalendarKind = 'created' | 'deadline' | 'ended';
export interface GoalCalendarEvent {
  key: string;
  goalId: string;
  title: string;
  date: string;
  kind: GoalCalendarKind;
  status: GoalStatus;
  deadline: string;
  endedAt: string | null;
}
export interface GoalCalendarEventView extends GoalCalendarEvent { tag: string; meta: string }

const eventOrder: Record<GoalCalendarKind, number> = { created: 0, deadline: 1, ended: 2 };

function localDateOf(value: string): string {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function goalCalendarEvents(goals: Goal[]): GoalCalendarEvent[] {
  const events: GoalCalendarEvent[] = [];
  goals.forEach(goal => {
    const createdDate = localDateOf(goal.createdAt);
    if (createdDate) events.push({ key: `${goal.id}:created`, goalId: goal.id, title: goal.title, date: createdDate, kind: 'created', status: goal.status, deadline: goal.deadline, endedAt: null });
    if (goal.status === 'active') {
      events.push({ key: `${goal.id}:deadline`, goalId: goal.id, title: goal.title, date: goal.deadline, kind: 'deadline', status: goal.status, deadline: goal.deadline, endedAt: null });
    } else {
      const endedDate = localDateOf(goal.endedAt || '');
      if (endedDate) events.push({ key: `${goal.id}:ended`, goalId: goal.id, title: goal.title, date: endedDate, kind: 'ended', status: goal.status, deadline: goal.deadline, endedAt: goal.endedAt });
    }
  });
  return events.sort((first, second) => first.date.localeCompare(second.date) || eventOrder[first.kind] - eventOrder[second.kind] || first.deadline.localeCompare(second.deadline) || first.goalId.localeCompare(second.goalId));
}

export function presentGoalEvent(event: GoalCalendarEvent, current: string): GoalCalendarEventView {
  if (event.kind === 'created') return { ...event, tag: '创建', meta: `截止 ${event.deadline}` };
  if (event.kind === 'deadline') return { ...event, tag: '截止', meta: countdownLabel({ status: 'active', deadline: event.deadline }, current) };
  return { ...event, tag: statusLabel(event.status), meta: formatEndedTime(event.endedAt || '').slice(11) };
}

export function goalEventsOnDate(goals: Goal[], date: string, current: string): GoalCalendarEventView[] {
  return goalCalendarEvents(goals).filter(event => event.date === date).map(event => presentGoalEvent(event, current));
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test tests/goals.test.cjs tests/calendar.test.cjs`
Expected: PASS
Run: `npm run test:web`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add miniprogram/lib/goal-store.js miniprogram/lib/calendar.js web/src/goal-domain.ts tests/goals.test.cjs tests/calendar.test.cjs web/tests/goals.test.js
git commit -m "feat: 目标领域规则支持日历事件与零天截止"
```

---

### Task 2: 目标详情复盘时间线显示创建记录

**Files:**
- Modify: `miniprogram/pages/goal-detail/goal-detail.js`
- Modify: `miniprogram/pages/goal-detail/goal-detail.wxml`
- Modify: `miniprogram/pages/goal-detail/goal-detail.wxss`
- Modify: `web/src/Goals.tsx`
- Modify: `web/src/goals.css`
- Test: `tests/goals.test.cjs`

**Interfaces:**
- Consumes: 小程序 `formatEndedTime`（已由 `goal-store.js` 导出）；Web `formatEndedTime`（已由 `goal-domain.ts` 导出）。
- Produces: 小程序详情页 `goal.createdLabel` 与 `reviewTotal = reviews.length + 1 + (endedLabel ? 1 : 0)`；Web `GoalDetail` 同样在列表首位渲染创建记录并计数。

- [ ] **Step 1: 更新失败测试**

在 `tests/goals.test.cjs` 的「目标列表、详情与编辑页…」测试中更新详情相关断言：

```js
  detail.onLoad({ id: active.id });
  detail.onShow();
  assert.equal(detail.data.goal.countdown, '剩余 1 天');
  assert.equal(detail.data.goal.endedLabel, '');
  assert.equal(detail.data.goal.createdLabel, '2026-12-27 12:00');
  assert.equal(detail.data.reviewTotal, 1);
  ...
  assert.equal(detail.data.reviews.length, 1);
  assert.equal(detail.data.reviews[0].content, '第一次复盘');
  assert.equal(detail.data.reviewTotal, 2);
  ...
  assert.equal(detail.data.reviews.length, 1);
  assert.equal(detail.data.reviewTotal, 3);
  ...
  assert.equal(detail.data.reviews.length, 0);
  assert.equal(detail.data.reviewTotal, 2);
  assert.equal(detail.data.goal.endedLabel, '完成于 2026-12-27 12:00');
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/goals.test.cjs --test-name-pattern 目标列表`
Expected: FAIL（`createdLabel` 为 undefined，`reviewTotal` 仍为 0）

- [ ] **Step 3: 实现小程序详情页**

`miniprogram/pages/goal-detail/goal-detail.js` 导入行加入 `formatEndedTime`：

```js
const { countdownLabel, statusLabel, endedLabel, formatEndedTime, REVIEW_LIMIT } = require('../../lib/goal-store');
```

`refresh` 中修改：

```js
      const decoratedGoal = { ...goal, countdown: countdownLabel(goal, today), statusLabel: statusLabel(goal.status), endedLabel: endedLabel(goal), createdLabel: formatEndedTime(goal.createdAt), overdue: goal.status === 'active' && goal.deadline < today, active: goal.status === 'active' };
      this.setData({
        today,
        notFound: false,
        goal: decoratedGoal,
        reviews,
        reviewTotal: reviews.length + 1 + (decoratedGoal.endedLabel ? 1 : 0),
        editingReviewId: editingStillExists ? this.data.editingReviewId : '',
        error: ''
      });
```

`goal-detail.wxml` 中把复盘列表区域替换为：

```xml
    <view class="section-heading"><text class="section-title">复盘记录 <text class="section-meta">{{reviewTotal}}</text></text></view>
    <view wx:if="{{goal}}" class="review-list">
      <view class="review-entry review-created"><text class="review-created-text">创建于 {{goal.createdLabel}}</text></view>
      <view wx:for="{{reviews}}" wx:key="id" class="review-entry">
        <view class="review-head"><text class="review-date">{{item.date}}</text><view class="review-actions"><button wx:if="{{!item.editing}}" class="text-button" data-id="{{item.id}}" bindtap="onStartEdit">编辑</button><button wx:if="{{!item.editing}}" class="text-button danger-text" data-id="{{item.id}}" bindtap="onDeleteReview">删除</button></view></view>
        <block wx:if="{{item.editing}}">
          <textarea class="review-input edit-input" value="{{editDraft}}" placeholder="修改复盘内容" placeholder-class="review-placeholder" maxlength="-1" bindinput="onEditInput" aria-label="编辑复盘内容" />
          <view class="composer-foot"><text class="composer-count {{editLength > 1000 ? 'over-limit' : ''}}">{{editLength}} / 1000</text><view class="edit-buttons"><button class="secondary-button" bindtap="onCancelEdit">取消</button><button class="primary-button" disabled="{{!canSaveEdit}}" bindtap="onSaveEdit">保存</button></view></view>
        </block>
        <text wx:else class="review-content">{{item.content}}</text>
      </view>
      <view wx:if="{{goal.endedLabel}}" class="review-entry review-ended"><view class="review-ended-line"><text class="goal-ended-tag {{goal.status}}">{{goal.statusLabel}}</text><text class="review-ended-text">{{goal.endedLabel}}</text></view></view>
      <view wx:if="{{!reviews.length && !goal.endedLabel}}" class="review-entry review-empty"><text class="review-empty-text">还没有复盘记录。偶尔写下进展，回看时会更有头绪。</text></view>
    </view>
```

`goal-detail.wxss` 加入：

```css
.review-created::before { background: #7C6B9B; }
.review-created-text { display: block; line-height: 1.85; font-size: 15px; color: #233E35; margin-top: 2px; }
.review-entry.review-empty::before { display: none; }
.review-empty-text { display: block; color: #7D847B; font-size: 13px; line-height: 1.9; margin-top: 2px; }
```

- [ ] **Step 4: 实现 Web 目标详情**

`web/src/Goals.tsx` 的 `GoalDetail` 中把复盘区替换为：

```tsx
    <section className="goal-reviews" aria-label="复盘记录">
      <h2 className="goal-section-title">复盘记录 <span>{reviews.length + 1 + (endedText ? 1 : 0)}</span></h2>
      <div className="review-list">
        <article className="review-entry review-created"><p className="review-created-text">创建于 {formatEndedTime(goal.createdAt)}</p></article>
        {reviews.map(review => <article key={review.id} className="review-entry">
          <header className="review-head"><time dateTime={review.date}>{review.date}</time>{editId !== review.id && <span className="review-actions"><button type="button" className="text-button" onClick={() => { setEditId(review.id); setEditDraft(review.content); setError(''); }}>编辑</button><button type="button" className="text-button danger" onClick={() => removeReview(review)}>删除</button></span>}</header>
          {editId === review.id ? <form onSubmit={event => { event.preventDefault(); void saveEdit(review); }}>
            <label className="sr-only" htmlFor={`edit-${review.id}`}>编辑复盘内容</label>
            <textarea id={`edit-${review.id}`} value={editDraft} rows={4} onChange={event => setEditDraft(event.target.value)} disabled={working} />
            <div className="review-composer-foot"><small className={chars(editDraft) > reviewLimit ? 'danger' : ''}>{chars(editDraft)} / {reviewLimit}</small><span className="button-row"><button type="button" className="secondary" onClick={() => { setEditId(''); setEditDraft(''); setError(''); }} disabled={working}>取消</button><button type="submit" className="primary" disabled={working || !editDraft.trim() || chars(editDraft) > reviewLimit}>保存</button></span></div>
          </form> : <p className="review-content">{review.content}</p>}
        </article>)}
        {endedText && <article className="review-entry review-ended"><p className="review-ended-text"><span className={`goal-ended-tag ${goal.status}`}>{statusLabel(goal.status)}</span>{endedText}</p></article>}
        {!reviews.length && !endedText && <article className="review-entry review-empty"><p className="review-empty-text">还没有复盘记录。偶尔写下进展，回看时会更有头绪。</p></article>}
      </div>
    </section>
```

`web/src/Goals.tsx` 顶部导入行加入 `formatEndedTime`：

```ts
import { countdownLabel, deadlineFromDays, endedLabel, formatEndedTime, goalDayCountLimit, goalTitleLimit, parseDayCount, remainingDays, reviewLimit, statusLabel } from './goal-domain';
```

`web/src/goals.css` 加入：

```css
.review-entry.review-created::before { background: #7c6b9b; }
.review-created-text { margin: 2px 0 0; line-height: 1.9; font-size: 15px; color: var(--ink); }
.review-entry.review-empty::before { display: none; }
.review-empty-text { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.9; }
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test tests/goals.test.cjs`
Expected: PASS
Run: `npm run build:web`
Expected: PASS（类型检查通过）

- [ ] **Step 6: 提交**

```bash
git add miniprogram/pages/goal-detail web/src/Goals.tsx web/src/goals.css tests/goals.test.cjs
git commit -m "feat: 目标复盘时间线显示创建记录"
```

---

### Task 3: 日历页展示目标事件

**Files:**
- Modify: `miniprogram/pages/calendar/calendar.js`
- Modify: `miniprogram/pages/calendar/calendar.wxml`
- Modify: `miniprogram/pages/calendar/calendar.wxss`
- Modify: `web/src/App.tsx`
- Modify: `web/src/styles.css`
- Test: `tests/calendar.test.cjs`

**Interfaces:**
- Consumes: `goalCalendarEvents`, `presentGoalEvent`（Task 1）；小程序 `getApp().getGoalStore`（可能不存在）；Web `goalsOf(state)`（已在 `goal-store.ts` 导出）。
- Produces: 小程序日历页数据新增 `goals`（当天事件视图数组）、`goalDates`、`maxMonth`；新增 `onOpenGoal`，`changeMonth` 限制在未来目标截止月份内。Web `Calendar` 新增必填 props `goals: Goal[]` 与 `onOpenGoal: (goalId: string) => void`。

- [ ] **Step 1: 写失败测试**

在 `tests/calendar.test.cjs` 加入：

```js
test('日历页展示目标创建、截止与结束事件，支持未来截止月份并跳转目标', () => {
  const { formatDate, shiftMonth, shiftDate } = require('../miniprogram/lib/calendar');
  const { createGoalStore, remainingDays } = require('../miniprogram/lib/goal-store');
  const now = new Date();
  const today = formatDate(now);
  const nextMonth = shiftMonth(today.slice(0, 7), 1);
  const futureDeadline = `${nextMonth}-15`;
  const diaryStore = createDiaryStore(createMemoryStorage());
  let goalSeq = 0;
  const goalStore = createGoalStore(createMemoryStorage(), { now: () => now, createId: () => `goal-calendar-${++goalSeq}` });
  const active = goalStore.createGoal({ title: '进行中目标', deadline: futureDeadline });
  const completed = goalStore.createGoal({ title: '已完成目标', deadline: shiftDate(today, 5) });
  goalStore.setGoalStatus(completed.id, 'completed', 1);
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  let opened = '';
  const page = loadPage('pages/calendar/calendar.js', { getStore: () => diaryStore, getGoalStore: () => goalStore, globalData: {} }, { navigateTo(options) { opened = options.url; } });
  page.onLoad();
  page.onShow();
  assert.equal(page.data.grid.find(cell => cell.date === today).hasGoal, true);
  assert.deepEqual(page.data.goals.map(item => item.tag), ['创建', '创建', '已完成']);
  assert.equal(page.data.goals.find(item => item.tag === '已完成').meta, time);
  assert.equal(page.data.canNext, true);
  const plainFuture = shiftDate(today, 1) === futureDeadline ? shiftDate(today, 2) : shiftDate(today, 1);
  page.onSelectDay({ currentTarget: { dataset: { date: plainFuture } } });
  assert.equal(page.data.selectedDate, today);
  page.onSelectDay({ currentTarget: { dataset: { date: futureDeadline } } });
  assert.equal(page.data.selectedDate, futureDeadline);
  assert.equal(page.data.month, nextMonth);
  assert.deepEqual(page.data.goals.map(item => item.tag), ['截止']);
  assert.equal(page.data.goals[0].meta, `剩余 ${remainingDays(futureDeadline, today)} 天`);
  assert.equal(page.data.canNext, false);
  page.onNextMonth();
  assert.equal(page.data.month, nextMonth);
  page.onOpenGoal({ currentTarget: { dataset: { id: active.id } } });
  assert.equal(opened, `/pages/goal-detail/goal-detail?id=${encodeURIComponent(active.id)}`);
  page.onPreviousMonth();
  assert.equal(page.data.month, today.slice(0, 7));
  assert.equal(page.data.selectedDate, today);
  assert.equal(page.data.canNext, true);
  page.onNextMonth();
  assert.equal(page.data.month, nextMonth);
  assert.equal(page.data.selectedDate, futureDeadline);
  assert.equal(page.data.canNext, false);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/calendar.test.cjs --test-name-pattern 日历页展示目标`
Expected: FAIL（`page.data.goals` 未定义或 `hasGoal` 不存在）

- [ ] **Step 3: 实现小程序日历页**

`miniprogram/pages/calendar/calendar.js` 完整替换为：

```js
const { formatDate, dateParts, dateLabel, createMonthGrid, shiftMonth, canCreateDate } = require('../../lib/calendar');
const { goalCalendarEvents, presentGoalEvent } = require('../../lib/goal-store');
const { presentEntry, openEditor, protectPage } = require('../../lib/presentation');

function maxGoalMonth(goals, today) {
  const months = goals.filter(goal => goal.status === 'active').map(goal => goal.deadline.slice(0, 7));
  return months.reduce((latest, value) => value > latest ? value : latest, today.slice(0, 7));
}

Page({
  data: { month: '', monthLabel: '', today: '', selectedDate: '', selectedLabel: '', isToday: true, canCreate: true, grid: [], weekdays: ['一', '二', '三', '四', '五', '六', '日'], diary: null, moments: [], goals: [], goalDates: [], maxMonth: '', collapsed: {}, overflowing: {}, recordedDays: 0, canNext: false, error: '' },
  onLoad() { const today = formatDate(new Date()); this.setData({ month: today.slice(0, 7), selectedDate: today, today, maxMonth: today.slice(0, 7) }); },
  onShow() { protectPage(); this.refresh(); if (getApp().requestSync) getApp().requestSync(); },
  readGoals() {
    const goalStore = getApp().getGoalStore ? getApp().getGoalStore() : null;
    return goalStore ? goalStore.listGoals() : [];
  },
  refresh() {
    const today = formatDate(new Date());
    try {
      const store = getApp().getStore();
      const goals = this.readGoals();
      const allEvents = goalCalendarEvents(goals).map(event => presentGoalEvent(event, today));
      const goalDates = Array.from(new Set(allEvents.map(event => event.date)));
      const maxMonth = maxGoalMonth(goals, today);
      const month = this.data.month || today.slice(0, 7);
      const summaries = store.listMonth(month);
      const selectedDate = this.data.selectedDate || today;
      const day = store.listDay(selectedDate);
      const [year, monthNumber] = month.split('-').map(Number);
      const moments = day.moments.slice().sort((first, second) => second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
      const media = getApp().getMedia ? getApp().getMedia() : null;
      const collapsed = this.data.collapsed || {};
      const overflowing = this.data.overflowing || {};
      const decorate = entry => entry ? { ...entry, collapsed: Boolean(collapsed[entry.id]), canCollapse: Boolean(overflowing[entry.id]) } : entry;
      const diary = decorate(presentEntry(day.diary, media));
      const presented = moments.map(entry => decorate(presentEntry(entry, media)));
      const selectedGoals = allEvents.filter(event => event.date === selectedDate);
      this.setData({ today, month, monthLabel: `${year}年 ${monthNumber}月`, grid: createMonthGrid(month, today, summaries, goalDates), recordedDays: summaries.length, selectedLabel: dateLabel(selectedDate, today), selectedLongLabel: dateParts(selectedDate).label, isToday: selectedDate === today, canCreate: canCreateDate(selectedDate, today), diary, moments: presented, goals: selectedGoals, goalDates, maxMonth, canNext: month < maxMonth, error: '' }, () => this.measureOverflow());
      this.loadPhotos([diary, ...presented]);
    } catch (error) { this.setData({ error: error.message }); }
  },
  measureOverflow() {
    if (!wx.createSelectorQuery) return;
    wx.createSelectorQuery().selectAll('.entry-body').fields({ dataset: true, size: true }).exec(result => {
      const nodes = (result && result[0]) || [];
      const previous = this.data.overflowing || {};
      const collapsed = this.data.collapsed || {};
      const next = { ...previous };
      let changed = false;
      nodes.forEach(node => {
        const id = node.dataset && node.dataset.id;
        if (!id || (collapsed[id] && previous[id])) return;
        const lines = id.startsWith('diary:') ? 5 : 6;
        const overflowing = node.height > lines * 31.2 + 1;
        if (next[id] !== overflowing) { next[id] = overflowing; changed = true; }
      });
      if (changed) this.setData({ overflowing: next }, () => this.refresh());
    });
  },
  onToggleCollapse(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    const collapsed = { ...(this.data.collapsed || {}), [id]: !(this.data.collapsed || {})[id] };
    this.setData({ collapsed }, () => this.refresh());
  },
  onPreviewImage(event) {
    const id = event.currentTarget.dataset.id;
    const entry = [this.data.diary, ...(this.data.moments || [])].filter(Boolean).find(item => item.id === id);
    if (!entry || !wx.previewImage) return;
    const urls = (entry.photos || []).map(photo => photo.src).filter(Boolean);
    if (urls.length) wx.previewImage({ urls, current: event.currentTarget.dataset.src || urls[0] });
  },
  loadPhotos(entries) {
    const media = getApp().getMedia && getApp().getMedia();
    if (!media || this._loadingPhotos) return;
    const attachments = entries.filter(Boolean).flatMap(entry => entry.attachments || []).filter(item => !media.localPath(item.id, 'thumb') && !media.localPath(item.id, 'main'));
    if (!attachments.length) return;
    this._loadingPhotos = true;
    media.ensureDisplay(attachments, 'thumb').then(changed => { if (changed) this.refresh(); }).catch(() => {}).finally(() => { this._loadingPhotos = false; });
  },
  changeMonth(month) {
    const today = formatDate(new Date());
    const goals = this.readGoals();
    const maxMonth = maxGoalMonth(goals, today);
    if (month > maxMonth) return;
    let selectedDate = month === today.slice(0, 7) ? today : `${month}-01`;
    if (month > today.slice(0, 7)) {
      const first = goalCalendarEvents(goals).find(event => event.date.startsWith(month));
      if (first) selectedDate = first.date;
    }
    this.setData({ month, selectedDate });
    this.refresh();
  },
  onPreviousMonth() { this.changeMonth(shiftMonth(this.data.month, -1)); },
  onNextMonth() { if (this.data.canNext) this.changeMonth(shiftMonth(this.data.month, 1)); },
  onMonthPick(event) { const month = event.detail.value.slice(0, 7); if (month <= (this.data.maxMonth || this.data.today.slice(0, 7))) this.changeMonth(month); },
  onSelectDay(event) {
    const date = event.currentTarget.dataset.date;
    if (date > this.data.today && !(this.data.goalDates || []).includes(date)) return;
    this.setData({ selectedDate: date, month: date.slice(0, 7) });
    this.refresh();
  },
  onToday() { const today = formatDate(new Date()); this.setData({ selectedDate: today, month: today.slice(0, 7) }); this.refresh(); },
  onWriteDiary() { openEditor('diary', this.data.selectedDate, this.data.diary && this.data.diary.id); },
  onWriteMoment() { openEditor('moment', this.data.selectedDate); },
  onOpenEntry(event) { openEditor('', '', event.currentTarget.dataset.id); },
  onOpenGoal(event) {
    const id = event.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: `/pages/goal-detail/goal-detail?id=${encodeURIComponent(id)}` });
  }
});
```

`miniprogram/pages/calendar/calendar.wxml` 中更新：

- 月份选择器 `end="{{maxMonth}}-01"`。
- 日期按钮 `disabled="{{item.isFuture && !item.hasGoal}}"`，`aria-label="{{item.date}}{{item.hasGoal ? '，有目标' : ''}}"`，`day-marks` 中追加 `<text wx:if="{{item.hasGoal}}" class="goal-mark"></text>`。
- 图例左侧追加 `<text class="goal-mark"></text>目标`。
- 在 `selected-date-caption` 与 `dayEntries` 模板之间插入：

```xml
  <view wx:if="{{goals.length}}" class="calendar-goals">
    <view class="section-heading"><text class="section-title">目标 <text class="section-meta">{{goals.length}}</text></text></view>
    <view class="calendar-goal-list">
      <button wx:for="{{goals}}" wx:key="key" class="calendar-goal-item paper" data-id="{{item.goalId}}" bindtap="onOpenGoal" aria-label="{{item.tag}} {{item.title}} {{item.meta}}">
        <text class="goal-event-tag {{item.kind}} {{item.status}}">{{item.tag}}</text>
        <view class="calendar-goal-main"><text class="calendar-goal-title">{{item.title}}</text><text wx:if="{{item.meta}}" class="calendar-goal-meta">{{item.meta}}</text></view>
        <text class="calendar-goal-arrow">›</text>
      </button>
    </view>
  </view>
```

`miniprogram/pages/calendar/calendar.wxss` 加入：

```css
.goal-mark { display: inline-block; width: 5px; height: 5px; background: #7C6B9B; transform: rotate(45deg); border-radius: 1px; }
.selected .goal-mark { background: #F3E7D0; }
.calendar-legend .goal-mark { margin-left: 8px; }
.calendar-goals { margin-top: 8px; }
.calendar-goals .section-heading { margin-top: 0; }
.calendar-goal-list { display: flex; flex-direction: column; gap: 8px; }
.calendar-goal-item { display: flex; align-items: center; gap: 10px; width: 100%; margin: 0; padding: 12px 14px; text-align: left; border-radius: 12px; font-weight: 400; line-height: 1.5; }
.calendar-goal-item::after { border: 0; }
.goal-event-tag { flex-shrink: 0; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 1.75; white-space: nowrap; }
.goal-event-tag.created { color: #214F43; background: #E9ECE2; }
.goal-event-tag.deadline { color: #9A6A2F; background: #F6EBD9; }
.goal-event-tag.ended.completed { color: #214F43; background: #E3ECE5; }
.goal-event-tag.ended.abandoned { color: #9A4637; background: #FAEDE6; }
.calendar-goal-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.calendar-goal-title { font-size: 15px; font-weight: 600; color: #233E35; overflow-wrap: anywhere; }
.calendar-goal-meta { font-size: 12px; color: #7D847B; }
.calendar-goal-arrow { color: #7D847B; font-size: 16px; }
```

- [ ] **Step 4: 实现 Web 日历**

`web/src/App.tsx` 导入区加入：

```ts
import { GoalStore, goalPendingOf, goalsOf } from './goal-store';
import { goalCalendarEvents, presentGoalEvent } from './goal-domain';
import type { Goal } from './goal-domain';
```

`Workspace` 中渲染 `Calendar` 的 JSX 改为传入 `goals` 与 `onOpenGoal`：

```tsx
      {view === 'calendar' && <Calendar entries={entries} goals={goalsOf(state)} media={media} onPreview={openPhoto} initialDate={calendarInitialDate} onEditDiary={nextDate => openEditor({ type: 'diary', date: nextDate }, 'calendar')} onEditMoment={entry => openEditor({ type: 'moment', date: entry.date, id: entry.id }, 'calendar')} onOpenGoal={goalId => writeGoalRoute({ goalId, editing: false })} />}
```

`Calendar` 组件完整替换为：

```tsx
function Calendar({ entries, goals, media, onPreview, initialDate, onEditDiary, onEditMoment, onOpenGoal }: { entries: Entry[]; goals: Goal[]; media: MediaStore; onPreview: (attachments: Attachment[], index: number) => void; initialDate: string; onEditDiary: (date: string) => void; onEditMoment: (entry: Entry) => void; onOpenGoal: (goalId: string) => void }) {
  const [month, setMonth] = useState(initialDate.slice(0, 7));
  const [selected, setSelected] = useState(initialDate);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const overflowing = useEntryOverflow(`${selected}:${entries.map(entry => `${entry.id}:${entry.content.length}`).join('|')}`);
  const toggleCollapsed = (id: string) => setCollapsed(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  useEffect(() => { setSelected(initialDate); setMonth(initialDate.slice(0, 7)); }, [initialDate]);
  const current = today();
  const events = goalCalendarEvents(goals);
  const eventsByDate = new Map<string, typeof events>();
  events.forEach(event => { const list = eventsByDate.get(event.date) || []; list.push(event); eventsByDate.set(event.date, list); });
  const maxMonth = goals.filter(goal => goal.status === 'active').map(goal => goal.deadline.slice(0, 7)).reduce((latest, value) => value > latest ? value : latest, current.slice(0, 7));
  const dayEvents = eventsByDate.get(selected) || [];
  const dayEntries = entries.filter(entry => entry.date === selected);
  const diary = dayEntries.find(entry => entry.type === 'diary');
  const moments = dayEntries.filter(entry => entry.type === 'moment').sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id));
  return <section className="calendar-content">
    <div className="calendar-heading"><button className="icon-button" aria-label="上个月" disabled={month <= '1000-01'} onClick={() => setMonth(shiftMonth(month, -1))}>‹</button><h2>{Number(month.slice(0, 4))} 年 {Number(month.slice(5))} 月</h2><button className="icon-button" aria-label="下个月" disabled={month >= maxMonth} onClick={() => setMonth(shiftMonth(month, 1))}>›</button><button className="text-button" onClick={() => setMonth(current.slice(0, 7))}>本月</button></div>
    <div className="calendar-week">{'一二三四五六日'.split('').map(value => <span key={value}>{value}</span>)}</div>
    <div className="calendar-grid">{monthGrid(month).map((date, index) => {
      const hasDiary = entries.some(entry => entry.date === date && entry.type === 'diary');
      const count = entries.filter(entry => entry.date === date && entry.type === 'moment').length;
      const goalEvents = date ? eventsByDate.get(date) || [] : [];
      const hasGoal = goalEvents.length > 0;
      const goalText = hasGoal ? `，目标${goalEvents.map(event => presentGoalEvent(event, current).tag).join('、')}` : '';
      return date ? <button key={date} className={`calendar-day ${date === current ? 'today' : ''} ${date === selected ? 'selected' : ''}`} aria-label={`${date}，${hasDiary ? '有日记，' : ''}${count} 个 Moments${goalText}`} aria-pressed={date === selected} disabled={date > current && !hasGoal} onClick={() => setSelected(date)}><span>{Number(date.slice(8))}</span><div className="day-markers">{hasDiary && <i className="diary-dot" />}{count > 0 && <i className="moment-dot" />}{hasGoal && <i className="goal-dot" />}</div></button> : <span className="calendar-blank" key={`blank-${index}`} />;
    })}</div>
    <p className="calendar-legend"><span><i className="diary-dot" /> 日记</span><span><i className="moment-dot" /> Moments</span><span><i className="goal-dot" /> 目标</span><span>点选日期，查看当天记录</span></p>
    <section className="calendar-day-detail" aria-live="polite" aria-label={`${selected} 的记录`}>
      <div className="section-heading calendar-detail-heading"><h2 className="section-title">{dateTitle(selected)}</h2></div>
      {dayEvents.length > 0 && <section className="calendar-goals" aria-label="当天的目标">
        <div className="section-heading calendar-goals-heading"><h2 className="section-title">目标 <span className="section-meta">{dayEvents.length}</span></h2></div>
        <div className="calendar-goal-list">{dayEvents.map(event => { const view = presentGoalEvent(event, current); return <button key={event.key} type="button" className="calendar-goal-item" onClick={() => onOpenGoal(event.goalId)} aria-label={`${view.tag}，${view.title}${view.meta ? `，${view.meta}` : ''}`}>
          <span className={`goal-event-tag ${view.kind} ${view.status}`}>{view.tag}</span>
          <span className="calendar-goal-main"><span className="calendar-goal-title">{view.title}</span>{view.meta && <span className="calendar-goal-meta">{view.meta}</span>}</span>
          <span className="calendar-goal-arrow" aria-hidden="true">›</span>
        </button>; })}</div>
      </section>}
      {diary ? <article className="paper-card diary-card calendar-detail-card">
        <div className="entry-head"><span>{words(diary.content).toLocaleString()} 字</span>{diary.content && overflowing[diary.id] && <CollapseToggle collapsed={collapsed.has(diary.id)} onClick={() => toggleCollapsed(diary.id)} entryId={diary.id} />}</div>
        {(diary.place || diary.weather) && <div className="diary-place-weather">{[diary.place, diary.weather].filter(Boolean).join(' · ')}</div>}
        {diary.content && <p className={`entry-body ${collapsed.has(diary.id) ? 'collapsed' : ''}`} data-entry-body={diary.id} data-collapse-lines="5">{diary.content}</p>}
        <EntryImages media={media} attachments={diary.attachments} onPreview={index => onPreview(diary.attachments, index)} />
        <div className="entry-foot"><button type="button" className="entry-action foot-action" onClick={() => onEditDiary(diary.date)}>编辑</button></div>
      </article> : <p className="muted calendar-empty">这一天没有日记</p>}
      <div className="section-heading calendar-moments-heading"><h2 className="section-title">Moments <span className="section-meta">{moments.length} 则</span></h2></div>
      {moments.length ? <div className="moment-list">{moments.map(entry => <article className="moment-entry" key={entry.id}>
        <div className="moment-time"><span>{new Date(entry.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>{entry.content && overflowing[entry.id] && <CollapseToggle collapsed={collapsed.has(entry.id)} onClick={() => toggleCollapsed(entry.id)} entryId={entry.id} />}</div>
        {entry.content && <p className={`entry-body ${collapsed.has(entry.id) ? 'collapsed' : ''}`} data-entry-body={entry.id} data-collapse-lines="6">{entry.content}</p>}
        <EntryImages media={media} attachments={entry.attachments} onPreview={index => onPreview(entry.attachments, index)} />
        <div className="entry-foot"><button type="button" className="entry-action foot-action" onClick={() => onEditMoment(entry)}>编辑</button></div>
      </article>)}</div> : <p className="muted calendar-empty">这一天没有 Moments</p>}
    </section>
  </section>;
}
```

`web/src/styles.css`：在 `:root` 增加 `--goal: #7c6b9b;`，在深色模式 `:root` 增加 `--goal: #b8a8d8;`；在 `.moment-dot` 附近加入：

```css
.goal-dot { display: inline-block; width: 6px; height: 6px; background: var(--goal); transform: rotate(45deg); border-radius: 1px; flex-shrink: 0; }
.calendar-goals { margin-bottom: 20px; }
.calendar-goals-heading { margin: 0 0 12px; }
.calendar-goal-list { display: flex; flex-direction: column; gap: 8px; }
.calendar-goal-item { display: flex; align-items: center; gap: 12px; width: 100%; padding: 13px 16px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); text-align: left; }
.calendar-goal-item:hover { border-color: var(--green); }
.goal-event-tag { flex-shrink: 0; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 1.75; white-space: nowrap; }
.goal-event-tag.created { color: var(--green); background: var(--soft); }
.goal-event-tag.deadline { color: color-mix(in srgb, var(--gold) 55%, var(--ink)); background: color-mix(in srgb, var(--gold) 18%, transparent); }
.goal-event-tag.ended.completed { color: var(--green); background: color-mix(in srgb, var(--green) 15%, transparent); }
.goal-event-tag.ended.abandoned { color: var(--danger); background: color-mix(in srgb, var(--danger) 13%, transparent); }
.calendar-goal-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.calendar-goal-title { font-size: 15px; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.calendar-goal-meta { font-size: 12px; color: var(--muted); }
.calendar-goal-arrow { color: var(--muted); font-size: 18px; }
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test tests/calendar.test.cjs`
Expected: PASS
Run: `npm run build:web`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add miniprogram/pages/calendar web/src/App.tsx web/src/styles.css tests/calendar.test.cjs
git commit -m "feat: 日历展示目标创建、截止与结束事件"
```

---

### Task 4: 截止日期与剩余天数两行联动

**Files:**
- Modify: `miniprogram/pages/goal-edit/goal-edit.js`
- Modify: `miniprogram/pages/goal-edit/goal-edit.wxml`
- Modify: `miniprogram/pages/goal-edit/goal-edit.wxss`
- Modify: `web/src/Goals.tsx`
- Modify: `web/src/goals.css`
- Test: `tests/goals.test.cjs`

**Interfaces:**
- Consumes: `parseDayCount`（0–3650）、`deadlineFromDays`、`remainingDays`、`DAY_COUNT_LIMIT`（小程序 `goal-store.js` 已导出）；Web `goalDayCountLimit`、`parseDayCount`、`deadlineFromDays`、`remainingDays`。
- Produces: 小程序编辑页数据字段 `dateValue`、`days`、`maxDate`、`daysHint`、`daysInvalid`（移除 `mode`、`deadline`、`daysPreview`）；Web `GoalEditor` 同样移除模式按钮，两行绑定同一日期状态。

- [ ] **Step 1: 更新失败测试**

在 `tests/goals.test.cjs` 的「目标列表、详情与编辑页…」测试中，把从 `const edit = loadPage...` 到 `manualExisting.onSave()` 的编辑部分替换为：

```js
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
```

并在同文件末尾新增过期目标测试：

```js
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/goals.test.cjs`
Expected: FAIL（`mode`、`daysPreview` 相关旧断言或新字段不存在）

- [ ] **Step 3: 实现小程序编辑页**

`miniprogram/pages/goal-edit/goal-edit.js` 完整替换为：

```js
const { formatDate, isValidDate, shiftDate } = require('../../lib/calendar');
const { parseDayCount, deadlineFromDays, remainingDays, DAY_COUNT_LIMIT } = require('../../lib/goal-store');
const { protectPage } = require('../../lib/presentation');

function daysFor(deadline, today) {
  const difference = remainingDays(deadline, today);
  return difference >= 0 && difference <= DAY_COUNT_LIMIT ? String(difference) : '';
}

Page({
  data: { id: '', title: '', dateValue: '', days: '', maxDate: '', daysHint: '', daysInvalid: false, today: '', originalDeadline: '', titleLength: 0, canSave: false, saving: false, error: '', editing: false },
  onLoad(query = {}) {
    protectPage();
    const today = formatDate(new Date());
    const maxDate = shiftDate(today, DAY_COUNT_LIMIT);
    try {
      if (query.id) {
        const id = decodeURIComponent(query.id);
        const goal = getApp().getGoalStore().getGoal(id);
        if (!goal) throw new Error('这个目标已不存在。');
        const days = daysFor(goal.deadline, today);
        const daysHint = this.daysHintFor(goal.deadline, today, false);
        const ended = goal.status !== 'active';
        wx.setNavigationBarTitle({ title: ended ? '目标' : '编辑目标' });
        this.setData({ id, title: goal.title, dateValue: goal.deadline, days, maxDate, daysHint, daysInvalid: false, today, originalDeadline: goal.deadline, titleLength: Array.from(goal.title).length, editing: true, ...(ended ? { error: '已结束的目标不能修改。' } : {}) });
        if (!ended) this.updateCanSave(goal.title, goal.deadline, false);
      } else {
        const deadline = shiftDate(today, 30);
        wx.setNavigationBarTitle({ title: '新建目标' });
        this.setData({ dateValue: deadline, days: '30', maxDate, daysHint: '', daysInvalid: false, today, originalDeadline: '', editing: false });
        this.updateCanSave('', deadline, false);
      }
    } catch (error) { this.setData({ error: error.message }); }
  },
  onShow() { protectPage(); },
  daysHintFor(dateValue, today, daysInvalid) {
    if (daysInvalid) return `请输入 0 至 ${DAY_COUNT_LIMIT} 的整数天数。`;
    const difference = remainingDays(dateValue, today);
    if (difference < 0) return `已过期 ${Math.abs(difference)} 天，填写新的天数或选择新日期即可调整。`;
    if (difference > DAY_COUNT_LIMIT) return `距截止超过 ${DAY_COUNT_LIMIT} 天，填写新的天数或选择新日期即可调整。`;
    return '';
  },
  updateCanSave(title, dateValue, daysInvalid) {
    const clean = typeof title === 'string' ? title.trim() : '';
    const length = Array.from(clean).length;
    const dateOk = isValidDate(dateValue) && ((dateValue >= this.data.today && dateValue <= this.data.maxDate) || (this.data.editing && dateValue === this.data.originalDeadline));
    this.setData({ titleLength: Array.from(typeof title === 'string' ? title : '').length, canSave: length >= 1 && length <= 40 && dateOk && !daysInvalid });
  },
  onTitleInput(event) {
    const title = event.detail.value;
    this.setData({ title, error: '' });
    this.updateCanSave(title, this.data.dateValue, this.data.daysInvalid);
  },
  onDeadlineChange(event) {
    const dateValue = event.detail.value;
    if (!isValidDate(dateValue)) { this.setData({ error: '请选择有效的截止日期。' }); return; }
    const difference = remainingDays(dateValue, this.data.today);
    if (difference < 0 || difference > DAY_COUNT_LIMIT) {
      this.setData({ error: difference < 0 ? '截止日期不能早于今天。' : `截止日期最多选择今天之后 ${DAY_COUNT_LIMIT} 天。` });
      return;
    }
    const days = String(difference);
    this.setData({ dateValue, days, daysInvalid: false, daysHint: this.daysHintFor(dateValue, this.data.today, false), error: '' });
    this.updateCanSave(this.data.title, dateValue, false);
  },
  onDaysInput(event) {
    const days = event.detail.value;
    const parsed = parseDayCount(days);
    if (parsed === null) {
      this.setData({ days, daysInvalid: true, daysHint: this.daysHintFor(this.data.dateValue, this.data.today, true), error: '' });
      this.updateCanSave(this.data.title, this.data.dateValue, true);
      return;
    }
    const dateValue = deadlineFromDays(parsed, this.data.today);
    this.setData({ days, dateValue, daysInvalid: false, daysHint: '', error: '' });
    this.updateCanSave(this.data.title, dateValue, false);
  },
  onSave() {
    if (this.data.saving || !this.data.canSave) return;
    this.setData({ saving: true, error: '' });
    try {
      const store = getApp().getGoalStore();
      if (this.data.editing) {
        const goal = store.getGoal(this.data.id);
        if (!goal) throw new Error('这个目标已不存在。');
        store.updateGoal(goal.id, { title: this.data.title, deadline: this.data.dateValue }, goal.revision);
      } else {
        store.createGoal({ title: this.data.title, deadline: this.data.dateValue });
      }
      if (getApp().requestSync) getApp().requestSync();
      wx.navigateBack();
    } catch (error) { this.setData({ error: error.message, saving: false }); }
  },
  onCancel() { wx.navigateBack(); }
});
```

`miniprogram/pages/goal-edit/goal-edit.wxml` 中把「截止日期」表单块替换为两行：

```xml
    <view class="form-field">
      <text class="form-label">截止日期</text>
      <picker mode="date" value="{{dateValue}}" start="{{today}}" end="{{maxDate}}" bindchange="onDeadlineChange" disabled="{{saving}}"><view class="date-picker-row"><text>{{dateValue}}</text><text class="date-arrow">选择日期 ›</text></view></picker>
    </view>
    <view class="form-field">
      <text class="form-label">剩余天数</text>
      <view class="days-row"><input class="days-input" type="number" value="{{days}}" placeholder="例如：30" placeholder-class="form-placeholder" maxlength="4" bindinput="onDaysInput" disabled="{{saving}}" aria-label="剩余天数" /><text class="days-unit">天</text></view>
      <text wx:if="{{daysHint}}" class="days-hint {{daysInvalid ? 'days-error' : ''}}">{{daysHint}}</text>
    </view>
```

`miniprogram/pages/goal-edit/goal-edit.wxss` 删除 `.mode-switch`、`.mode-chip` 相关规则，并把 `.days-preview` 替换为：

```css
.days-hint { display: block; color: #7D847B; font-size: 12px; margin-top: 8px; line-height: 1.7; }
.days-hint.days-error { color: #9A4637; }
```

- [ ] **Step 4: 实现 Web 编辑页**

`web/src/Goals.tsx` 中 `GoalEditor` 完整替换为：

```tsx
export function GoalEditor({ state, goalStore, goalId, onDone, notify, changed, draftChanged }: {
  state: Account; goalStore: GoalStore; goalId: string | null; onDone: () => void; notify: (message: string) => void; changed: () => void; draftChanged: (dirty: boolean) => void;
}) {
  const current = today();
  const maxDate = shiftDate(current, goalDayCountLimit);
  const item = goalId ? state.goalItems[goalId] : undefined;
  const goal = item && item.kind === 'goal' && item.current ? item.current as Goal : null;
  const initialDeadline = goal ? goal.deadline : shiftDate(current, 30);
  const initialDays = (() => {
    if (!goal) return '30';
    const difference = remainingDays(goal.deadline, current);
    return difference >= 0 && difference <= goalDayCountLimit ? String(difference) : '';
  })();
  const [title, setTitle] = useState(goal ? goal.title : '');
  const [dateValue, setDateValue] = useState(initialDeadline);
  const [daysValue, setDaysValue] = useState(initialDays);
  const [daysInvalid, setDaysInvalid] = useState(false);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const initial = useRef({ title: goal ? goal.title : '', deadline: initialDeadline });
  const difference = dateValue ? remainingDays(dateValue, current) : null;
  const keepsOriginal = Boolean(goal && dateValue === goal.deadline);
  const dateOk = Boolean(dateValue) && ((difference !== null && difference >= 0 && difference <= goalDayCountLimit) || keepsOriginal);
  const deadline = dateOk && !daysInvalid ? dateValue : '';
  const dirty = title !== initial.current.title || dateValue !== initial.current.deadline || daysInvalid;
  useEffect(() => { draftChanged(dirty); }, [dirty]);
  useEffect(() => () => draftChanged(false), []);
  const clean = title.trim();
  const canSave = clean.length > 0 && chars(clean) <= goalTitleLimit && dateOk && !daysInvalid;
  if (goalId && (!goal || !item)) return <section className="goals-content" aria-labelledby="goal-missing">
    <div className="paper-card empty-goal"><h2 id="goal-missing">这个目标已不存在</h2><p className="muted">它可能已被删除。</p><button type="button" className="secondary" onClick={onDone}>返回目标列表</button></div>
  </section>;
  if (goal && goal.status !== 'active') return <section className="goals-content" aria-labelledby="goal-ended">
    <div className="paper-card empty-goal"><h2 id="goal-ended">已结束的目标不能修改</h2><p className="muted">不能再调整标题或截止日期。</p><button type="button" className="secondary" onClick={onDone}>返回</button></div>
  </section>;
  function changeDate(value: string) {
    setDateValue(value); setDaysInvalid(false); setError('');
    const next = value ? remainingDays(value, current) : null;
    setDaysValue(next !== null && next >= 0 && next <= goalDayCountLimit ? String(next) : '');
  }
  function changeDays(value: string) {
    setDaysValue(value); setError('');
    const parsed = parseDayCount(value);
    if (parsed === null) { setDaysInvalid(true); return; }
    setDaysInvalid(false);
    setDateValue(deadlineFromDays(parsed, current));
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (working || !canSave) return;
    setWorking(true); setError('');
    try {
      if (goalId && goal && item) await goalStore.updateGoal(goalId, { title: clean, deadline }, item.version);
      else await goalStore.createGoal({ title: clean, deadline });
      draftChanged(false);
      notify('目标已保存，正在同步。');
      changed();
      onDone();
    } catch (failure) { setError(messageOf(failure)); setWorking(false); }
  }
  function cancel() { draftChanged(false); onDone(); }
  const dateError = !dateValue ? '请选择有效的截止日期。' : !dateOk ? (difference !== null && difference < 0 ? '截止日期不能早于今天。' : `截止日期最多选择今天之后 ${goalDayCountLimit} 天。`) : '';
  const daysHint = daysInvalid ? `请输入 0 至 ${goalDayCountLimit} 的整数天数。` : keepsOriginal && difference !== null && difference < 0 ? `已过期 ${Math.abs(difference)} 天，填写新的天数或选择新日期即可调整。` : keepsOriginal && difference !== null && difference > goalDayCountLimit ? `距截止超过 ${goalDayCountLimit} 天，填写新的天数或选择新日期即可调整。` : '';
  return <section className="goals-content" aria-labelledby="goal-edit-title">
    <header className="goal-detail-header"><button type="button" className="text-button" onClick={cancel}>← 返回</button><h1 id="goal-edit-title" className="serif">{goalId ? '编辑目标' : '新建目标'}</h1></header>
    {error && <p className="error" role="alert">{error}</p>}
    <form className="paper-card goal-form" onSubmit={event => void save(event)}>
      <label className="goal-field"><span>目标标题</span><input value={title} maxLength={goalTitleLimit} placeholder="例如：读完三本书" autoFocus onChange={event => { setTitle(event.target.value); setError(''); }} disabled={working} /><small>{chars(clean)} / {goalTitleLimit}</small></label>
      <div className="goal-field"><span>截止日期</span>
        <input type="date" value={dateValue} min={current} max={maxDate} aria-label="截止日期" onChange={event => changeDate(event.target.value)} disabled={working} />
        <small className={`goal-field-note ${dateError ? 'goal-days-error' : ''}`}>{dateError}</small>
      </div>
      <div className="goal-field"><span>剩余天数</span>
        <div className="goal-days-row"><input type="number" inputMode="numeric" min={0} max={goalDayCountLimit} step={1} value={daysValue} placeholder="例如：30" aria-label="剩余天数" onChange={event => changeDays(event.target.value)} disabled={working} /><span>天</span></div>
        <small className={`goal-field-note ${daysInvalid ? 'goal-days-error' : ''}`}>{daysHint}</small>
      </div>
      <div className="button-row goal-form-actions"><button type="button" className="secondary" onClick={cancel} disabled={working}>取消</button><button type="submit" className="primary" disabled={working || !canSave}>{working ? '保存中…' : goalId ? '保存' : '创建目标'}</button></div>
    </form>
  </section>;
}
```

`web/src/goals.css` 删除 `.goal-mode-toggle` 两条规则，把 `.goal-field small.goal-days-preview` 改为：

```css
.goal-field small.goal-field-note { text-align: left; font-size: 12px; }
```

保留 `.goal-field small.goal-days-error { color: var(--danger); }`。

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test tests/goals.test.cjs`
Expected: PASS
Run: `npm run test:web`
Expected: PASS
Run: `npm run build:web`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add miniprogram/pages/goal-edit web/src/Goals.tsx web/src/goals.css tests/goals.test.cjs
git commit -m "feat: 目标截止日期与剩余天数两行联动"
```

---

### Task 5: 更新文档并做全量验证

**Files:**
- Modify: `README.md`
- Modify: `docs/web/开发与部署.md`
- Modify: `docs/web/设计方案.md`

**Interfaces:**
- 无代码接口变化。

- [ ] **Step 1: 更新 README**

把第 8 行阶段目标说明改为：

```markdown
- 阶段目标：可设置多个带截止日期的目标（截止日期与剩余天数两行联动输入，0–3650 天从今天自动计算），显示剩余天数或过期天数；复盘记录第一条显示目标创建时间，进行中的目标支持按日期追加、编辑和删除复盘记录，可标记完成或放弃并记录结束时间；已结束的目标在复盘记录最后一条显示完成/放弃时间，不能重新开始或删除。目标与复盘随现有存储模式同步并包含在备份中。
```

把第 12 行日历说明改为：

```markdown
- 日历回看，以不同标记显示日记、片段与目标事件（创建、截止、完成/放弃），点选日期查看当天记录并可进入目标详情。
```

- [ ] **Step 2: 更新 Web 开发与部署文档**

把 `docs/web/开发与部署.md` 第 13 行改为：

```markdown
「目标」是侧边栏独立入口（`/goals`、`/goals/new`、`/goals/:id`、`/goals/:id/edit`），与小程序目标 tab 一致：列表显示进行中与已结束目标及剩余天数（今天截止 / 已过期 N 天），已结束目标会显示完成或放弃时间；详情页管理状态和复盘时间线，复盘记录第一条显示目标创建时间，最后一条显示完成或放弃记录；截止日期与剩余天数两行同时显示并双向联动：修改日期重算天数，修改天数按今天 + N 天重算日期，天数范围 0–3650（0 表示今天截止），过期目标保留原截止日期并允许只改标题，保存时只记录截止日期。编辑页采用保存或取消；离开未保存的编辑会确认。目标与复盘和日记共用 IndexedDB 账号空间与同步引擎，但使用独立拉取游标；备份 ZIP 的 `backup.json` 增加可选 `goals`、`goalReviews` 字段。日历除日记与 Moments 外，还显示目标创建、进行中目标截止和已结束目标完成/放弃事件标记及当天目标列表，可翻到含进行中目标截止日的未来月份并点选目标事件日期，点击进入目标详情。
```

- [ ] **Step 3: 更新 Web 设计方案**

`docs/web/设计方案.md` 第 30 行表格「日历」用途改为：

```markdown
| 日历 | 找到过去的一天 | 月切换、日记/Moment/目标事件标记、点日期查看当天记录与目标 |
```

在 `### 日历` 一节末尾追加：

```markdown
目标事件以紫色菱形标识：目标创建日、进行中目标的截止日和已结束目标的完成/放弃日，同一天可与其他标记共存并配文字图例。点选日期后，当天详情先列出目标事件（创建 / 截止 / 已完成 / 已放弃）并可进入目标详情。含进行中目标截止日的未来月份可翻看，未来日期仅在存在目标事件时可选，仍不能新增日记与 Moment。
```

- [ ] **Step 4: 全量验证**

Run: `npm test`
Expected: PASS
Run: `npm run check`
Expected: PASS
Run: `npm run test:web`
Expected: PASS
Run: `npm run build:web`
Expected: PASS
Run: `git diff --check`
Expected: 无输出

- [ ] **Step 5: 提交文档**

```bash
git add README.md docs/web/开发与部署.md docs/web/设计方案.md
git commit -m "docs: 更新目标复盘、日历目标事件与日期联动说明"
```

---

## 自检

- 规格覆盖：创建记录（Task 2）、日历事件与未来月份/日期选择及详情跳转（Task 1/3）、两行联动与 0 天/过期目标（Task 1/4）、文档与验证（Task 5）均有对应任务。
- 无占位符：每个任务包含可执行代码、测试代码与命令。
- 接口一致：小程序与 Web 的 `goalCalendarEvents`、`goalEventsOnDate`、`presentGoalEvent` 命名与字段一致；`createMonthGrid` 新增第 4 个可选参数，不影响现有调用。

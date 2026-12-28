# 今天页显示进行中的目标 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在小程序「今天」tab 和 Web「今天」视图的日记之前，以单行列表显示全部进行中目标及倒计时，点击进入目标详情；仅在选中今天且存在进行中目标时显示。

**Architecture:** 两端各新增一个纯函数 `presentActiveGoals`（过滤进行中、排序、计算倒计时与过期标记），页面只读取本地 goal store 并渲染单行列表；不修改数据模型、同步、备份或接口。

**Tech Stack:** 微信原生小程序（WXML/WXSS/JS）、React + TypeScript + Vite（Web）、Node `node:test`（小程序逻辑测试）、Vitest（Web 测试）。

## Global Constraints

- 只在 `eric/` 特性分支开发；禁止直接修改 `main`。
- 不修改数据库、同步协议、备份格式、接口和 MCP/AI。
- 仅当选中日期是本机今天且存在 `status === 'active'` 的目标时显示区块；没有进行中目标时整个区块不渲染。
- 不显示已完成/已放弃目标，不显示空状态、折叠、数量上限或设置项。
- 每个目标一行：标题（单行省略）＋倒计时＋`›`；点击进入目标详情。
- 排序与目标页一致：截止日期升序、创建时间升序、ID 升序。
- 文档使用中文并同步更新 README 与 Web 文档。

---

### Task 1: 小程序 `presentActiveGoals` 纯函数与单元测试

**Files:**
- Modify: `miniprogram/lib/goal-store.js`
- Test: `tests/goals.test.cjs`

**Interfaces:**
- Produces: `presentActiveGoals(goals, today = formatDate(new Date()))`，返回 `{ id, title, deadline, countdown, overdue }[]`。

- [ ] **Step 1: Write the failing test**

在 `tests/goals.test.cjs` 顶部的 `require('../miniprogram/lib/goal-store')` 解构中加入 `presentActiveGoals`，并在文件末尾追加：

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --test-name-pattern="今天页进行中目标筛选" tests/goals.test.cjs`
Expected: FAIL，`presentActiveGoals is not a function`。

- [ ] **Step 3: Write minimal implementation**

在 `miniprogram/lib/goal-store.js` 的 `countdownLabel` 函数之后新增：

```js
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
```

并在文件末尾的 `module.exports` 中加入 `presentActiveGoals`。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test --test-name-pattern="今天页进行中目标筛选" tests/goals.test.cjs`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add miniprogram/lib/goal-store.js tests/goals.test.cjs
git commit -m "feat(goals): 增加今天页进行中目标展示数据"
```

---

### Task 2: 小程序今天页区块与页面测试

**Files:**
- Modify: `miniprogram/pages/home/home.js`
- Modify: `miniprogram/pages/home/home.wxml`
- Modify: `miniprogram/pages/home/home.wxss`
- Test: `tests/goals.test.cjs`

**Interfaces:**
- Consumes: `presentActiveGoals(goals, today)`（Task 1）。
- Produces: 首页 `data.activeGoals`；`onOpenGoal` 跳转 `pages/goal-detail`。

- [ ] **Step 1: Write the failing test**

在 `tests/goals.test.cjs` 末尾追加：

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --test-name-pattern="今天页显示进行中的目标" tests/goals.test.cjs`
Expected: FAIL，`home.data.activeGoals` 为 `undefined` 或没有 `onOpenGoal`。

- [ ] **Step 3: Implement miniprogram page**

`miniprogram/pages/home/home.js`：
- 顶部新增 `const { presentActiveGoals } = require('../../lib/goal-store');`
- `data` 新增 `activeGoals: []`。
- `refresh()` 中在得到 `selectedDate`/`today` 后计算：

```js
const isToday = selectedDate === today;
const goalStore = isToday && getApp().getGoalStore ? getApp().getGoalStore() : null;
const activeGoals = goalStore ? presentActiveGoals(goalStore.listGoals(), today) : [];
```

并在 `setData` 中写入 `isToday, canCreate: canCreateDate(selectedDate, today), diary, moments, activeGoals, error: ''`。
- 新增方法：

```js
onOpenGoal(event) {
  const id = event.currentTarget.dataset.id;
  if (id) wx.navigateTo({ url: `/pages/goal-detail/goal-detail?id=${encodeURIComponent(id)}` });
},
```

`miniprogram/pages/home/home.wxml` 将 `wx:else` 模板改为包裹区块与模板的 `block`：

```xml
<view wx:if="{{error}}" class="error-box" bindtap="refresh">{{error}} 点击重试</view>
<block wx:else>
  <view wx:if="{{activeGoals.length}}" class="today-goals">
    <view class="section-heading"><view class="section-title">进行中的目标<text class="section-meta">{{activeGoals.length}}</text></view></view>
    <view class="today-goal-list">
      <button wx:for="{{activeGoals}}" wx:key="id" class="today-goal-row paper" data-id="{{item.id}}" bindtap="onOpenGoal" aria-label="{{item.title}}，{{item.countdown}}">
        <text class="today-goal-title">{{item.title}}</text>
        <text class="today-goal-countdown {{item.overdue ? 'overdue' : ''}}">{{item.countdown}}</text>
        <text class="today-goal-arrow">›</text>
      </button>
    </view>
  </view>
  <template is="dayEntries" data="{{diary, moments, isToday, canCreate}}" />
</block>
```

`miniprogram/pages/home/home.wxss` 新增：

```css
.today-goals { margin-top: 20px; }
.today-goals .section-heading { margin-top: 0; margin-bottom: 10px; }
.today-goal-list { display: flex; flex-direction: column; gap: 8px; }
.today-goal-row { display: flex; align-items: center; gap: 10px; width: 100%; margin: 0; padding: 11px 14px; border-radius: 12px; text-align: left; font-weight: 400; line-height: 1.5; }
.today-goal-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; font-weight: 600; color: #233E35; }
.today-goal-countdown { flex-shrink: 0; white-space: nowrap; color: #214F43; font-size: 13px; font-weight: 600; }
.today-goal-countdown.overdue { color: #9A6A2F; }
.today-goal-arrow { flex-shrink: 0; color: #7D847B; font-size: 16px; }
```

- [ ] **Step 4: Run tests and check**

Run: `npm test && npm run check`
Expected: 全部 PASS，页面编译通过。

- [ ] **Step 5: Commit**

```bash
git add miniprogram/pages/home/home.js miniprogram/pages/home/home.wxml miniprogram/pages/home/home.wxss tests/goals.test.cjs
git commit -m "feat(miniprogram): 今天页显示进行中的目标"
```

---

### Task 3: Web `presentActiveGoals` 领域函数与测试

**Files:**
- Modify: `web/src/goal-domain.ts`
- Test: `web/tests/goals.test.js`

**Interfaces:**
- Produces: `presentActiveGoals(goals: Goal[], current: string): { id: string; title: string; deadline: string; countdown: string; overdue: boolean }[]`。

- [ ] **Step 1: Write the failing test**

在 `web/tests/goals.test.js` 的 `../src/goal-domain` import 中加入 `presentActiveGoals`，并在 `describe('目标路由与领域规则')` 内新增：

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:web -- --run tests/goals.test.js`
Expected: FAIL，`presentActiveGoals` 未导出。

- [ ] **Step 3: Write minimal implementation**

在 `web/src/goal-domain.ts` 的 `countdownLabel` 之后新增：

```ts
export function presentActiveGoals(goals: Goal[], current: string): { id: string; title: string; deadline: string; countdown: string; overdue: boolean }[] {
  return goals
    .filter(goal => goal.status === 'active')
    .sort((first, second) => first.deadline.localeCompare(second.deadline) || first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id))
    .map(goal => ({ id: goal.id, title: goal.title, deadline: goal.deadline, countdown: countdownLabel(goal, current), overdue: goal.deadline < current }));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:web -- --run tests/goals.test.js`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add web/src/goal-domain.ts web/tests/goals.test.js
git commit -m "feat(web): 增加今天页进行中目标领域函数"
```

---

### Task 4: Web 今天页区块与样式

**Files:**
- Modify: `web/src/App.tsx`
- Modify: `web/src/styles.css`

**Interfaces:**
- Consumes: `presentActiveGoals(goals, current)`（Task 3）、现有 `goalsOf(state)`、`writeGoalRoute`。

- [ ] **Step 1: Implement Web journal block**

`web/src/App.tsx`：
- import 改为 `import { goalCalendarEvents, presentActiveGoals, presentGoalEvent } from './goal-domain';`
- 在 `const diary = ...` 之前新增：

```ts
const activeGoals = isToday ? presentActiveGoals(goalsOf(state), todayDate) : [];
```

- 在 `{view === 'journal' && <div className="day-body">` 内、`<div className="section-heading diary-heading">` 之前新增：

```tsx
{activeGoals.length > 0 && <section className="today-goals" aria-label="进行中的目标">
  <div className="section-heading"><h2 className="section-title">进行中的目标 <span className="section-meta">{activeGoals.length}</span></h2></div>
  <div className="today-goal-list">{activeGoals.map(goal => <button key={goal.id} type="button" className={`today-goal-row paper-card ${goal.overdue ? 'overdue' : ''}`} aria-label={`${goal.title}，${goal.countdown}`} onClick={() => writeGoalRoute({ goalId: goal.id, editing: false })}>
    <span className="today-goal-title">{goal.title}</span>
    <span className={`today-goal-countdown ${goal.overdue ? 'overdue' : ''}`}>{goal.countdown}</span>
    <span className="today-goal-arrow" aria-hidden="true">›</span>
  </button>)}</div>
</section>}
```

- [ ] **Step 2: Add Web styles**

在 `web/src/styles.css` 的 `.section-meta` 之后新增：

```css
.today-goals { margin-bottom: 22px; }
.today-goals .section-heading { margin: 0 0 10px; }
.today-goal-list { display: flex; flex-direction: column; gap: 8px; }
.today-goal-row { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 10px 14px; border-radius: 12px; text-align: left; line-height: 1.5; }
.today-goal-row:hover { border-color: var(--green); }
.today-goal-row.overdue { border-color: color-mix(in srgb, var(--gold) 70%, var(--line)); }
.today-goal-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; font-weight: 600; color: var(--ink); }
.today-goal-countdown { flex-shrink: 0; white-space: nowrap; color: var(--green); font-size: 13px; font-weight: 600; }
.today-goal-countdown.overdue { color: color-mix(in srgb, var(--gold) 55%, var(--ink)); }
.today-goal-arrow { flex-shrink: 0; color: var(--muted); font-size: 16px; }
```

- [ ] **Step 3: Run Web tests and build**

Run: `npm run test:web && npm run build:web`
Expected: 全部 PASS，TypeScript 编译与 Vite 构建通过。

- [ ] **Step 4: Commit**

```bash
git add web/src/App.tsx web/src/styles.css
git commit -m "feat(web): 今天页显示进行中的目标"
```

---

### Task 5: 更新中文文档与整体验证

**Files:**
- Modify: `README.md`
- Modify: `docs/web/开发与部署.md`
- Modify: `docs/web/设计方案.md`

- [ ] **Step 1: 更新 README.md**

在「阶段目标」功能条目末尾补充：「「今天」页在日记前显示全部进行中的目标（每个一行，包含剩余或过期天数，点击进入目标详情）；没有进行中的目标或查看更早日期时不显示。」

- [ ] **Step 2: 更新 Web 文档**

`docs/web/开发与部署.md` 在「目标」段落末尾补充：「「今天」视图仅在选中今天且存在进行中目标时，在日记前显示进行中的目标列表：每个目标一行显示标题与倒计时（今天截止 / 已过期 N 天），点击进入目标详情；没有进行中目标或查看更早日期时不显示。小程序今天页保持一致。」

`docs/web/设计方案.md` 的「日记工作台」中，「有日记时打开现有记录…」之后补充：「选中今天且存在进行中目标时，日记之前显示「进行中的目标」区块：每个目标一行，显示标题和剩余/过期天数，点击进入目标详情；没有进行中目标或查看过去日期时不显示。」

- [ ] **Step 3: Run full verification**

Run: `npm test && npm run check && npm run test:web && npm run build:web && git diff --check`
Expected: 全部通过，无空白错误。

- [ ] **Step 4: 按可用环境验证布局（记录实际结果）**

Run: `LAYOUT_DEVICES='["iPhone 12/13 (Pro)"]' npm run test:layouts`
若本机微信开发者工具与自动化未就绪，记录未验证项，不将失败伪装为通过。

- [ ] **Step 5: Commit**

```bash
git add README.md docs/web/开发与部署.md docs/web/设计方案.md
git commit -m "docs: 补充今天页进行中目标说明"
```

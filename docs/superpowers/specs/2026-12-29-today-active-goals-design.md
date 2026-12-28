# 今天页显示进行中的目标设计

日期：2026-12-29
分支：`eric/today-active-goals`

## 背景与目标

「目标」目前位于独立 tab（Web 为侧边栏入口）和日历事件中，日常打开应用默认落在「今天」页，进行中的目标容易被遗忘。本改动在「今天」页的日记之前展示全部进行中的目标，每个目标一行，帮助用户每天看见目标与截止倒计时；没有进行中的目标时整个区块不出现。

保持现有数据模型、同步协议、备份格式、接口和 MCP/AI 不变，不改数据库。

## 展示规则

- **位置**：小程序 `pages/home` 与 Web「今天」视图（`journal`）的日期头之后、「日记」标题之前，新增「进行中的目标」区块。
- **显示条件**：仅当选中日期是本机今天（`selectedDate === today`，Web 为 `date === todayDate`）且存在进行中目标时显示；切到昨天或更早日期不显示。没有进行中目标时整个区块不渲染，不显示标题、空状态或占位。
- **目标范围**：只显示 `status === 'active'` 的目标；已完成、已放弃的目标不显示。
- **排序**：与「目标」页一致，按截止日期升序，同日期按创建时间升序、ID 升序；已过期目标自然排在最前。
- **每行内容**：目标标题在左，单行显示，过长时省略号截断；右侧显示倒计时（复用 `countdownLabel`：剩余 N 天 / 今天截止 / 已过期 N 天），已过期使用现有警示色；行末显示 `›`。不显示截止日期、复盘数量等第二行信息。
- **区块标题**：沿用现有 `section-heading`，文案为「进行中的目标」，后附目标数量，与「此刻动态 N 则」样式一致。
- **点击**：整行可点击，进入该目标详情页（小程序 `pages/goal-detail`，Web `/goals/:id`），与日历目标事件跳转一致。
- **数量**：按需求展示全部进行中目标，不加折叠、数量上限、设置项或确认流程。

## 页面与代码归属

### 小程序

- `miniprogram/lib/goal-store.js` 新增并导出纯函数 `presentActiveGoals(goals, today)`：过滤进行中目标，按截止日期、创建时间、ID 升序排序，返回每项的 `{ id, title, deadline, countdown, overdue }`（`overdue` 为截止日期早于今天，`countdown` 使用 `countdownLabel`）。
- `miniprogram/pages/home/home.wxml`：无错误分支内（现有 `wx:else` 改为包裹区块和 `dayEntries` 模板的 `block`），在 `dayEntries` 之前增加区块；标题「进行中的目标」与数量；每行按钮带 `aria-label`（标题与倒计时），`data-id` 绑定目标 ID。
- `miniprogram/pages/home/home.js`：`refresh()` 通过 `getApp().getGoalStore()` 读取目标（无 goal store 的旧测试环境按无目标处理），调用 `presentActiveGoals` 写入 `activeGoals`；新增 `onOpenGoal` 跳转 `pages/goal-detail`。`onShow` 已有 `refresh()`，从目标页返回今天页时自动更新。
- `miniprogram/pages/home/home.wxss`：新增紧凑单行样式，复用现有纸张卡片、边框和色值；标题不换行并省略截断，倒计时不换行，过期沿用目标页警示色（`#9A6A2F`）。

### Web

- `web/src/goal-domain.ts` 新增并导出纯函数 `presentActiveGoals(goals, current)`，行为与小程序一致，返回 `{ id, title, deadline, countdown, overdue }[]`。
- `web/src/App.tsx`：`view === 'journal'` 的 `day-body` 顶部、日记标题之前渲染相同区块，条件为 `date === todayDate` 且存在进行中目标；目标来自 `goalsOf(state)`，点击调用现有 `writeGoalRoute({ goalId, editing: false })` 进入目标详情。
- `web/src/styles.css`：新增与日历目标列表协调的单行样式（标题省略、倒计时不换行、悬停边框使用现有 `--green`）。

## 错误与兼容

- 区块数据来自与目标页相同的本地目标存储，读取失败沿用今天页现有错误处理（显示错误信息），不单独提示。
- 旧环境没有目标存储时按无目标处理，今天页保持原样。
- 不涉及网络请求、同步、备份或跨端冲突处理。

## 测试与验收

- 小程序 `tests/goals.test.cjs`：`presentActiveGoals` 覆盖只保留进行中目标、按截止日期/创建时间排序、已过期标记、倒计时文案（剩余/今天截止/已过期）和空输入。
- 小程序页面测试：今天且存在进行中目标时显示区块与各行；无进行中目标（含仅有已结束目标）时不渲染区块；切到昨天时隐藏；点击行跳转对应目标详情。
- Web `web/tests/goals.test.js`：`presentActiveGoals` 的过滤、排序、倒计时与过期标记。
- 运行 `npm test`、`npm run check`、`npm run test:web`、`npm run build:web`；交互与布局改动使用模拟器验证今天页区块和点击跳转，并用 `LAYOUT_DEVICES='["iPhone 12/13 (Pro)"]' npm run test:layouts` 检查单机型布局。
- 更新文档：`README.md` 当前功能、`docs/web/开发与部署.md`、`docs/web/设计方案.md` 补充今天页进行中目标区块说明。

## 不在范围内

- 不显示已结束目标、截止日期、复盘数量或目标操作按钮（完成、放弃、删除、新建）。
- 不在昨天及更早日期显示，不提供空状态引导。
- 不修改目标页、日历页、MCP/AI 助手或数据存储。

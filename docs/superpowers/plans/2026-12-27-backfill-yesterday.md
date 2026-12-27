# 支持补记昨天（日记与 Moments）实施计划

> 执行方式：在 `eric/backfill-yesterday` 分支内按任务顺序内联执行，每个任务先写失败测试再实现。

**目标：** 允许新增今天和昨天的日记与 Moments，更早日期仍不能新增但已有记录可编辑、删除。

**架构：** 在 Web 与小程序各自日期工具中新增 `canCreateDate(date, today)`，所有新增校验和入口都复用它；服务端保持现有 ±1 天 UTC 容差校验，只更新错误文案；文档同步规则。

**技术栈：** React + TypeScript + Vitest、微信原生小程序 + node:test、FastAPI + pytest + PostgreSQL。

## 全局约束

- 日期按设备本地日历判断；错误码保持 `PAST_DATE`。
- 错误文案统一为「只能记录今天或昨天的日记或片段，更早的日期不能新增。」
- 昨天补写不自动获取位置与天气；仅写今天日记时自动获取。
- 不修改版本号、迁移和已有数据结构。

---

### Task 1: Web 日期窗口与存储校验

**文件：** `web/src/domain.ts`、`web/src/store.ts`、`web/tests/store.test.js`

**接口：** `export const canCreateDate = (value: string, current = today()) => value === current || value === shiftDate(current, -1);`

- [ ] 在 `web/tests/store.test.js` 把「只允许新增当天记录」改为：测试时钟 2026-12-23，昨天 `2026-12-22` 的日记和 Moment 可以新增；`2026-12-21` 的新日记拒绝 `PAST_DATE`；导入 `2026-12-20` 历史日记后仍可编辑和删除；增加 `canCreateDate` 边界断言（今天、昨天、前天、跨月）。
- [ ] 运行 `npm run test:web`，确认新断言失败。
- [ ] 在 `web/src/domain.ts` 增加并导出 `canCreateDate`。
- [ ] 在 `web/src/store.ts` 新增校验改为 `if (input.date > current) ...; if (!canCreateDate(input.date, current)) throw new DiaryError('PAST_DATE', '只能记录今天或昨天的日记或片段，更早的日期不能新增。');`（导入 `canCreateDate`）。
- [ ] 运行 `npm run test:web` 确认通过。

### Task 2: Web 工作台与编辑页入口

**文件：** `web/src/App.tsx`

- [ ] 导入 `canCreateDate`；在工作台计算 `const canCreate = canCreateDate(date, todayDate);`。
- [ ] 无日记空态增加昨天分支：眉题「给昨天补一页」、标题「昨天，过得怎么样？」、说明「昨天忘了写？现在还来得及补上。」、按钮「补写昨天的日记 ＋」；更早日期保持「这一天没有日记」。
- [ ] 片段标题按钮 `{canCreate && ...}`；空片段文案增加昨天分支「昨天没有片段。想起来了，也可以补记一刻。」，更早保持「这一天没有片段。」
- [ ] 编辑页 `pastCreate` 改为 `!entry?.current && !canCreateDate(editorTarget.date, today())`，文案改为统一 `PAST_DATE` 文案。
- [ ] 编辑页占位文案：日记区分今天/昨天/那一天；Moment 今天保持「此时此刻，有什么想留下？」其他显示「那时有什么想留下的？」。自动定位继续仅对 `date === today()` 生效。
- [ ] 运行 `npm run test:web` 与 `npm run build:web`。

### Task 3: 小程序日期工具与本地存储校验

**文件：** `miniprogram/lib/calendar.js`、`miniprogram/lib/diary-store.js`、`tests/calendar.test.cjs`、`tests/diary-store.test.cjs`

**接口：** `canCreateDate(value, today = formatDate(new Date()))` 从 `lib/calendar.js` 导出。

- [ ] `tests/calendar.test.cjs` 增加 `canCreateDate` 断言：`('2026-12-23','2026-12-23')` 为真、`('2026-12-22','2026-12-23')` 为真、`('2026-12-21','2026-12-23')` 为假、`('2026-12-31','2027-01-01')` 为真。
- [ ] `tests/diary-store.test.cjs` 改写日期规则测试：昨天 `2026-12-22` 日记和 Moment 可新增，`2026-12-21` 新增拒绝 `PAST_DATE`，导入 `2026-12-20` 历史日记仍可编辑、删除。
- [ ] 先运行 `npm test` 确认失败。
- [ ] 在 `miniprogram/lib/calendar.js` 实现并导出 `canCreateDate`。
- [ ] 在 `miniprogram/lib/diary-store.js` 引入 `canCreateDate`，新增分支改为 `if (normalized.date > current) ...; if (!canCreateDate(normalized.date, current)) fail('PAST_DATE', '只能记录今天或昨天的日记或片段，更早的日期不能新增。');`。
- [ ] 运行 `npm test` 确认通过。

### Task 4: 小程序页面入口、模板与编辑器

**文件：** `miniprogram/pages/home/home.js`、`miniprogram/pages/home/home.wxml`、`miniprogram/pages/calendar/calendar.js`、`miniprogram/pages/calendar/calendar.wxml`、`miniprogram/templates/entries.wxml`、`miniprogram/pages/editor/editor.js`、`tests/editor.test.cjs`、`tests/entry-actions.test.cjs`

- [ ] 首页和日历页计算 `canCreate: canCreateDate(selectedDate, today)`，模板数据传 `data="{{diary, moments, isToday, canCreate}}"`。
- [ ] `entries.wxml` 增加昨天空日记分支（「给昨天补一页」「昨天，过得怎么样？」「昨天忘了写？现在还来得及补上。」「补写昨天的日记 ＋」），`write-moment` 条件改为 `canCreate`，空片段文案增加昨天分支「昨天没有片段。想起来了，也可以补记一刻。」。
- [ ] `editor.js` 导入 `shiftDate`，占位文案按今天/昨天/其他日期区分；`isTodayDiary` 自动定位判断保持仅今天。
- [ ] `tests/editor.test.cjs` 保留「补记过去日期不显示地点天气也不请求定位」并确认昨天日期仍不定位，同时断言昨天日记占位文案为「昨天发生了什么？…」。
- [ ] `tests/entry-actions.test.cjs` 增加模板静态断言：存在 `wx:if="{{canCreate}}"`、不存在仅 `isToday` 的写 Moment 按钮。
- [ ] 运行 `npm test` 与 `npm run check`。

### Task 5: 服务端校验文案与测试

**文件：** `server/api.py`、`server/tests/test_api.py`

- [ ] 在 `server/tests/test_api.py` 增加用例：以当前 UTC 时间对齐昨天创建日记和 Moment 成功；UTC 前天日期创建失败并返回 `PAST_DATE`；已有历史记录仍可修改（保留原用例）。
- [ ] 运行 `npm run test:server` 确认新用例先失败。
- [ ] `server/api.py` 将 `PAST_DATE` 文案改为「只能记录今天或昨天的日记或片段，更早的日期不能新增。」，校验逻辑保持 `abs(...) > 1`。
- [ ] 运行 `npm run test:server` 确认通过。

### Task 6: 文档与最终验证

**文件：** `AGENTS.md`、`README.md`、`docs/web/开发与部署.md`、`docs/云端同步部署.md`、`docs/web/AI助手需求设计.md`、`docs/web/设计方案.md`

- [ ] 将规则说明统一为：可新增今天和昨天的日记与 Moments，更早日期不能新增，更早的已有记录可查看、修改和删除；位置天气仍仅写今天日记时自动获取。
- [ ] 修正 `docs/web/设计方案.md` 中「用户可补记过去的日期」的过时描述。
- [ ] 运行 `npm test`、`npm run check`、`npm run test:web`、`npm run build:web`、`npm run test:server`（独立测试数据库）与 `git diff --check`。
- [ ] 按事项提交：实现与测试、文档分开提交。

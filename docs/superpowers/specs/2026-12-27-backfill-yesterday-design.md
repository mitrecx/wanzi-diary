# 支持补记昨天（日记与 Moments）设计

日期：2026-12-27  
分支：`eric/backfill-yesterday`  
状态：已与用户确认

## 背景与目标

- 现状：只能新增今天（设备本地日期）的日记和 Moments；更早的已有记录可以查看、修改和删除；备份恢复历史记录属于例外。
- 问题：前一天忘记记录、第二天仍记得时无法补写，这段记忆会永久缺失。
- 目标：允许新增**今天和昨天**的日记与 Moments；更早日期仍不允许新增；更早的已有记录仍可编辑和删除。

## 规则

- 日期一律按设备本地日历计算。可新增日期为 `date === today || date === today - 1`，跨 0 点后窗口自动前移。
- Web 在 `web/src/domain.ts` 提供 `canCreateDate(date, today)`；小程序在 `miniprogram/lib/calendar.js` 提供同名函数。
- 服务端保持现有兜底校验：创建记录时 `|entry_date - UTC(createdAt).date| <= 1`，使用客户端创建时间而非同步时间，兼容时区与离线跨天同步；本次只更新错误文案。北京时间下本地今天和昨天都满足该校验；若以后面向非 UTC+8 用户，再引入客户端时区校验。
- 错误码沿用 `PAST_DATE`；提示文案统一为「只能记录今天或昨天的日记或片段，更早的日期不能新增。」
- 备份导入历史记录、编辑和删除已有历史记录的规则不变。

## 交互与文案

- Web 工作台与小程序首页、日历：
  - 今天无日记：保持「今天，过得怎么样？」「写今天的日记」。
  - 昨天无日记：「给昨天补一页」「昨天，过得怎么样？」「昨天忘了写？现在还来得及补上。」「补写昨天的日记 ＋」。
  - 昨天无 Moments：显示「＋ 记一刻」，空态「昨天没有片段。想起来了，也可以补记一刻。」
  - 更早日期：保持「这一天没有日记 / 这一天没有片段」，不显示新增入口。
  - 「记一刻」在可新增日期（今天、昨天）显示。
- Web 直接打开新增编辑地址（`/edit/...`）：日期不在可新增窗口时显示上述 `PAST_DATE` 文案。
- 编辑页占位文案区分今天、昨天和其他日期；编辑已有更早记录的其他行为不变。
- 位置与天气：仅写今天的日记时自动获取（现有逻辑不改）；补写昨天不自动定位。
- 既有行为保持：补记的 Moment 仍按 `createdAt` 显示时刻；服务端宽容校验不新增时区字段。

## 涉及文件

- Web：`web/src/domain.ts`、`web/src/store.ts`、`web/src/App.tsx`、`web/tests/store.test.js`。
- 小程序：`miniprogram/lib/calendar.js`、`miniprogram/lib/diary-store.js`、`miniprogram/pages/home/home.{js,wxml}`、`miniprogram/pages/calendar/calendar.{js,wxml}`、`miniprogram/templates/entries.wxml`、`miniprogram/pages/editor/editor.js`、`tests/calendar.test.cjs`、`tests/diary-store.test.cjs`、`tests/editor.test.cjs`。
- 服务端：`server/api.py`、`server/tests/test_api.py`。
- 文档：`AGENTS.md`、`README.md`、`docs/web/开发与部署.md`、`docs/云端同步部署.md`、`docs/web/AI助手需求设计.md`、`docs/web/设计方案.md`。

## 非目标

- 不开放任意历史日期补记。
- 不修改位置天气授权和记录逻辑。
- 不调整 AI 助手只读能力。
- 不修改既有数据、迁移和版本号。

## 验证

- `npm test`：小程序逻辑、日历、编辑器、存储规则。
- `npm run check`：小程序项目检查。
- `npm run test:web`、`npm run build:web`：Web 逻辑与构建。
- `npm run test:server`：服务端在独立测试数据库中的日期校验。
- 交互与布局改动按影响范围运行模拟器验收；模拟器不能替代真机与真实微信验收。

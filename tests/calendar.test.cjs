const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMonthGrid, shiftMonth, countWords, formatDate, dateLabel, canCreateDate } = require('../miniprogram/lib/calendar');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createMemoryStorage } = require('./helpers/storage.cjs');
const { loadPage } = require('./helpers/page.cjs');

test('日历以周一开始，正确覆盖闰年二月与跨年空白日期', () => {
  const grid = createMonthGrid('2024-02', '2026-12-23', []);
  assert.equal(grid[0].date, '2024-01-29');
  assert.equal(grid[3].day, 1);
  assert.equal(grid.filter(cell => cell.inMonth).length, 29);
  assert.equal(grid.length % 7, 0);
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
});

test('日记和多个 Moments 的标记可以共存，未来日期不可选择', () => {
  const grid = createMonthGrid('2026-12', '2026-12-23', [{ date: '2026-12-23', hasDiary: true, momentCount: 3 }]);
  const today = grid.find(cell => cell.date === '2026-12-23');
  assert.equal(today.isToday, true);
  assert.equal(today.hasDiary, true);
  assert.equal(today.momentCount, 3);
  assert.equal(grid.find(cell => cell.date === '2026-12-24').isFuture, true);
});

test('月历日期格标记目标事件日期', () => {
  const grid = createMonthGrid('2026-12', '2026-12-23', [], ['2026-12-23', '2027-01-02']);
  assert.equal(grid.find(cell => cell.date === '2026-12-23').hasGoal, true);
  assert.equal(grid.find(cell => cell.date === '2026-12-24').hasGoal, false);
  assert.equal(grid.find(cell => cell.date === '2027-01-02').hasGoal, true);
});

test('按用户本地日期格式化，字数不计空白且不会把 emoji 拆成两个字', () => {
  assert.equal(formatDate(new Date(2026, 11, 23, 1, 2)), '2026-12-23');
  assert.equal(countWords(' 你好\n世界🙂 '), 5);
  assert.equal(dateLabel('2026-12-23', '2026-12-23'), '今天');
  assert.equal(dateLabel('2026-12-22', '2026-12-23'), '昨天');
  assert.equal(canCreateDate('2026-12-23', '2026-12-23'), true);
  assert.equal(canCreateDate('2026-12-22', '2026-12-23'), true);
  assert.equal(canCreateDate('2026-12-21', '2026-12-23'), false);
  assert.equal(canCreateDate('2026-12-31', '2027-01-01'), true);
  assert.equal(canCreateDate('2026-12-30', '2027-01-01'), false);
});

test('日历页的此刻片段按时间逆序展示，与首页一致', () => {
  const base = new Date();
  const at = (hours, minutes) => { const value = new Date(base); value.setHours(hours, minutes, 0, 0); return value; };
  const date = formatDate(at(9, 0));
  let now = at(9, 0);
  const store = createDiaryStore(createMemoryStorage(), { now: () => now });
  store.saveEntry({ type: 'moment', date, content: '早上第一条' });
  now = at(10, 30);
  store.saveEntry({ type: 'moment', date, content: '上午第二条' });
  now = at(21, 15);
  store.saveEntry({ type: 'moment', date, content: '晚上第三条' });
  const page = loadPage('pages/calendar/calendar.js', { getStore: () => store, globalData: {} });
  page.onLoad();
  page.onShow();
  assert.equal(page.data.selectedDate, date);
  assert.deepEqual(page.data.moments.map(entry => entry.content), ['晚上第三条', '上午第二条', '早上第一条']);
});

test('首页和日历页只在今天和昨天显示新增入口', () => {
  const { formatDate: currentDate, shiftDate } = require('../miniprogram/lib/calendar');
  const today = currentDate(new Date());
  const yesterday = shiftDate(today, -1);
  const earlier = shiftDate(today, -2);
  const store = createDiaryStore(createMemoryStorage());
  const home = loadPage('pages/home/home.js', { getStore: () => store, globalData: {} });
  home.onLoad();
  home.onShow();
  assert.equal(home.data.isToday, true);
  assert.equal(home.data.canCreate, true);
  home.onPreviousDay();
  assert.equal(home.data.selectedDate, yesterday);
  assert.equal(home.data.isToday, false);
  assert.equal(home.data.canCreate, true);
  home.onPreviousDay();
  assert.equal(home.data.selectedDate, earlier);
  assert.equal(home.data.canCreate, false);

  const calendar = loadPage('pages/calendar/calendar.js', { getStore: () => store, globalData: {} });
  calendar.onLoad();
  calendar.onShow();
  calendar.onSelectDay({ currentTarget: { dataset: { date: yesterday } } });
  assert.equal(calendar.data.selectedDate, yesterday);
  assert.equal(calendar.data.canCreate, true);
  calendar.onSelectDay({ currentTarget: { dataset: { date: earlier } } });
  assert.equal(calendar.data.selectedDate, earlier);
  assert.equal(calendar.data.canCreate, false);
});

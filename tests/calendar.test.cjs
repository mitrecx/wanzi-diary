const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMonthGrid, shiftMonth, countWords, formatDate, dateLabel, canCreateDate, relativeDayLabel, weekLabel, ringVariant, seasonOfMonth } = require('../miniprogram/lib/calendar');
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

test('选中日期显示距离今天的天数', () => {
  assert.equal(relativeDayLabel('2026-12-28', '2026-12-28'), '今天');
  assert.equal(relativeDayLabel('2027-02-13', '2026-12-28'), '距离今天还有 47 天');
  assert.equal(relativeDayLabel('2026-12-21', '2026-12-28'), '距离今天已过去 7 天');
  assert.equal(relativeDayLabel('2027-01-01', '2026-12-31'), '距离今天还有 1 天');
  assert.equal(relativeDayLabel('2026-12-31', '2027-01-01'), '距离今天已过去 1 天');
  assert.equal(relativeDayLabel('2028-02-28', '2028-03-01'), '距离今天已过去 2 天');
});

test('按日历年和周一开始计算日期所在年周数', () => {
  assert.equal(weekLabel('2026-01-01'), '2026年第1周');
  assert.equal(weekLabel('2026-12-28'), '2026年第53周');
  assert.equal(weekLabel('2026-12-29'), '2026年第53周');
  assert.equal(weekLabel('2027-01-01'), '2027年第1周');
  assert.equal(weekLabel('2027-01-03'), '2027年第1周');
  assert.equal(weekLabel('2027-01-04'), '2027年第2周');
  assert.equal(weekLabel('2024-12-30'), '2024年第53周');
});

test('手写圈按日期稳定选择不同样式', () => {
  assert.equal(ringVariant('2026-12-28', 6), ringVariant('2026-12-28', 6));
  const variants = new Set(Array.from({ length: 31 }, (_, index) => ringVariant(`2026-12-${String(index + 1).padStart(2, '0')}`, 6)));
  assert.equal(variants.size, 6);
  assert.equal(ringVariant('2026-12-28', 8) >= 0 && ringVariant('2026-12-28', 8) < 8, true);
});

test('月份映射春夏秋冬季节', () => {
  assert.deepEqual([3, 4, 5].map(seasonOfMonth), ['spring', 'spring', 'spring']);
  assert.deepEqual([6, 7, 8].map(seasonOfMonth), ['summer', 'summer', 'summer']);
  assert.deepEqual([9, 10, 11].map(seasonOfMonth), ['autumn', 'autumn', 'autumn']);
  assert.deepEqual([12, 1, 2].map(seasonOfMonth), ['winter', 'winter', 'winter']);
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
  assert.equal(page.data.grid.find(cell => cell.date === date).hasRecord, true);
  assert.equal(page.data.grid.some(cell => cell.hasRecord && cell.date !== date), false);
});

test('日历页展示目标截止与结束事件，支持未来日期与月份并跳转目标', () => {
  const { formatDate, shiftMonth, shiftDate } = require('../miniprogram/lib/calendar');
  const { createGoalStore, remainingDays } = require('../miniprogram/lib/goal-store');
  const { festivalsOnDate } = require('../miniprogram/lib/festivals');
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
  const monthNumber = Number(today.slice(5, 7));
  assert.equal(page.data.monthNumber, monthNumber);
  assert.equal(page.data.season, seasonOfMonth(monthNumber));
  const todayWeekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  assert.equal(page.data.grid.find(cell => cell.date === today).weekend, todayWeekday === 0 || todayWeekday === 6);
  assert.equal(page.data.grid.filter(cell => cell.weekend).length % 2, 0);
  const todayFestivals = festivalsOnDate(today);
  const todayCell = page.data.grid.find(cell => cell.date === today);
  assert.equal(todayCell.festivalLabel, todayFestivals.length ? todayFestivals[0].name : '');
  assert.deepEqual(page.data.festivals.map(item => item.name), todayFestivals.map(item => item.name));
  assert.equal(page.data.grid.some(cell => cell.festivalLabel), true);
  const festivalCell = page.data.grid.find(cell => cell.inMonth && cell.date <= today && cell.festivalLabel);
  if (festivalCell) {
    page.onSelectDay({ currentTarget: { dataset: { date: festivalCell.date } } });
    assert.deepEqual(page.data.festivals.map(item => item.name), festivalsOnDate(festivalCell.date).map(item => item.name));
    page.onSelectDay({ currentTarget: { dataset: { date: today } } });
  }
  assert.deepEqual(page.data.goals.map(item => item.tag), ['已完成']);
  assert.equal(page.data.goals.find(item => item.tag === '已完成').meta, time);
  assert.equal(page.data.relativeLabel, '今天');
  assert.equal(page.data.weekLabel, weekLabel(today));
  const todayGridCell = page.data.grid.find(cell => cell.date === today);
  assert.equal(todayGridCell.goalDeadline, false);
  assert.equal(todayGridCell.goalEnded, true);
  const plainFuture = shiftDate(today, 1) === futureDeadline ? shiftDate(today, 2) : shiftDate(today, 1);
  page.onSelectDay({ currentTarget: { dataset: { date: plainFuture } } });
  assert.equal(page.data.selectedDate, plainFuture);
  assert.equal(page.data.canCreate, false);
  assert.equal(page.data.relativeLabel, relativeDayLabel(plainFuture, today));
  assert.equal(page.data.weekLabel, weekLabel(plainFuture));
  assert.deepEqual(page.data.goals, []);
  const plainCell = page.data.grid.find(cell => cell.date === plainFuture);
  assert.equal(plainCell.hasGoal, false);
  assert.equal(plainCell.goalDeadline, false);
  assert.equal(plainCell.goalEnded, false);
  page.onSelectDay({ currentTarget: { dataset: { date: futureDeadline } } });
  assert.equal(page.data.selectedDate, futureDeadline);
  assert.equal(page.data.month, nextMonth);
  assert.deepEqual(page.data.goals.map(item => item.tag), ['截止']);
  assert.equal(page.data.goals[0].meta, `剩余 ${remainingDays(futureDeadline, today)} 天`);
  const deadlineCell = page.data.grid.find(cell => cell.date === futureDeadline);
  assert.equal(deadlineCell.goalDeadline, true);
  assert.equal(deadlineCell.goalEnded, false);
  page.onOpenGoal({ currentTarget: { dataset: { id: active.id } } });
  assert.equal(opened, `/pages/goal-detail/goal-detail?id=${encodeURIComponent(active.id)}`);
  const monthAfter = shiftMonth(nextMonth, 1);
  page.onNextMonth();
  assert.equal(page.data.month, monthAfter);
  assert.equal(page.data.selectedDate, `${monthAfter}-01`);
  page.onMonthPick({ detail: { value: `${shiftMonth(monthAfter, 1)}-01` } });
  assert.equal(page.data.month, shiftMonth(monthAfter, 1));
  page.onPreviousMonth();
  assert.equal(page.data.month, monthAfter);
  page.onPreviousMonth();
  assert.equal(page.data.month, nextMonth);
  page.onPreviousMonth();
  assert.equal(page.data.month, today.slice(0, 7));
  assert.equal(page.data.selectedDate, today);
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
  assert.equal(calendar.data.relativeLabel, '距离今天已过去 2 天');
  const future = shiftDate(today, 1);
  calendar.onSelectDay({ currentTarget: { dataset: { date: future } } });
  assert.equal(calendar.data.selectedDate, future);
  assert.equal(calendar.data.isToday, false);
  assert.equal(calendar.data.canCreate, false);
  assert.equal(calendar.data.relativeLabel, '距离今天还有 1 天');
});

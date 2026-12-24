const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMonthGrid, shiftMonth, countWords, formatDate, dateLabel } = require('../miniprogram/lib/calendar');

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

test('按用户本地日期格式化，字数不计空白且不会把 emoji 拆成两个字', () => {
  assert.equal(formatDate(new Date(2026, 11, 23, 1, 2)), '2026-12-23');
  assert.equal(countWords(' 你好\n世界🙂 '), 5);
  assert.equal(dateLabel('2026-12-23', '2026-12-23'), '今天');
  assert.equal(dateLabel('2026-12-22', '2026-12-23'), '昨天');
});

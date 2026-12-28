const assert = require('node:assert/strict');
const { test } = require('node:test');
const { festivalsOnDate, festivalLabel, lunarDate } = require('../miniprogram/lib/festivals');

test('节日覆盖农历、公历、节气与国际节日并去重', () => {
  assert.deepEqual(festivalsOnDate('2026-01-01'), [{ name: '元旦', kind: 'solar' }]);
  assert.deepEqual(festivalsOnDate('2026-02-16'), [{ name: '除夕', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-02-17'), [{ name: '春节', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-03-03'), [{ name: '元宵', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-04-05'), [{ name: '清明', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-05-01'), [{ name: '劳动节', kind: 'solar' }]);
  assert.deepEqual(festivalsOnDate('2026-05-10'), [{ name: '母亲节', kind: 'international' }]);
  assert.deepEqual(festivalsOnDate('2026-06-19'), [{ name: '端午', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-06-21'), [{ name: '夏至', kind: 'term' }, { name: '父亲节', kind: 'international' }]);
  assert.deepEqual(festivalsOnDate('2026-08-19'), [{ name: '七夕', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-09-25'), [{ name: '中秋', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-10-18'), [{ name: '重阳', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2026-11-26'), [{ name: '感恩节', kind: 'international' }]);
  assert.deepEqual(festivalsOnDate('2026-12-22'), [{ name: '冬至', kind: 'term' }]);
  assert.deepEqual(festivalsOnDate('2026-12-25'), [{ name: '圣诞节', kind: 'international' }]);
  assert.deepEqual(festivalsOnDate('2027-01-15'), [{ name: '腊八', kind: 'traditional' }]);
  assert.deepEqual(festivalsOnDate('2020-10-01'), [{ name: '中秋', kind: 'traditional' }, { name: '国庆节', kind: 'solar' }]);
  assert.equal(festivalLabel('2026-06-21'), '夏至·父亲节');
  assert.deepEqual(festivalsOnDate('2026-12-28'), []);
  assert.deepEqual(festivalsOnDate('not-a-date'), []);
});

test('农历转换覆盖闰月与 1900-2100 边界', () => {
  assert.deepEqual(lunarDate('2025-07-25'), { year: 2025, month: 6, day: 1, isLeap: true });
  assert.deepEqual(lunarDate('2026-02-17'), { year: 2026, month: 1, day: 1, isLeap: false });
  assert.equal(lunarDate('1899-12-31'), null);
  assert.equal(lunarDate('2101-02-01'), null);
  assert.deepEqual(festivalsOnDate('1899-01-01'), [{ name: '元旦', kind: 'solar' }]);
  assert.deepEqual(festivalsOnDate('2101-02-01'), []);
});

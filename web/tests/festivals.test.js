import { describe, expect, it } from 'vitest';
import { festivalLabel, festivalsOnDate, lunarDate } from '../src/festivals';

describe('日历节日与节气', () => {
  it('覆盖农历、公历、节气与国际节日并去重', () => {
    expect(festivalsOnDate('2026-01-01')).toEqual([{ name: '元旦', kind: 'solar' }]);
    expect(festivalsOnDate('2026-02-16')).toEqual([{ name: '除夕', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-02-17')).toEqual([{ name: '春节', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-03-03')).toEqual([{ name: '元宵', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-04-05')).toEqual([{ name: '清明', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-05-01')).toEqual([{ name: '劳动节', kind: 'solar' }]);
    expect(festivalsOnDate('2026-05-10')).toEqual([{ name: '母亲节', kind: 'international' }]);
    expect(festivalsOnDate('2026-06-19')).toEqual([{ name: '端午', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-06-21')).toEqual([{ name: '夏至', kind: 'term' }, { name: '父亲节', kind: 'international' }]);
    expect(festivalsOnDate('2026-08-19')).toEqual([{ name: '七夕', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-09-25')).toEqual([{ name: '中秋', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-10-18')).toEqual([{ name: '重阳', kind: 'traditional' }]);
    expect(festivalsOnDate('2026-11-26')).toEqual([{ name: '感恩节', kind: 'international' }]);
    expect(festivalsOnDate('2026-12-22')).toEqual([{ name: '冬至', kind: 'term' }]);
    expect(festivalsOnDate('2026-12-25')).toEqual([{ name: '圣诞节', kind: 'international' }]);
    expect(festivalsOnDate('2027-01-15')).toEqual([{ name: '腊八', kind: 'traditional' }]);
    expect(festivalsOnDate('2020-10-01')).toEqual([{ name: '中秋', kind: 'traditional' }, { name: '国庆节', kind: 'solar' }]);
    expect(festivalLabel('2026-06-21')).toBe('夏至·父亲节');
    expect(festivalsOnDate('2026-12-28')).toEqual([]);
    expect(festivalsOnDate('not-a-date')).toEqual([]);
  });

  it('农历转换覆盖闰月与 1900-2100 边界', () => {
    expect(lunarDate('2025-07-25')).toEqual({ year: 2025, month: 6, day: 1, isLeap: true });
    expect(lunarDate('2026-02-17')).toEqual({ year: 2026, month: 1, day: 1, isLeap: false });
    expect(lunarDate('1899-12-31')).toBeNull();
    expect(lunarDate('2101-02-01')).toBeNull();
    expect(festivalsOnDate('1899-01-01')).toEqual([{ name: '元旦', kind: 'solar' }]);
    expect(festivalsOnDate('2101-02-01')).toEqual([]);
  });
});

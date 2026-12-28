const LUNAR_INFO = [0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2, 0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x18da3, 0x095b0, 0x14977, 0x04970, 0x0a4b0, 0x1b0b6, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970, 0x06566, 0x0d4a0, 0x0ea50, 0x16a95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950, 0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557, 0x06ca0, 0x0b550, 0x15355, 0x04db0, 0x025b0, 0x18573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0, 0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0, 0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b6a0, 0x195a6, 0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x1ad47, 0x0ab60, 0x09570, 0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096e5, 0x092e0, 0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5, 0x0a950, 0x0b4a0, 0x0bca4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x05270, 0x0a930, 0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4f0, 0x05260, 0x0ea65, 0x0d520, 0x0daa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45, 0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0, 0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0, 0x092e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4, 0x092d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0, 0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160, 0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0, 0x0d150, 0x0f252, 0x0d520];
const SOLAR_TERM_NAMES = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];
const SOLAR_TERM_INFO = [0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693, 263343, 285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532, 504758];
const SOLAR_FESTIVALS: Record<string, string> = { '01-01': '元旦', '03-08': '妇女节', '03-12': '植树节', '05-01': '劳动节', '05-04': '青年节', '06-01': '儿童节', '07-01': '建党节', '08-01': '建军节', '09-10': '教师节', '10-01': '国庆节' };
const INTERNATIONAL_FIXED: Record<string, string> = { '02-14': '情人节', '04-01': '愚人节', '10-31': '万圣夜', '12-24': '平安夜', '12-25': '圣诞节' };
const LUNAR_FESTIVALS: Record<string, string> = { '1-1': '春节', '1-15': '元宵', '5-5': '端午', '7-7': '七夕', '8-15': '中秋', '9-9': '重阳', '12-8': '腊八' };
const LUNAR_MIN_YEAR = 1900;
const LUNAR_MAX_YEAR = 2100;

export type FestivalKind = 'traditional' | 'solar' | 'term' | 'international';
export interface Festival { name: string; kind: FestivalKind }

const pad2 = (value: number) => String(value).padStart(2, '0');

function parseDate(date: string): { year: number; month: number; day: number } | null {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [year, month, day] = date.split('-').map(Number);
  if (year < 1000) return null;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() + 1 !== month || parsed.getUTCDate() !== day) return null;
  return { year, month, day };
}

function lunarYearDays(year: number): number {
  let sum = 348;
  const info = LUNAR_INFO[year - LUNAR_MIN_YEAR];
  for (let mask = 0x8000; mask > 0x8; mask >>= 1) sum += info & mask ? 1 : 0;
  return sum + lunarLeapDays(year);
}

function lunarLeapMonth(year: number): number {
  return LUNAR_INFO[year - LUNAR_MIN_YEAR] & 0xf;
}

function lunarLeapDays(year: number): number {
  if (!lunarLeapMonth(year)) return 0;
  return LUNAR_INFO[year - LUNAR_MIN_YEAR] & 0x10000 ? 30 : 29;
}

function lunarMonthDays(year: number, month: number): number {
  return LUNAR_INFO[year - LUNAR_MIN_YEAR] & (0x10000 >> month) ? 30 : 29;
}

export function lunarDate(date: string): { year: number; month: number; day: number; isLeap: boolean } | null {
  const parts = parseDate(date);
  if (!parts) return null;
  let offset = Math.round((Date.UTC(parts.year, parts.month - 1, parts.day) - Date.UTC(1900, 0, 31)) / 86400000);
  if (offset < 0) return null;
  let year = LUNAR_MIN_YEAR;
  while (year <= LUNAR_MAX_YEAR) {
    const days = lunarYearDays(year);
    if (offset < days) break;
    offset -= days;
    year += 1;
  }
  if (year > LUNAR_MAX_YEAR) return null;
  const leap = lunarLeapMonth(year);
  let isLeap = false;
  let month = 1;
  for (; month <= 12; month += 1) {
    const days = lunarMonthDays(year, month);
    if (offset < days) break;
    offset -= days;
    if (leap === month) {
      const leapDays = lunarLeapDays(year);
      if (offset < leapDays) { isLeap = true; break; }
      offset -= leapDays;
    }
  }
  return { year, month, day: offset + 1, isLeap };
}

export function solarTermDate(year: number, index: number): string {
  const offset = 31556925974.7 * (year - 1900) + SOLAR_TERM_INFO[index] * 60000 + Date.UTC(1900, 0, 6, 2, 5);
  const date = new Date(offset);
  return `${year}-${pad2(Math.floor(index / 2) + 1)}-${pad2(date.getUTCDate())}`;
}

function nthWeekdayDate(year: number, month: number, weekday: number, ordinal: number): number {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((weekday - firstWeekday + 7) % 7) + 7 * (ordinal - 1);
}

export function festivalsOnDate(date: string): Festival[] {
  const parts = parseDate(date);
  if (!parts) return [];
  const { year, month, day } = parts;
  const monthDay = `${pad2(month)}-${pad2(day)}`;
  const list: Festival[] = [];
  const add = (name: string, kind: FestivalKind) => { if (!list.some(item => item.name === name)) list.push({ name, kind }); };
  const lunar = lunarDate(date);
  if (lunar && !lunar.isLeap && LUNAR_FESTIVALS[`${lunar.month}-${lunar.day}`]) add(LUNAR_FESTIVALS[`${lunar.month}-${lunar.day}`], 'traditional');
  if (lunar && lunar.month === 12) {
    const lastIsLeap = lunarLeapMonth(lunar.year) === 12;
    const lastDays = lunarMonthDays(lunar.year, 12);
    if (lunar.isLeap === lastIsLeap && lunar.day === (lastIsLeap ? lunarLeapDays(lunar.year) : lastDays)) add('除夕', 'traditional');
  }
  if (year >= LUNAR_MIN_YEAR && year <= LUNAR_MAX_YEAR) {
    if (solarTermDate(year, 6) === date) add('清明', 'traditional');
    for (let index = 0; index < SOLAR_TERM_NAMES.length; index += 1) {
      if (solarTermDate(year, index) === date) { add(SOLAR_TERM_NAMES[index], 'term'); break; }
    }
  }
  if (SOLAR_FESTIVALS[monthDay]) add(SOLAR_FESTIVALS[monthDay], 'solar');
  if (INTERNATIONAL_FIXED[monthDay]) add(INTERNATIONAL_FIXED[monthDay], 'international');
  if (month === 5 && day === nthWeekdayDate(year, 5, 0, 2)) add('母亲节', 'international');
  if (month === 6 && day === nthWeekdayDate(year, 6, 0, 3)) add('父亲节', 'international');
  if (month === 11 && day === nthWeekdayDate(year, 11, 4, 4)) add('感恩节', 'international');
  return list;
}

export function festivalLabel(date: string): string {
  return festivalsOnDate(date).map(item => item.name).join('·');
}

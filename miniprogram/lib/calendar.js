const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatDate(value) {
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1000) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() + 1 === month && parsed.getUTCDate() === day;
}

function utcDate(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function utcKey(value) {
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
}

function shiftDate(value, amount) {
  const parsed = utcDate(value);
  parsed.setUTCDate(parsed.getUTCDate() + amount);
  return utcKey(parsed);
}

function shiftMonth(value, amount) {
  const [year, month] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1 + amount, 1));
  return `${parsed.getUTCFullYear()}-${pad(parsed.getUTCMonth() + 1)}`;
}

function countWords(value) {
  return Array.from(String(value || '').replace(/\s/g, '')).length;
}

function dateLabel(value, today = formatDate(new Date())) {
  if (value === today) return '今天';
  if (value === shiftDate(today, -1)) return '昨天';
  const [, month, day] = value.split('-').map(Number);
  return `${month}月${day}日`;
}

function dateParts(value) {
  const [year, month, day] = value.split('-').map(Number);
  return { year, month, day, dayText: pad(day), weekday: WEEKDAYS[utcDate(value).getUTCDay()], label: `${year}年${month}月${day}日` };
}

function canCreateDate(value, today = formatDate(new Date())) {
  return value === today || value === shiftDate(today, -1);
}

function relativeDayLabel(value, today = formatDate(new Date())) {
  const [year, month, day] = value.split('-').map(Number);
  const [currentYear, currentMonth, currentDay] = today.split('-').map(Number);
  const days = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(currentYear, currentMonth - 1, currentDay)) / 86400000);
  if (days === 0) return '今天';
  if (days > 0) return `距离今天还有 ${days} 天`;
  return `距离今天已过去 ${Math.abs(days)} 天`;
}

function weekLabel(value) {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const weekYear = date.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
  return `${weekYear}年第${week}周`;
}

function ringVariant(date, count = 6) {
  let hash = 2166136261;
  for (let index = 0; index < date.length; index += 1) {
    hash ^= date.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % count;
}

function seasonOfMonth(month) {
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

function createMonthGrid(month, today = formatDate(new Date()), summaries = [], goalDates = []) {
  const first = utcDate(`${month}-01`);
  const offset = (first.getUTCDay() + 6) % 7;
  const [year, monthNumber] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const length = Math.max(35, Math.ceil((offset + days) / 7) * 7);
  const summaryMap = {};
  summaries.forEach(summary => { summaryMap[summary.date] = summary; });
  const goalSet = new Set(goalDates || []);
  return Array.from({ length }, (_, index) => {
    const date = shiftDate(`${month}-01`, index - offset);
    const summary = summaryMap[date] || {};
    return {
      date,
      day: Number(date.slice(8)),
      inMonth: date.slice(0, 7) === month,
      isToday: date === today,
      isFuture: date > today,
      hasDiary: Boolean(summary.hasDiary),
      momentCount: summary.momentCount || 0,
      hasGoal: goalSet.has(date)
    };
  });
}

module.exports = { formatDate, isValidDate, shiftDate, shiftMonth, countWords, dateLabel, dateParts, canCreateDate, relativeDayLabel, weekLabel, ringVariant, seasonOfMonth, createMonthGrid };

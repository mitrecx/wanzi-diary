export type Kind = 'diary' | 'moment';
export interface Attachment { id: string; width: number; height: number }
export interface EntryInput { type: Kind; date: string; title: string; content: string; place: string; weather: string; attachments?: Attachment[] }
export interface Entry extends Omit<EntryInput, 'attachments'> { attachments: Attachment[]; id: string; revision: number; createdAt: string; updatedAt: string }
export interface Remote { id: string; revision: number; sequence: number; deleted: boolean; entry: Entry | null }
export interface Mutation { mutationId: string; entryId: string; baseRevision: number; deleted: boolean; entry: (EntryInput & { createdAt: string }) | null }
export interface Session { userId: string; csrfToken: string; expiresAt: string }
export interface LoginRequest { id: string; state: string; expiresAt: string; scanUrl: string }
export interface McpConnection { id: string; name: string; createdAt: string; expiresAt: string | null; lastUsedAt: string | null; revokedAt?: string | null }
export interface McpConnections { configured: boolean; url: string; connections: McpConnection[] }
export interface McpCreated { connection: McpConnection; token: string; url: string }
export interface PullPage { entries: Remote[]; cursor: number; hasMore: boolean }
export const limits = { diary: 10000, moment: 1000 };
export const mediaIdPattern = /^[a-zA-Z0-9_-]{16,80}$/;
export const attachmentLimit = 9;

export class DiaryError extends Error {
  code: string;
  current?: Remote | null;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export const chars = (value: string) => Array.from(value).length;
export const words = (value: string) => chars(value.replace(/\s/g, ''));
export const today = () => {
  const value = new Date();
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
};
export function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '1000-01-01' && !Number.isNaN(Date.parse(value)) && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
}
export function dateTitle(value: string): string {
  const parts = dateParts(value);
  return `${parts.month}月${parts.day}日 ${parts.weekday}`;
}
export function shiftDate(value: string, amount: number): string {
  const parsed = new Date(value + 'T12:00:00Z');
  parsed.setUTCDate(parsed.getUTCDate() + amount);
  return parsed.toISOString().slice(0, 10);
}
export function dateLabel(value: string, current = today()): string {
  if (value === current) return '今天';
  if (value === shiftDate(current, -1)) return '昨天';
  const [, month, day] = value.split('-').map(Number);
  return `${month}月${day}日`;
}
export const canCreateDate = (value: string, current = today()) => value === current || value === shiftDate(current, -1);
export function relativeDayLabel(value: string, current = today()): string {
  const [year, month, day] = value.split('-').map(Number);
  const [currentYear, currentMonth, currentDay] = current.split('-').map(Number);
  const days = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(currentYear, currentMonth - 1, currentDay)) / 86400000);
  if (days === 0) return '今天';
  if (days > 0) return `距离今天还有 ${days} 天`;
  return `距离今天已过去 ${Math.abs(days)} 天`;
}
export function weekLabel(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const weekYear = date.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const week = Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${weekYear}年第${week}周`;
}
export function ringVariant(date: string, count = 8): number {
  let hash = 2166136261;
  for (let index = 0; index < date.length; index += 1) {
    hash ^= date.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % count;
}
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export function seasonOfMonth(month: number): Season {
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}
export function dateParts(value: string): { year: number; month: number; day: number; dayText: string; weekday: string } {
  const [year, month, day] = value.split('-').map(Number);
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return { year, month, day, dayText: String(day).padStart(2, '0'), weekday: weekdays[new Date(value + 'T12:00:00Z').getUTCDay()] };
}
export function shiftMonth(value: string, amount: number): string {
  const [year, month] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1 + amount, 1));
  return parsed.toISOString().slice(0, 7);
}
export function monthGrid(month: string): (string | null)[] {
  const [year, number] = month.split('-').map(Number);
  const offset = (new Date(year, number - 1, 1).getDay() + 6) % 7;
  const count = new Date(year, number, 0).getDate();
  const length = Math.ceil((offset + count) / 7) * 7;
  return Array.from({ length }, (_, index) => index < offset || index >= offset + count ? null : `${month}-${String(index - offset + 1).padStart(2, '0')}`);
}
export function normalizeAttachments(value: unknown): Attachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > attachmentLimit) throw new DiaryError('INVALID_ATTACHMENT', '每篇记录最多添加 9 张图片。');
  const seen = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !mediaIdPattern.test(item.id) || seen.has(item.id) || !Number.isSafeInteger(item.width) || !Number.isSafeInteger(item.height) || item.width < 1 || item.height < 1 || item.width > 10000 || item.height > 10000) throw new DiaryError('INVALID_ATTACHMENT', '图片信息不正确，请重新添加。');
    seen.add(item.id);
    return { id: item.id, width: item.width, height: item.height };
  });
}

export function normalize(input: EntryInput, allowEmpty = false): EntryInput & { attachments: Attachment[] } {
  if (!input || !Object.hasOwn(limits, input.type)) throw new DiaryError('INVALID_TYPE', '请选择日记或此刻动态。');
  if (!validDate(input.date)) throw new DiaryError('INVALID_DATE', '请选择有效日期。');
  if (typeof input.content !== 'string') throw new DiaryError('EMPTY_CONTENT', '写一点内容或添加图片再保存吧。');
  const content = input.content.replace(/\r\n?/g, '\n');
  const attachments = normalizeAttachments(input.attachments);
  if (!allowEmpty && !content.trim() && !attachments.length) throw new DiaryError('EMPTY_CONTENT', '写一点内容或添加图片再保存吧。');
  if (chars(content) > limits[input.type]) throw new DiaryError('TOO_LONG', input.type === 'diary' ? '日记最多一万字，请精简后保存。' : '此刻动态最多一千字，请精简后保存。');
  const title = (input.title || '').trim();
  if (chars(title) > 40) throw new DiaryError('TITLE_TOO_LONG', '标题最多 40 字。');
  const rawPlace = input.place === undefined ? '' : input.place;
  const rawWeather = input.weather === undefined ? '' : input.weather;
  if (typeof rawPlace !== 'string' || typeof rawWeather !== 'string') throw new DiaryError('INVALID_LOCATION', '地点或天气格式不正确。');
  const place = rawPlace.trim();
  const weather = rawWeather.trim();
  if (chars(place) > 80 || chars(weather) > 60) throw new DiaryError('LOCATION_TOO_LONG', '地点最多 80 字，天气最多 60 字。');
  return { type: input.type, date: input.date, content, title: input.type === 'diary' ? title : '', place: input.type === 'diary' ? place : '', weather: input.type === 'diary' ? weather : '', attachments };
}
export function validEntry(value: Entry): Entry {
  const normalized = normalize(value);
  if (!/^(diary:\d{4}-\d{2}-\d{2}|moment-[a-zA-Z0-9_-]{1,90})$/.test(value.id) || (value.type === 'diary' ? value.id !== `diary:${value.date}` : !value.id.startsWith('moment-')) || !Number.isSafeInteger(value.revision) || value.revision < 1 || ![value.createdAt, value.updatedAt].every(stamp => typeof stamp === 'string' && !Number.isNaN(Date.parse(stamp)))) throw new DiaryError('INVALID_RECORD', '记录格式不正确，请先保留备份。');
  return { ...normalized, id: value.id, revision: value.revision, createdAt: new Date(value.createdAt).toISOString(), updatedAt: new Date(value.updatedAt).toISOString() };
}
export function validRemote(value: Remote): Remote {
  if (!value || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.deleted !== 'boolean' || !/^(diary:\d{4}-\d{2}-\d{2}|moment-[a-zA-Z0-9_-]{1,90})$/.test(value.id)) throw new DiaryError('SYNC_RESPONSE', '无法确认云端记录，同步已暂停。');
  if (value.deleted ? value.entry !== null : !value.entry || validEntry(value.entry).id !== value.id || value.entry.revision !== value.revision) throw new DiaryError('SYNC_RESPONSE', '云端记录版本不匹配，同步已暂停。');
  return value;
}
export function same(first: EntryInput | null | undefined, second: EntryInput | null | undefined): boolean {
  if (!first || !second) return !first && !second;
  return (['type', 'date', 'title', 'content', 'place', 'weather'] as const).every(key => (first[key] || '') === (second[key] || '')) && JSON.stringify(first.attachments || []) === JSON.stringify(second.attachments || []);
}

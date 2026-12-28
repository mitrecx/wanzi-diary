import { chars, DiaryError, shiftDate, today, validDate } from './domain';

export type GoalStatus = 'active' | 'completed' | 'abandoned';
export interface Goal {
  id: string;
  title: string;
  deadline: string;
  status: GoalStatus;
  endedAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface GoalReview {
  id: string;
  goalId: string;
  date: string;
  content: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface GoalBody { title: string; deadline: string; status: GoalStatus; endedAt: string | null; createdAt: string }
export interface ReviewBody { goalId: string; date: string; content: string; createdAt: string }
export interface GoalMutation {
  mutationId: string;
  entityKind: 'goal' | 'review';
  entityId: string;
  baseRevision: number;
  deleted: boolean;
  goal?: GoalBody | null;
  review?: ReviewBody | null;
}
export interface GoalRemote {
  kind: 'goal' | 'review';
  id: string;
  revision: number;
  sequence: number;
  deleted: boolean;
  goal: Goal | null;
  review: GoalReview | null;
}
export interface GoalPullPage { changes: GoalRemote[]; cursor: number; hasMore: boolean }

export const goalIdPattern = /^goal-[a-zA-Z0-9_-]{1,90}$/;
export const reviewIdPattern = /^review-[a-zA-Z0-9_-]{1,90}$/;
export const goalTitleLimit = 40;
export const goalDayCountLimit = 3650;
export const reviewLimit = 1000;
export const goalStatuses: GoalStatus[] = ['active', 'completed', 'abandoned'];

export function parseDayCount(value: unknown): number | null {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) return null;
  const days = Number(text);
  return Number.isSafeInteger(days) && days >= 0 && days <= goalDayCountLimit ? days : null;
}
export function deadlineFromDays(days: number, current = today()): string {
  return shiftDate(current, days);
}
export const newGoalId = () => `goal-${crypto.randomUUID()}`;
export const newReviewId = () => `review-${crypto.randomUUID()}`;
export const goalKindOf = (id: string): 'goal' | 'review' => id.startsWith('goal-') ? 'goal' : 'review';

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new DiaryError('INVALID_GOAL', '目标格式不正确。');
  return new Date(value).toISOString();
}

export function normalizeGoalTitle(value: unknown): string {
  if (typeof value !== 'string') throw new DiaryError('INVALID_TITLE', '请填写目标标题。');
  const title = value.trim();
  if (!title) throw new DiaryError('EMPTY_TITLE', '请填写目标标题。');
  if (chars(title) > goalTitleLimit) throw new DiaryError('TITLE_TOO_LONG', '目标标题最多 40 字。');
  return title;
}
export function normalizeDeadline(value: unknown): string {
  if (typeof value !== 'string' || !validDate(value)) throw new DiaryError('INVALID_DEADLINE', '请选择有效的截止日期。');
  return value;
}
export function normalizeReviewContent(value: unknown): string {
  if (typeof value !== 'string') throw new DiaryError('EMPTY_REVIEW', '写一点复盘内容再保存。');
  const content = value.replace(/\r\n?/g, '\n');
  if (!content.trim()) throw new DiaryError('EMPTY_REVIEW', '写一点复盘内容再保存。');
  if (chars(content) > reviewLimit) throw new DiaryError('REVIEW_TOO_LONG', '复盘记录最多一千字，请精简后保存。');
  return content;
}

export function validGoal(value: unknown): Goal {
  if (!value || typeof value !== 'object') throw new DiaryError('INVALID_GOAL', '目标格式不正确。');
  const record = value as Partial<Goal>;
  if (typeof record.id !== 'string' || !goalIdPattern.test(record.id)) throw new DiaryError('INVALID_GOAL', '目标格式不正确。');
  const title = normalizeGoalTitle(record.title);
  const deadline = normalizeDeadline(record.deadline);
  if (!goalStatuses.includes(record.status as GoalStatus)) throw new DiaryError('INVALID_GOAL', '目标状态不正确。');
  const endedAt = record.endedAt === null || record.endedAt === undefined ? null : timestamp(record.endedAt);
  if (record.status === 'active' ? endedAt !== null : endedAt === null) throw new DiaryError('INVALID_GOAL', '目标状态不正确。');
  if (!Number.isSafeInteger(record.revision) || (record.revision as number) < 1) throw new DiaryError('INVALID_GOAL', '目标格式不正确。');
  return { id: record.id, title, deadline, status: record.status as GoalStatus, endedAt, revision: record.revision as number, createdAt: timestamp(record.createdAt), updatedAt: timestamp(record.updatedAt) };
}

export function validGoalReview(value: unknown): GoalReview {
  if (!value || typeof value !== 'object') throw new DiaryError('INVALID_REVIEW', '复盘记录格式不正确。');
  const record = value as Partial<GoalReview>;
  if (typeof record.id !== 'string' || !reviewIdPattern.test(record.id) || typeof record.goalId !== 'string' || !goalIdPattern.test(record.goalId)) throw new DiaryError('INVALID_REVIEW', '复盘记录格式不正确。');
  if (typeof record.date !== 'string' || !validDate(record.date)) throw new DiaryError('INVALID_REVIEW', '复盘日期不正确。');
  const content = normalizeReviewContent(record.content);
  if (!Number.isSafeInteger(record.revision) || (record.revision as number) < 1) throw new DiaryError('INVALID_REVIEW', '复盘记录格式不正确。');
  return { id: record.id, goalId: record.goalId, date: record.date, content, revision: record.revision as number, createdAt: timestamp(record.createdAt), updatedAt: timestamp(record.updatedAt) };
}

export function validGoalRemote(value: unknown): GoalRemote {
  if (!value || typeof value !== 'object') throw new DiaryError('SYNC_RESPONSE', '无法确认云端目标记录，同步已暂停。');
  const remote = value as Partial<GoalRemote>;
  if (!['goal', 'review'].includes(String(remote.kind)) || typeof remote.id !== 'string' || !Number.isSafeInteger(remote.sequence) || (remote.sequence as number) < 1 || !Number.isSafeInteger(remote.revision) || (remote.revision as number) < 1 || typeof remote.deleted !== 'boolean') throw new DiaryError('SYNC_RESPONSE', '无法确认云端目标记录，同步已暂停。');
  try {
    if (remote.kind === 'goal') {
      if (!goalIdPattern.test(remote.id)) throw new Error();
      if (remote.deleted ? remote.goal !== null : !remote.goal || validGoal(remote.goal).id !== remote.id || remote.goal.revision !== remote.revision) throw new Error();
    } else {
      if (!reviewIdPattern.test(remote.id)) throw new Error();
      if (remote.deleted ? remote.review !== null : !remote.review || validGoalReview(remote.review).id !== remote.id || remote.review.revision !== remote.revision) throw new Error();
    }
  } catch { throw new DiaryError('SYNC_RESPONSE', '云端目标记录版本不匹配，同步已暂停。'); }
  return remote as GoalRemote;
}

export function sameGoalContent(kind: 'goal' | 'review', first: Goal | GoalReview | null | undefined, second: Goal | GoalReview | null | undefined): boolean {
  if (!first || !second) return !first && !second;
  if (kind === 'goal') {
    const left = first as Goal;
    const right = second as Goal;
    return left.title === right.title && left.deadline === right.deadline && left.status === right.status && (left.endedAt || null) === (right.endedAt || null);
  }
  const left = first as GoalReview;
  const right = second as GoalReview;
  return left.goalId === right.goalId && left.date === right.date && left.content === right.content;
}

export function goalBody(goal: Goal): GoalBody {
  return { title: goal.title, deadline: goal.deadline, status: goal.status, endedAt: goal.endedAt, createdAt: goal.createdAt };
}
export function reviewBody(review: GoalReview): ReviewBody {
  return { goalId: review.goalId, date: review.date, content: review.content, createdAt: review.createdAt };
}

export function remainingDays(deadline: string, current: string): number {
  const [year, month, day] = deadline.split('-').map(Number);
  const [currentYear, currentMonth, currentDay] = current.split('-').map(Number);
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(currentYear, currentMonth - 1, currentDay)) / 86400000);
}
const pad2 = (value: number) => String(value).padStart(2, '0');
export function formatEndedTime(value: string): string {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
export function endedLabel(goal: Goal): string {
  if (!goal || !goal.endedAt) return '';
  const time = formatEndedTime(goal.endedAt);
  if (!time) return '';
  if (goal.status === 'completed') return `完成于 ${time}`;
  if (goal.status === 'abandoned') return `放弃于 ${time}`;
  return '';
}
export function statusLabel(status: GoalStatus): string {
  if (status === 'completed') return '已完成';
  if (status === 'abandoned') return '已放弃';
  return '进行中';
}
export function countdownLabel(goal: Pick<Goal, 'status' | 'deadline'>, current: string): string {
  if (goal.status === 'completed') return '已完成';
  if (goal.status === 'abandoned') return '已放弃';
  const days = remainingDays(goal.deadline, current);
  if (days > 0) return `剩余 ${days} 天`;
  if (days === 0) return '今天截止';
  return `已过期 ${Math.abs(days)} 天`;
}
export function presentActiveGoals(goals: Goal[], current: string): { id: string; title: string; deadline: string; countdown: string; overdue: boolean }[] {
  return goals
    .filter(goal => goal.status === 'active')
    .sort((first, second) => first.deadline.localeCompare(second.deadline) || first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id))
    .map(goal => ({ id: goal.id, title: goal.title, deadline: goal.deadline, countdown: countdownLabel(goal, current), overdue: goal.deadline < current }));
}

export type GoalCalendarKind = 'created' | 'deadline' | 'ended';
export interface GoalCalendarEvent {
  key: string;
  goalId: string;
  title: string;
  date: string;
  kind: GoalCalendarKind;
  status: GoalStatus;
  deadline: string;
  endedAt: string | null;
}
export interface GoalCalendarEventView extends GoalCalendarEvent { tag: string; meta: string }

const eventOrder: Record<GoalCalendarKind, number> = { created: 0, deadline: 1, ended: 2 };

function localDateOf(value: string): string {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function goalCalendarEvents(goals: Goal[]): GoalCalendarEvent[] {
  const events: GoalCalendarEvent[] = [];
  goals.forEach(goal => {
    const createdDate = localDateOf(goal.createdAt);
    if (createdDate) events.push({ key: `${goal.id}:created`, goalId: goal.id, title: goal.title, date: createdDate, kind: 'created', status: goal.status, deadline: goal.deadline, endedAt: null });
    if (goal.status === 'active') events.push({ key: `${goal.id}:deadline`, goalId: goal.id, title: goal.title, date: goal.deadline, kind: 'deadline', status: goal.status, deadline: goal.deadline, endedAt: null });
    const endedDate = localDateOf(goal.endedAt || '');
    if (endedDate) events.push({ key: `${goal.id}:ended`, goalId: goal.id, title: goal.title, date: endedDate, kind: 'ended', status: goal.status, deadline: goal.deadline, endedAt: goal.endedAt });
  });
  return events.sort((first, second) => first.date.localeCompare(second.date) || eventOrder[first.kind] - eventOrder[second.kind] || first.deadline.localeCompare(second.deadline) || first.goalId.localeCompare(second.goalId));
}

export function presentGoalEvent(event: GoalCalendarEvent, current: string): GoalCalendarEventView {
  if (event.kind === 'created') return { ...event, tag: '开始', meta: `截止 ${event.deadline}` };
  if (event.kind === 'deadline') return { ...event, tag: '截止', meta: countdownLabel({ status: 'active', deadline: event.deadline }, current) };
  return { ...event, tag: statusLabel(event.status), meta: formatEndedTime(event.endedAt || '').slice(11) };
}

export function goalEventsOnDate(goals: Goal[], date: string, current: string): GoalCalendarEventView[] {
  return goalCalendarEvents(goals).filter(event => event.date === date).map(event => presentGoalEvent(event, current));
}

import { DiaryError } from './domain';
import {
  goalKindOf, goalStatuses, newGoalId, newReviewId, normalizeDeadline, normalizeGoalTitle, normalizeReviewContent,
  sameGoalContent, validGoal, validGoalReview,
} from './goal-domain';
import type { Goal, GoalReview, GoalStatus } from './goal-domain';
import { blankGoalItem } from './repository';
import type { Account, GoalItem, Repository } from './repository';

export const goalsOf = (state: Account): Goal[] => Object.values(state.goalItems)
  .flatMap(item => item.kind === 'goal' && item.current ? [item.current as Goal] : []);
export const allReviewsOf = (state: Account): GoalReview[] => Object.values(state.goalItems)
  .flatMap(item => item.kind === 'review' && item.current ? [item.current as GoalReview] : []);
export const reviewsOf = (state: Account, goalId: string): GoalReview[] => allReviewsOf(state)
  .filter(review => review.goalId === goalId)
  .sort((first, second) => second.date.localeCompare(first.date) || second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
export const activeGoalsOf = (state: Account): Goal[] => goalsOf(state)
  .filter(goal => goal.status === 'active')
  .sort((first, second) => first.deadline.localeCompare(second.deadline) || first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id));
export const endedGoalsOf = (state: Account): Goal[] => goalsOf(state)
  .filter(goal => goal.status !== 'active')
  .sort((first, second) => (second.endedAt || '').localeCompare(first.endedAt || '') || second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
export const goalDirtyItem = (item: GoalItem): boolean => {
  const base = item.base && !item.base.deleted ? (item.kind === 'goal' ? item.base.goal : item.base.review) : null;
  return !sameGoalContent(item.kind, item.current, base);
};
export const goalPendingOf = (state: Account): number => Object.values(state.goalItems).filter(item => !item.conflict && (item.mutation || goalDirtyItem(item))).length;

export class GoalStore {
  private listeners = new Set<() => void>();
  constructor(public repository: Repository, private now: () => Date = () => new Date()) {}
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  notify() { this.listeners.forEach(listener => listener()); }
  private today() {
    const value = this.now();
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  async createGoal(input: { title: string; deadline: string }): Promise<Goal> {
    const title = normalizeGoalTitle(input?.title);
    const deadline = normalizeDeadline(input?.deadline);
    if (deadline < this.today()) throw new DiaryError('PAST_DEADLINE', '截止日期不能早于今天。');
    const id = newGoalId();
    const stamp = this.now().toISOString();
    const goal: Goal = { id, title, deadline, status: 'active', endedAt: null, revision: 1, createdAt: stamp, updatedAt: stamp };
    await this.repository.update(state => {
      if (state.goalItems[id]?.current) throw new DiaryError('INVALID_ID', '暂时无法创建目标，请重试。');
      state.goalItems[id] = { ...blankGoalItem('goal'), current: goal, version: 1 };
    });
    this.notify();
    return goal;
  }
  async updateGoal(id: string, input: { title: string; deadline: string }, expectedVersion: number): Promise<Goal> {
    const title = normalizeGoalTitle(input?.title);
    const deadline = normalizeDeadline(input?.deadline);
    const result = await this.repository.update(state => {
      const item = state.goalItems[id];
      if (!item || item.kind !== 'goal' || !item.current) throw new DiaryError('NOT_FOUND', '这个目标已不存在。');
      if (item.version !== expectedVersion) throw new DiaryError('LOCAL_CONFLICT', '这个目标已发生变化，请刷新后再编辑。');
      const current = item.current as Goal;
      if (current.status !== 'active') throw new DiaryError('GOAL_ENDED', '已结束的目标不能修改。');
      if (deadline !== current.deadline && deadline < this.today()) throw new DiaryError('PAST_DEADLINE', '截止日期不能早于今天。');
      const updated: Goal = { ...current, title, deadline, revision: current.revision + 1, updatedAt: this.now().toISOString() };
      item.current = updated;
      item.version += 1;
      return updated;
    });
    this.notify();
    return result;
  }
  async setGoalStatus(id: string, status: GoalStatus, expectedVersion: number): Promise<Goal> {
    if (!goalStatuses.includes(status)) throw new DiaryError('INVALID_STATUS', '目标状态不正确。');
    const result = await this.repository.update(state => {
      const item = state.goalItems[id];
      if (!item || item.kind !== 'goal' || !item.current) throw new DiaryError('NOT_FOUND', '这个目标已不存在。');
      if (item.version !== expectedVersion) throw new DiaryError('LOCAL_CONFLICT', '这个目标已发生变化，请刷新后再操作。');
      const current = item.current as Goal;
      if (current.status !== 'active') throw new DiaryError('GOAL_ENDED', '已结束的目标不能重新开始或变更状态。');
      const stamp = this.now().toISOString();
      const endedAt = status === 'active' ? null : stamp;
      const updated: Goal = { ...current, status, endedAt, revision: current.revision + 1, updatedAt: stamp };
      item.current = updated;
      item.version += 1;
      return updated;
    });
    this.notify();
    return result;
  }
  async removeGoal(id: string, expectedVersion: number): Promise<void> {
    await this.repository.update(state => {
      const item = state.goalItems[id];
      if (!item || item.kind !== 'goal' || !item.current || item.version !== expectedVersion || item.conflict) throw new DiaryError('LOCAL_CONFLICT', '目标已经变化，请重新打开后再删除。');
      if ((item.current as Goal).status !== 'active') throw new DiaryError('GOAL_ENDED', '已结束的目标不能删除。');
      item.current = null;
      item.version += 1;
      Object.values(state.goalItems).forEach(review => {
        if (review.kind === 'review' && review.current && (review.current as GoalReview).goalId === id) {
          review.current = null;
          review.version += 1;
        }
      });
    });
    this.notify();
  }
  async createReview(goalId: string, content: string): Promise<GoalReview> {
    const normalized = normalizeReviewContent(content);
    const id = newReviewId();
    const stamp = this.now().toISOString();
    const result = await this.repository.update(state => {
      const goalItem = state.goalItems[goalId];
      if (!goalItem || goalItem.kind !== 'goal' || !goalItem.current) throw new DiaryError('NOT_FOUND', '这个目标已不存在。');
      const goal = goalItem.current as Goal;
      if (goal.status !== 'active') throw new DiaryError('GOAL_ENDED', '已结束的目标不能新增复盘。');
      const review: GoalReview = { id, goalId, date: this.today(), content: normalized, revision: 1, createdAt: stamp, updatedAt: stamp };
      state.goalItems[id] = { ...blankGoalItem('review'), current: review, version: 1 };
      return review;
    });
    this.notify();
    return result;
  }
  async updateReview(id: string, content: string, expectedVersion: number): Promise<GoalReview> {
    const normalized = normalizeReviewContent(content);
    const result = await this.repository.update(state => {
      const item = state.goalItems[id];
      if (!item || item.kind !== 'review' || !item.current) throw new DiaryError('NOT_FOUND', '这条复盘记录已不存在。');
      if (item.version !== expectedVersion) throw new DiaryError('LOCAL_CONFLICT', '这条复盘记录已发生变化，请刷新后再编辑。');
      const current = item.current as GoalReview;
      if (!state.goalItems[current.goalId]?.current) throw new DiaryError('NOT_FOUND', '这个目标已不存在。');
      const updated: GoalReview = { ...current, content: normalized, revision: current.revision + 1, updatedAt: this.now().toISOString() };
      item.current = updated;
      item.version += 1;
      return updated;
    });
    this.notify();
    return result;
  }
  async removeReview(id: string, expectedVersion: number): Promise<void> {
    await this.repository.update(state => {
      const item = state.goalItems[id];
      if (!item || item.kind !== 'review' || !item.current || item.version !== expectedVersion || item.conflict) throw new DiaryError('LOCAL_CONFLICT', '这条复盘记录已发生变化，请重新打开后再删除。');
      item.current = null;
      item.version += 1;
    });
    this.notify();
  }
  async exportBackup(): Promise<{ goals: Goal[]; goalReviews: GoalReview[] }> {
    const state = await this.repository.read();
    return {
      goals: goalsOf(state).sort((first, second) => first.id.localeCompare(second.id)),
      goalReviews: allReviewsOf(state).sort((first, second) => first.id.localeCompare(second.id)),
    };
  }
  validateBackup(text: string): { goals: Goal[]; reviews: GoalReview[] } {
    try {
      if (typeof text !== 'string' || text.length > 50 * 1024 * 1024) throw new Error();
      return this.validateBackupObject(JSON.parse(text));
    } catch (error) {
      if (error instanceof DiaryError && error.code === 'INVALID_BACKUP') throw error;
      throw new DiaryError('INVALID_BACKUP', '请选择有效的一万字日记备份。现有记录没有变化。');
    }
  }
  validateBackupObject(payload: unknown): { goals: Goal[]; reviews: GoalReview[] } {
    const backup = payload as { goals?: unknown; goalReviews?: unknown } | null;
    if (!backup || typeof backup !== 'object') throw new DiaryError('INVALID_BACKUP', '请选择有效的一万字日记备份。现有记录没有变化。');
    if (backup.goals === undefined && backup.goalReviews === undefined) return { goals: [], reviews: [] };
    try {
      if (!Array.isArray(backup.goals) || !Array.isArray(backup.goalReviews) || backup.goals.length > 20000 || backup.goalReviews.length > 50000) throw new Error();
      const goals = backup.goals.map(validGoal);
      const reviews = backup.goalReviews.map(validGoalReview);
      if (new Set(goals.map(goal => goal.id)).size !== goals.length || new Set(reviews.map(review => review.id)).size !== reviews.length) throw new Error();
      const ids = new Set(goals.map(goal => goal.id));
      if (reviews.some(review => !ids.has(review.goalId))) throw new Error();
      return { goals, reviews };
    } catch {
      throw new DiaryError('INVALID_BACKUP', '请选择有效的一万字日记备份。现有记录没有变化。');
    }
  }
  async importBackup(text: string): Promise<{ imported: number; skipped: number; addedIds: string[] }> {
    const data = this.validateBackup(text);
    const result = await this.repository.update(state => {
      let imported = 0;
      let skipped = 0;
      const addedIds: string[] = [];
      data.goals.forEach(goal => {
        const item = state.goalItems[goal.id];
        if (item?.current || (item?.base && !item.base.deleted) || item?.mutation || item?.conflict) { skipped += 1; return; }
        state.goalItems[goal.id] = { ...(item || blankGoalItem('goal')), kind: 'goal', current: goal, version: (item?.version || 0) + 1 };
        imported += 1;
        addedIds.push(goal.id);
      });
      data.reviews.forEach(review => {
        const item = state.goalItems[review.id];
        if (item?.current || (item?.base && !item.base.deleted) || item?.mutation || item?.conflict) { skipped += 1; return; }
        state.goalItems[review.id] = { ...(item || blankGoalItem('review')), kind: 'review', current: review, version: (item?.version || 0) + 1 };
        imported += 1;
        addedIds.push(review.id);
      });
      return { imported, skipped, addedIds };
    });
    if (result.imported) this.notify();
    return result;
  }
  async removeRecords(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.repository.update(state => {
      ids.forEach(id => {
        const item = state.goalItems[id];
        if (item && !item.base && !item.mutation && !item.conflict) delete state.goalItems[id];
      });
    });
    this.notify();
  }
  async resolveGoalConflict(id: string, choice: 'local' | 'cloud', expectedRevision: number): Promise<void> {
    await this.repository.update(state => {
      const item = state.goalItems[id];
      if (!item?.conflict) throw new DiaryError('NO_CONFLICT', '这个版本已经处理，请刷新。');
      if (item.conflict.revision !== expectedRevision) throw new DiaryError('CONFLICT_CHANGED', '另一台设备又更新了这条内容，请重新核对后选择。');
      const remote = item.conflict;
      const incoming = remote.deleted ? null : (item.kind === 'goal' ? remote.goal : remote.review);
      item.base = remote;
      item.conflict = null;
      item.mutation = null;
      if (choice === 'cloud') { item.current = incoming; item.version += 1; }
    });
    this.notify();
  }
  goalKind(id: string) { return goalKindOf(id); }
}

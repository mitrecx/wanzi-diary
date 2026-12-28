import { canCreateDate, DiaryError, normalize, same, validEntry, validRemote } from './domain';
import { blankGoalItem } from './repository';
import type { Entry, EntryInput, Mutation, PullPage, Remote } from './domain';
import type { Account, Item, Repository } from './repository';
import type { MediaStore } from './media';
import { goalBody, reviewBody, sameGoalContent, validGoalRemote } from './goal-domain';
import type { Goal, GoalMutation, GoalPullPage, GoalRemote, GoalReview } from './goal-domain';
import { goalDirtyItem } from './goal-store';
import type { GoalStore } from './goal-store';

export interface SyncApi { pull(cursor: number): Promise<PullPage>; push(mutation: Mutation): Promise<{ current: Remote }>; pullGoals?(cursor: number): Promise<GoalPullPage>; pushGoal?(mutation: GoalMutation): Promise<{ current: GoalRemote }> }
export const entriesOf = (state: Account): Entry[] => Object.values(state.items).flatMap(item => item.current ? [item.current] : []).sort((first, second) => second.date.localeCompare(first.date) || second.createdAt.localeCompare(first.createdAt));
export const dirtyItem = (item: Item) => !same(item.current, item.base?.entry);
export const pendingOf = (state: Account) => Object.values(state.items).filter(item => !item.conflict && (item.mutation || dirtyItem(item))).length;
const blankItem = (): Item => ({ current: null, base: null, version: 0, mutation: null, conflict: null });

export class DiaryStore {
  repository: Repository;
  private listeners = new Set<() => void>();
  private now: () => Date;
  constructor(repository: Repository, now: () => Date = () => new Date()) { this.repository = repository; this.now = now; }
  private today() { const value = this.now(); return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`; }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  notify() { this.listeners.forEach(listener => listener()); }
  async save(input: EntryInput, id: string, expectedVersion: number) {
    const normalized = normalize(input);
    if (input.type === 'diary' ? id !== `diary:${input.date}` : !/^moment-[a-zA-Z0-9_-]{1,90}$/.test(id)) throw new DiaryError('INVALID_ID', '记录标识不正确。');
    await this.repository.update(state => {
      const item = state.items[id] || blankItem();
      if (!item.current && !item.base?.entry) {
        const current = this.today();
        if (input.date > current) throw new DiaryError('FUTURE_DATE', '还不能记录未来的日期。');
        if (!canCreateDate(input.date, current)) throw new DiaryError('PAST_DATE', '只能记录今天或昨天的日记或此刻动态，更早的日期不能新增。');
      }
      if (item.version !== expectedVersion) throw new DiaryError('LOCAL_CONFLICT', '这条记录在其他页面发生变化，请重新打开并核对版本。');
      if (item.conflict) throw new DiaryError('CONFLICT', '请先在版本核对中处理这条记录。');
      const stamp = this.now().toISOString();
      item.current = { ...normalized, id, revision: (item.current?.revision || 0) + 1, createdAt: item.current?.createdAt || item.base?.entry?.createdAt || stamp, updatedAt: stamp };
      item.version += 1;
      state.items[id] = item;
    });
    this.notify();
  }
  async remove(id: string, expectedVersion: number) {
    await this.repository.update(state => {
      const item = state.items[id];
      if (!item?.current || item.version !== expectedVersion || item.conflict) throw new DiaryError('LOCAL_CONFLICT', '记录已经变化，请重新打开后再删除。');
      item.current = null;
      item.version += 1;
    });
    this.notify();
  }
  async exportBackup(): Promise<string> {
    const state = await this.repository.read();
    return JSON.stringify({ format: 'wanzi-diary', version: 1, exportedAt: new Date().toISOString(), entries: entriesOf(state), webPending: Object.entries(state.items).filter(([, item]) => item.conflict || item.mutation || dirtyItem(item)) }, null, 2);
  }
  validateBackup(text: string): Entry[] {
    try {
      if (text.length > 50 * 1024 * 1024) throw new Error();
      const payload = JSON.parse(text);
      if (payload.format !== 'wanzi-diary' || payload.version !== 1 || !Array.isArray(payload.entries) || payload.entries.length > 20000) throw new Error();
      const entries: Entry[] = payload.entries.map(validEntry);
      if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error();
      return entries;
    } catch { throw new DiaryError('INVALID_BACKUP', '请选择有效的一万字日记备份。现有记录没有变化。'); }
  }
  async importBackup(text: string): Promise<{ imported: number; skipped: number }> {
    const entries = this.validateBackup(text);
    const result = await this.repository.update(state => {
      let imported = 0;
      entries.forEach(entry => {
        const item = state.items[entry.id];
        if (item?.current || (item?.base && !item.base.deleted) || item?.mutation || item?.conflict) return;
        state.items[entry.id] = { ...(item || blankItem()), current: entry, version: (item?.version || 0) + 1 };
        imported += 1;
      });
      return { imported, skipped: entries.length - imported };
    });
    this.notify();
    return result;
  }
  async resolve(id: string, choice: 'local' | 'cloud', expectedRevision: number) {
    await this.repository.update(state => {
      const item = state.items[id];
      if (!item?.conflict) throw new DiaryError('NO_CONFLICT', '这个版本已经处理，请刷新。');
      if (item.conflict.revision !== expectedRevision) throw new DiaryError('CONFLICT_CHANGED', '另一台设备又更新了这条记录，请重新核对两份文字后选择。');
      const remote = item.conflict;
      item.base = remote;
      item.conflict = null;
      item.mutation = null;
      if (choice === 'cloud') {
        item.current = remote.entry;
        item.version += 1;
      }
    });
    this.notify();
  }
}

export class SyncEngine {
  running = false;
  error = '';
  code = '';
  notice = '';
  private promise: Promise<void> | null = null;
  private paused = false;
  constructor(private store: DiaryStore, private api: SyncApi, private isEditing = () => false, private media: MediaStore | null = null, private goals: GoalStore | null = null) {}
  async pause() { this.paused = true; await this.promise; }
  resume() { this.paused = false; }
  sync(): Promise<void> {
    if (this.paused) return Promise.resolve();
    if (this.promise) return this.promise;
    this.running = true;
    this.error = '';
    this.code = '';
    this.notice = '';
    this.store.notify();
    this.goals?.notify();
    const run = async () => {
      try { await this.run(); }
      catch (error) { this.error = error instanceof Error ? error.message : '同步暂时失败，请重试。'; this.code = error instanceof DiaryError ? error.code : 'SYNC_ERROR'; }
      finally { this.running = false; this.promise = null; this.store.notify(); this.goals?.notify(); }
    };
    this.promise = typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('wanzi-sync:' + (this.store.repository as { scope?: string }).scope, run) : run();
    return this.promise;
  }
  private async push(id: string) {
    const operation = await this.store.repository.update(state => {
      const item = state.items[id];
      if (!item || item.conflict || (!item.mutation && !dirtyItem(item))) return null;
      if (!item.mutation) {
        const entry = item.current;
        item.mutation = { mutationId: crypto.randomUUID(), entryId: id, baseRevision: item.base?.revision || 0, deleted: !entry, entry: entry ? { type: entry.type, date: entry.date, title: entry.title, content: entry.content, place: entry.place || '', weather: entry.weather || '', attachments: entry.attachments || [], createdAt: entry.createdAt } : null, snapshot: structuredClone(entry) };
        if (!entry && !item.base) { item.mutation = null; return null; }
      }
      return structuredClone(item.mutation);
    });
    if (!operation) return;
    let remote: Remote;
    let conflict = false;
    try {
      if (this.media && operation.snapshot && operation.snapshot.attachments?.length) await this.media.ensureUploaded(operation.snapshot.attachments);
      const { snapshot, ...payload } = operation;
      void snapshot;
      remote = validRemote((await this.api.push(payload)).current);
    } catch (error) {
      if (error instanceof DiaryError && error.code === 'MEDIA_MISSING') {
        if (this.media && operation.snapshot?.attachments) await this.media.markPending(operation.snapshot.attachments.map(item => item.id));
        throw new DiaryError('MEDIA_PENDING', '有图片尚未上传完整，已保留在本机并会稍后重试。');
      }
      if (!(error instanceof DiaryError) || error.code !== 'CONFLICT' || !error.current) throw error;
      remote = validRemote(error.current);
      conflict = true;
    }
    if (remote.id !== id || (!conflict && remote.revision <= operation.baseRevision)) throw new DiaryError('SYNC_RESPONSE', '云端返回版本不正确，已暂停同步。');
    await this.store.repository.update(state => {
      const item = state.items[id];
      if (item.mutation?.mutationId !== operation.mutationId) return;
      if (conflict) {
        if (!same(item.current, remote.entry)) {
          item.current = remote.entry;
          item.base = remote;
          item.mutation = null;
          item.version += 1;
          this.notice = '小程序上有更新，已采用小程序内容。';
        }
        return;
      }
      if (same(item.current, operation.snapshot)) item.current = remote.entry;
      item.base = remote;
      item.mutation = null;
    });
    this.store.notify();
  }
  private async pushGoal(id: string) {
    if (!this.api.pushGoal) return;
    const repository = this.store.repository;
    const operation = await repository.update(state => {
      const item = state.goalItems[id];
      if (!item || item.conflict) return null;
      if (!item.mutation) {
        if (!goalDirtyItem(item)) return null;
        const record = item.current;
        if (!record && !item.base) return null;
        const body = record ? (item.kind === 'goal' ? goalBody(record as Goal) : reviewBody(record as GoalReview)) : null;
        item.mutation = {
          mutationId: crypto.randomUUID(), entityKind: item.kind, entityId: id, baseRevision: item.base?.revision || 0, deleted: !record,
          ...(body ? (item.kind === 'goal' ? { goal: body as GoalMutation['goal'] } : { review: body as GoalMutation['review'] }) : {}),
          snapshot: structuredClone(record),
        };
      }
      return structuredClone(item.mutation);
    });
    if (!operation) return;
    let remote: GoalRemote;
    let conflict = false;
    try {
      const { snapshot, ...payload } = operation;
      void snapshot;
      remote = validGoalRemote((await this.api.pushGoal!(payload)).current);
    } catch (error) {
      if (error instanceof DiaryError && error.code === 'GOAL_DELETED' && operation.entityKind === 'review') {
        await repository.update(state => {
          const item = state.goalItems[id];
          if (!item || item.mutation?.mutationId !== operation.mutationId) return;
          item.current = null;
          item.mutation = null;
          item.version += 1;
          if (!item.base) delete state.goalItems[id];
        });
        this.notice = '目标已删除，相关复盘未保存。';
        return;
      }
      if (!(error instanceof DiaryError) || error.code !== 'CONFLICT' || !error.current) throw error;
      remote = validGoalRemote(error.current);
      conflict = true;
    }
    if (remote.id !== id || remote.kind !== operation.entityKind || (!conflict && remote.revision <= operation.baseRevision)) throw new DiaryError('SYNC_RESPONSE', '云端返回的目标版本不正确，已暂停同步。');
    await repository.update(state => {
      const item = state.goalItems[id];
      if (!item || item.mutation?.mutationId !== operation.mutationId) return;
      const kind = remote.kind;
      const incoming = remote.deleted ? null : (kind === 'goal' ? remote.goal : remote.review);
      if (conflict) {
        if (!sameGoalContent(kind, item.current, incoming)) {
          item.current = incoming;
          item.version += 1;
          this.notice = '小程序上有更新，已采用小程序内容。';
        }
        item.base = remote;
        item.mutation = null;
        return;
      }
      if (sameGoalContent(kind, item.current, operation.snapshot)) item.current = incoming;
      item.base = remote;
      item.mutation = null;
    });
    this.goals?.notify();
  }
  private async run() {
    if (this.isEditing()) return;
    let state = await this.store.repository.read();
    if (Object.values(state.items).some(item => item.conflict)) {
      await this.store.repository.update(current => {
        Object.values(current.items).forEach(item => {
          if (!item.conflict) return;
          item.current = item.conflict.entry;
          item.base = item.conflict;
          item.conflict = null;
          item.mutation = null;
          item.version += 1;
        });
      });
      this.notice = '已采用小程序上的最新版本。';
      state = await this.store.repository.read();
    }
    for (const [id, item] of Object.entries(state.items)) if (item.mutation) await this.push(id);
    if (this.goals) for (const [id, item] of Object.entries(state.goalItems)) if (item.mutation) await this.pushGoal(id);
    let more = true;
    while (more) {
      if (this.isEditing()) return;
      state = await this.store.repository.read();
      const page = await this.api.pull(state.cursor);
      if (this.isEditing()) return;
      if (!page || !Array.isArray(page.entries) || !Number.isSafeInteger(page.cursor) || page.cursor < state.cursor || typeof page.hasMore !== 'boolean' || (page.hasMore && page.cursor === state.cursor)) throw new DiaryError('SYNC_RESPONSE', '无法确认云端分页，记录仍保留。');
      const changes = page.entries.map(validRemote);
      if (changes.some((remote, index) => remote.sequence <= (index ? changes[index - 1].sequence : state.cursor) || remote.sequence > page.cursor)) throw new DiaryError('SYNC_RESPONSE', '云端顺序异常，同步已暂停。');
      await this.store.repository.update(current => {
        if (current.cursor !== state.cursor) throw new DiaryError('SYNC_BUSY', '其他页面正在同步，请稍后重试。');
        changes.forEach(remote => {
          const item = current.items[remote.id] || blankItem();
          if (item.base && remote.revision < item.base.revision) throw new DiaryError('SERVER_ROLLBACK', '云端版本回退，请联系维护者。');
          if (item.base?.revision === remote.revision) return;
          if (dirtyItem(item) && !same(item.current, remote.entry)) {
            item.current = remote.entry;
            item.base = remote;
            item.mutation = null;
            item.version += 1;
            this.notice = '小程序上有更新，已采用小程序内容。';
          } else {
            if (!same(item.current, remote.entry)) item.version += 1;
            item.current = remote.entry;
            item.base = remote;
          }
          current.items[remote.id] = item;
        });
        current.cursor = page.cursor;
        if (!page.hasMore) current.complete = true;
      });
      more = page.hasMore;
    }
    if (this.goals && this.api.pullGoals) {
      let goalMore = true;
      while (goalMore) {
        if (this.isEditing()) return;
        state = await this.store.repository.read();
        const cursor = state.goalCursor || 0;
        const page = await this.api.pullGoals(cursor);
        if (this.isEditing()) return;
        if (!page || !Array.isArray(page.changes) || !Number.isSafeInteger(page.cursor) || page.cursor < cursor || typeof page.hasMore !== 'boolean' || (page.hasMore && page.cursor === cursor)) throw new DiaryError('SYNC_RESPONSE', '无法确认云端目标分页，内容仍保留。');
        const changes = page.changes.map(validGoalRemote);
        if (changes.some((remote, index) => remote.sequence <= (index ? changes[index - 1].sequence : cursor) || remote.sequence > page.cursor)) throw new DiaryError('SYNC_RESPONSE', '云端目标顺序异常，同步已暂停。');
        await this.store.repository.update(current => {
          if ((current.goalCursor || 0) !== cursor) throw new DiaryError('SYNC_BUSY', '其他页面正在同步，请稍后重试。');
          changes.forEach(remote => {
            const kind = remote.kind;
            const incoming = remote.deleted ? null : (kind === 'goal' ? remote.goal : remote.review);
            const item = current.goalItems[remote.id] || blankGoalItem(kind);
            if (item.base && remote.revision < item.base.revision) throw new DiaryError('SERVER_ROLLBACK', '云端目标版本回退，请联系维护者。');
            if (item.base?.revision === remote.revision) return;
            if (goalDirtyItem(item) && !sameGoalContent(kind, item.current, incoming)) {
              item.current = incoming;
              item.base = remote;
              item.mutation = null;
              item.version += 1;
              this.notice = '小程序上有更新，已采用小程序内容。';
            } else {
              if (!sameGoalContent(kind, item.current, incoming)) item.version += 1;
              item.current = incoming;
              item.base = remote;
            }
            current.goalItems[remote.id] = item;
          });
          current.goalCursor = page.cursor;
          if (!page.hasMore) current.goalComplete = true;
        });
        goalMore = page.hasMore;
      }
    }
    if (this.isEditing()) return;
    state = await this.store.repository.read();
    for (const id of Object.keys(state.items)) {
      if (this.isEditing()) return;
      await this.push(id);
    }
    if (this.goals) {
      const ids = Object.keys(state.goalItems).sort((first, second) => (first.startsWith('goal-') === second.startsWith('goal-') ? first.localeCompare(second) : first.startsWith('goal-') ? -1 : 1));
      for (const id of ids) {
        if (this.isEditing()) return;
        await this.pushGoal(id);
      }
    }
    await this.store.repository.update(current => { current.lastSyncedAt = new Date().toISOString(); });
    this.store.notify();
    this.goals?.notify();
  }
}

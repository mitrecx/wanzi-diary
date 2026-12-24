import { DiaryError, normalize, same, today, validEntry, validRemote } from './domain';
import type { Entry, EntryInput, Mutation, PullPage, Remote } from './domain';
import type { Account, Draft, Item, Repository } from './repository';

export interface SyncApi { pull(cursor: number): Promise<PullPage>; push(mutation: Mutation): Promise<{ current: Remote }> }
export const entriesOf = (state: Account): Entry[] => Object.values(state.items).flatMap(item => item.current ? [item.current] : []).sort((first, second) => second.date.localeCompare(first.date) || second.createdAt.localeCompare(first.createdAt));
export const dirtyItem = (item: Item) => !same(item.current, item.base?.entry);
export const pendingOf = (state: Account) => Object.values(state.items).filter(item => !item.conflict && (item.mutation || dirtyItem(item))).length;
const blankItem = (): Item => ({ current: null, base: null, version: 0, mutation: null, conflict: null });

export class DiaryStore {
  repository: Repository;
  private listeners = new Set<() => void>();
  constructor(repository: Repository) { this.repository = repository; }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  notify() { this.listeners.forEach(listener => listener()); }
  async save(input: EntryInput, id: string, expectedVersion: number, draftKey: string) {
    const normalized = normalize(input);
    if (input.type === 'diary' ? id !== `diary:${input.date}` : !/^moment-[a-zA-Z0-9_-]{1,90}$/.test(id)) throw new DiaryError('INVALID_ID', '记录标识不正确。');
    await this.repository.update(state => {
      const item = state.items[id] || blankItem();
      if (!item.current && !item.base?.entry && input.date > today()) throw new DiaryError('FUTURE_DATE', '还不能记录未来的日期。');
      if (item.version !== expectedVersion) throw new DiaryError('LOCAL_CONFLICT', '这条记录在其他页面发生变化。文字仍在草稿中，请重新打开并核对版本。');
      if (item.conflict) throw new DiaryError('CONFLICT', '请先在版本核对中处理这条记录。');
      const stamp = new Date().toISOString();
      item.current = { ...normalized, id, revision: (item.current?.revision || 0) + 1, createdAt: item.current?.createdAt || item.base?.entry?.createdAt || stamp, updatedAt: stamp };
      item.version += 1;
      state.items[id] = item;
      delete state.drafts[draftKey];
    });
    this.notify();
  }
  async remove(id: string, expectedVersion: number) {
    await this.repository.update(state => {
      const item = state.items[id];
      if (!item?.current || item.version !== expectedVersion || item.conflict) throw new DiaryError('LOCAL_CONFLICT', '记录已经变化，请重新打开后再删除。');
      item.current = null;
      item.version += 1;
      delete state.drafts[id];
    });
    this.notify();
  }
  async draft(draft: Draft) {
    if (typeof draft.input.content !== 'string' || draft.input.content.length > 200000) throw new DiaryError('DRAFT_TOO_LARGE', '草稿过大，请先导出或复制文字后分段保存。');
    await this.repository.update(state => { state.drafts[draft.key] = structuredClone(draft); });
    this.notify();
  }
  async discardDraft(key: string) {
    await this.repository.update(state => { delete state.drafts[key]; });
    this.notify();
  }
  async exportBackup(): Promise<string> {
    const state = await this.repository.read();
    return JSON.stringify({ format: 'wanzi-diary', version: 1, exportedAt: new Date().toISOString(), entries: entriesOf(state), webDrafts: Object.values(state.drafts), webPending: Object.entries(state.items).filter(([, item]) => item.conflict || item.mutation || dirtyItem(item)) }, null, 2);
  }
  async importBackup(text: string): Promise<{ imported: number; skipped: number }> {
    let entries: Entry[];
    try {
      if (text.length > 10 * 1024 * 1024) throw new Error();
      const payload = JSON.parse(text);
      if (payload.format !== 'wanzi-diary' || payload.version !== 1 || !Array.isArray(payload.entries) || payload.entries.length > 20000) throw new Error();
      entries = payload.entries.map(validEntry);
      if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error();
    } catch { throw new DiaryError('INVALID_BACKUP', '请选择有效的一万字日记备份（小于 10 MB）。现有记录没有变化。'); }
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
  async resolve(id: string, choice: 'local' | 'cloud' | 'merge', expectedRevision: number) {
    await this.repository.update(state => {
      const item = state.items[id];
      if (!item?.conflict) throw new DiaryError('NO_CONFLICT', '这个版本已经处理，请刷新。');
      if (item.conflict.revision !== expectedRevision) throw new DiaryError('CONFLICT_CHANGED', '另一台设备又更新了这条记录，请重新核对两份文字后选择。');
      const remote = item.conflict;
      const local = item.current;
      item.base = remote;
      item.conflict = null;
      item.mutation = null;
      if (choice !== 'local') {
        item.current = remote.entry;
        item.version += 1;
      }
      if (choice === 'merge') {
        const source = local || remote.entry;
        if (source) state.drafts[id] = { key: id, entryId: id, version: item.version, updatedAt: new Date().toISOString(), input: { ...source, content: [local?.content, remote.entry?.content].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join('\n\n') } };
      }
    });
    this.notify();
  }
}

export class SyncEngine {
  running = false;
  error = '';
  code = '';
  private promise: Promise<void> | null = null;
  private paused = false;
  constructor(private store: DiaryStore, private api: SyncApi, private isEditing = () => false) {}
  async pause() { this.paused = true; await this.promise; }
  resume() { this.paused = false; }
  sync(): Promise<void> {
    if (this.paused) return Promise.resolve();
    if (this.promise) return this.promise;
    this.running = true;
    this.error = '';
    this.code = '';
    this.store.notify();
    const run = async () => {
      try { await this.run(); }
      catch (error) { this.error = error instanceof Error ? error.message : '同步暂时失败，请重试。'; this.code = error instanceof DiaryError ? error.code : 'SYNC_ERROR'; }
      finally { this.running = false; this.promise = null; this.store.notify(); }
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
        item.mutation = { mutationId: crypto.randomUUID(), entryId: id, baseRevision: item.base?.revision || 0, deleted: !entry, entry: entry ? { type: entry.type, date: entry.date, title: entry.title, content: entry.content, mood: entry.mood, createdAt: entry.createdAt } : null, snapshot: structuredClone(entry) };
        if (!entry && !item.base) { item.mutation = null; return null; }
      }
      return structuredClone(item.mutation);
    });
    if (!operation) return;
    let remote: Remote;
    let conflict = false;
    try {
      const { snapshot, ...payload } = operation;
      void snapshot;
      remote = validRemote((await this.api.push(payload)).current);
    } catch (error) {
      if (!(error instanceof DiaryError) || error.code !== 'CONFLICT' || !error.current) throw error;
      remote = validRemote(error.current);
      conflict = true;
    }
    if (remote.id !== id || remote.revision <= operation.baseRevision) throw new DiaryError('SYNC_RESPONSE', '云端返回版本不正确，已暂停同步。');
    await this.store.repository.update(state => {
      const item = state.items[id];
      if (item.mutation?.mutationId !== operation.mutationId) return;
      if (conflict && !same(item.current, remote.entry)) {
        item.conflict = remote;
        item.mutation = null;
        return;
      }
      if (same(item.current, operation.snapshot)) item.current = remote.entry;
      item.base = remote;
      item.mutation = null;
    });
    this.store.notify();
  }
  private async run() {
    if (this.isEditing()) return;
    let state = await this.store.repository.read();
    for (const [id, item] of Object.entries(state.items)) if (item.mutation) await this.push(id);
    let more = true;
    while (more) {
      if (this.isEditing()) return;
      state = await this.store.repository.read();
      const page = await this.api.pull(state.cursor);
      if (this.isEditing()) return;
      if (!page || !Array.isArray(page.entries) || !Number.isSafeInteger(page.cursor) || page.cursor < state.cursor || typeof page.hasMore !== 'boolean' || (page.hasMore && page.cursor === state.cursor)) throw new DiaryError('SYNC_RESPONSE', '无法确认云端分页，记录仍保存在本机。');
      const changes = page.entries.map(validRemote);
      if (changes.some((remote, index) => remote.sequence <= (index ? changes[index - 1].sequence : state.cursor) || remote.sequence > page.cursor)) throw new DiaryError('SYNC_RESPONSE', '云端顺序异常，同步已暂停。');
      await this.store.repository.update(current => {
        if (current.cursor !== state.cursor) throw new DiaryError('SYNC_BUSY', '其他页面正在同步，请稍后重试。');
        changes.forEach(remote => {
          const item = current.items[remote.id] || blankItem();
          if (item.base && remote.revision < item.base.revision) throw new DiaryError('SERVER_ROLLBACK', '云端版本回退，请联系维护者。');
          if (item.base?.revision === remote.revision) return;
          if (item.conflict || (dirtyItem(item) && !same(item.current, remote.entry))) item.conflict = remote;
          else {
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
    if (this.isEditing()) return;
    state = await this.store.repository.read();
    for (const id of Object.keys(state.items)) {
      if (this.isEditing()) return;
      await this.push(id);
    }
    await this.store.repository.update(current => { current.lastSyncedAt = new Date().toISOString(); });
    this.store.notify();
  }
}

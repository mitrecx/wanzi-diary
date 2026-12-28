import type { Entry, EntryInput, Mutation, Remote } from './domain';
import type { Goal, GoalMutation, GoalRemote, GoalReview } from './goal-domain';
import { DiaryError } from './domain';

export interface Item { current: Entry | null; base: Remote | null; version: number; mutation: (Mutation & { snapshot: Entry | null }) | null; conflict: Remote | null }
export interface GoalItem { kind: 'goal' | 'review'; current: Goal | GoalReview | null; base: GoalRemote | null; version: number; mutation: (GoalMutation & { snapshot: Goal | GoalReview | null }) | null; conflict: GoalRemote | null }
export interface Account { scope: string; generation: string; closed: boolean; items: Record<string, Item>; cursor: number; complete: boolean; lastSyncedAt: string; goalItems: Record<string, GoalItem>; goalCursor: number; goalComplete: boolean }
export const blankGoalItem = (kind: 'goal' | 'review'): GoalItem => ({ kind, current: null, base: null, version: 0, mutation: null, conflict: null });
export const emptyAccount = (scope: string): Account => ({ scope, generation: crypto.randomUUID(), closed: false, items: {}, cursor: 0, complete: false, lastSyncedAt: '', goalItems: {}, goalCursor: 0, goalComplete: false });
function normalizeEntryInput<T extends EntryInput>(entry: T): T & { attachments: NonNullable<EntryInput['attachments']> } {
  const copy = { ...entry } as T & { mood?: unknown };
  delete copy.mood;
  return {
    ...copy,
    title: copy.title || '',
    content: copy.content || '',
    place: copy.place || '',
    weather: copy.weather || '',
    attachments: Array.isArray(copy.attachments) ? copy.attachments : [],
  };
}

function normalizeRemote(remote: Remote | null): Remote | null {
  if (!remote) return remote;
  return remote.entry ? { ...remote, entry: normalizeEntryInput(remote.entry) as Entry } : remote;
}

function normalizeAccountState(state: Account): void {
  if (!state.goalItems || typeof state.goalItems !== 'object') state.goalItems = {};
  if (!Number.isSafeInteger(state.goalCursor) || state.goalCursor < 0) state.goalCursor = 0;
  if (typeof state.goalComplete !== 'boolean') state.goalComplete = false;
  Object.values(state.items).forEach(item => {
    if (item.current) item.current = normalizeEntryInput(item.current) as Entry;
    item.base = normalizeRemote(item.base);
    item.conflict = normalizeRemote(item.conflict);
    if (item.mutation) {
      item.mutation = {
        ...item.mutation,
        entry: item.mutation.entry ? normalizeEntryInput(item.mutation.entry) : null,
        snapshot: item.mutation.snapshot ? normalizeEntryInput(item.mutation.snapshot) as Entry : null,
      };
    }
  });
}

export interface MediaRecord { blob: Blob; uploaded: boolean; mime: string }
export interface Repository { read(): Promise<Account>; update<T>(change: (state: Account) => T): Promise<T>; clear(): Promise<void>; getMedia?(id: string): Promise<MediaRecord | null>; putMedia?(id: string, record: MediaRecord): Promise<void> }

export class IndexedRepository implements Repository {
  private connection: Promise<IDBDatabase>;
  private scope: string;
  private generation: string | null = null;
  constructor(scope: string, databaseName = 'wanzi-web-v1') {
    this.scope = scope;
    this.connection = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('accounts')) request.result.createObjectStore('accounts', { keyPath: 'scope' });
        if (!request.result.objectStoreNames.contains('media')) request.result.createObjectStore('media', { keyPath: 'key' });
      };
      request.onerror = () => reject(new DiaryError('STORAGE_READ', '无法打开此浏览器的存储，请检查隐私模式或存储空间。'));
      request.onblocked = () => reject(new DiaryError('STORAGE_BLOCKED', '请关闭其他旧版日记页面后重试。'));
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
  }
  async read(): Promise<Account> {
    const connection = await this.connection;
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction('accounts', 'readonly');
      const request = transaction.objectStore('accounts').get(this.scope);
      request.onsuccess = () => {
        try {
          const state = request.result;
          if (!state) { resolve(emptyAccount(this.scope)); return; }
          this.check(state);
          normalizeAccountState(state);
          this.generation = state.generation;
          resolve(state);
        } catch (failure) { reject(failure); }
      };
      request.onerror = () => reject(new DiaryError('STORAGE_READ', '无法读取记录，请保留当前页面后重试。'));
    });
  }
  async update<T>(change: (state: Account) => T): Promise<T> {
    const connection = await this.connection;
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction('accounts', 'readwrite');
      const store = transaction.objectStore('accounts');
      const request = store.get(this.scope);
      let result: T;
      let failure: unknown;
      let generation: string;
      request.onsuccess = () => {
        try {
          const state = request.result || emptyAccount(this.scope);
          this.check(state);
          normalizeAccountState(state);
          generation = state.generation;
          result = change(state);
          store.put(state);
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => { this.generation = generation; resolve(result); };
      transaction.onabort = transaction.onerror = () => reject(failure || new DiaryError('STORAGE_WRITE', '保存失败，请保留编辑框文字并检查存储空间。'));
    });
  }
  async clear(): Promise<void> {
    await this.update(state => { Object.assign(state, emptyAccount(this.scope), { closed: true }); });
    const connection = await this.connection;
    await new Promise<void>((resolve, reject) => {
      const transaction = connection.transaction('media', 'readwrite');
      transaction.objectStore('media').delete(IDBKeyRange.bound(`${this.scope}:`, `${this.scope}:￿`));
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(new DiaryError('STORAGE_WRITE', '退出时无法清理本机图片，请重试。'));
    });
  }
  async getMedia(id: string): Promise<MediaRecord | null> {
    const connection = await this.connection;
    return new Promise((resolve, reject) => {
      const request = connection.transaction('media', 'readonly').objectStore('media').get(`${this.scope}:${id}`);
      request.onsuccess = () => resolve(request.result ? { blob: request.result.blob, uploaded: Boolean(request.result.uploaded), mime: request.result.mime || 'image/jpeg' } : null);
      request.onerror = () => reject(new DiaryError('STORAGE_READ', '无法读取本机图片，请稍后重试。'));
    });
  }
  async putMedia(id: string, record: MediaRecord): Promise<void> {
    const connection = await this.connection;
    await new Promise<void>((resolve, reject) => {
      const transaction = connection.transaction('media', 'readwrite');
      transaction.objectStore('media').put({ key: `${this.scope}:${id}`, id, ...record });
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(new DiaryError('STORAGE_WRITE', '图片保存失败，请检查浏览器存储空间。'));
    });
  }
  private check(state: Account) {
    delete (state as Account & { drafts?: unknown }).drafts;
    state.generation ||= 'legacy';
    if (state.closed || (this.generation && this.generation !== state.generation)) throw new DiaryError('ACCOUNT_CLOSED', '此账号已在其他页面退出或重新登录。请保留未保存文字，再刷新并重新验证。');
  }
  async activate(): Promise<void> {
    const connection = await this.connection;
    await new Promise<void>((resolve, reject) => {
      const transaction = connection.transaction('accounts', 'readwrite');
      const store = transaction.objectStore('accounts');
      const request = store.get(this.scope);
      let generation: string;
      request.onsuccess = () => {
        const state = !request.result || request.result.closed ? emptyAccount(this.scope) : request.result;
        normalizeAccountState(state);
        state.generation ||= crypto.randomUUID();
        generation = state.generation;
        store.put(state);
      };
      transaction.oncomplete = () => { this.generation = generation; resolve(); };
      transaction.onabort = transaction.onerror = () => reject(new DiaryError('STORAGE_WRITE', '无法打开账号的本地空间，请检查存储权限。'));
    });
  }
}

import type { Entry, EntryInput, Mutation, Remote } from './domain';
import { DiaryError } from './domain';

export interface Draft { key: string; input: EntryInput; version: number; updatedAt: string; entryId: string }
export interface Item { current: Entry | null; base: Remote | null; version: number; mutation: (Mutation & { snapshot: Entry | null }) | null; conflict: Remote | null }
export interface Account { scope: string; generation: string; closed: boolean; items: Record<string, Item>; drafts: Record<string, Draft>; cursor: number; complete: boolean; lastSyncedAt: string }
export const emptyAccount = (scope: string): Account => ({ scope, generation: crypto.randomUUID(), closed: false, items: {}, drafts: {}, cursor: 0, complete: false, lastSyncedAt: '' });
export interface Repository { read(): Promise<Account>; update<T>(change: (state: Account) => T): Promise<T>; clear(): Promise<void> }

export class IndexedRepository implements Repository {
  private connection: Promise<IDBDatabase>;
  private scope: string;
  private generation: string | null = null;
  constructor(scope: string, databaseName = 'wanzi-web-v1') {
    this.scope = scope;
    this.connection = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('accounts', { keyPath: 'scope' });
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
          this.generation = state.generation;
          resolve(state);
        } catch (failure) { reject(failure); }
      };
      request.onerror = () => reject(new DiaryError('STORAGE_READ', '无法读取本机记录，请保留当前页面后重试。'));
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
          generation = state.generation;
          result = change(state);
          store.put(state);
        } catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => { this.generation = generation; resolve(result); };
      transaction.onabort = transaction.onerror = () => reject(failure || new DiaryError('STORAGE_WRITE', '本机保存失败，请保留编辑框文字并检查存储空间。'));
    });
  }
  async clear(): Promise<void> {
    await this.update(state => { Object.assign(state, emptyAccount(this.scope), { closed: true }); });
  }
  private check(state: Account) {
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
        state.generation ||= crypto.randomUUID();
        generation = state.generation;
        store.put(state);
      };
      transaction.oncomplete = () => { this.generation = generation; resolve(); };
      transaction.onabort = transaction.onerror = () => reject(new DiaryError('STORAGE_WRITE', '无法打开账号的本机空间，请检查存储权限。'));
    });
  }
}

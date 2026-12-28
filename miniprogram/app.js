const { createDiaryStore } = require('./lib/diary-store');
const { createGoalStore } = require('./lib/goal-store');
const { createSyncService } = require('./lib/sync-service');
const { createServerApi } = require('./lib/server-api');
const { createMediaStore } = require('./lib/media-store');
const config = require('./config');
const version = require('./version');

App({
  globalData: { selectedDate: '', version },
  onLaunch() {
    const storage = {
      get(key) {
        const value = wx.getStorageSync(key);
        return value === '' ? undefined : value;
      },
      set(key, value) { wx.setStorageSync(key, value); },
      remove(key) { wx.removeStorageSync(key); },
      keys() { return wx.getStorageInfoSync().keys; },
      info() { return wx.getStorageInfoSync(); }
    };
    this.store = createDiaryStore(storage);
    this.goalStore = createGoalStore(storage);
    try { wx.getStorageInfoSync().keys.filter(key => key.startsWith('wanzi:v1:draft:')).forEach(key => wx.removeStorageSync(key)); } catch (error) {}
    this.serverApi = createServerApi({ platform: wx, storage, baseUrl: config.apiBaseUrl });
    this.mediaStore = createMediaStore({ platform: wx, storage, api: this.serverApi });
    this.syncService = createSyncService({ storage, store: this.store, goalStore: this.goalStore, api: this.serverApi, media: this.mediaStore, isEditing: () => getCurrentPages().some(page => ['pages/editor/editor', 'pages/goal-edit/goal-edit'].includes(page.route)) });
    this.store.subscribe(() => this.requestSync());
    this.goalStore.subscribe(() => this.requestSync());
    this.syncService.subscribe(status => {
      if (!status.syncing) {
        const pages = getCurrentPages();
        const current = pages[pages.length - 1];
        if (current && !current.route.includes('/editor/') && current.refresh) current.refresh();
        if (status.mode === 'cloud' && status.pending && !status.error && !status.conflicts) this.requestSync();
        if (status.errorCode === 'MEDIA_PENDING' && !status.syncing) this.requestSync();
      }
    });
    if (wx.onNetworkStatusChange) wx.onNetworkStatusChange(event => { if (event.isConnected) this.requestSync(); });
  },
  onShow() { this.requestSync(); },
  requestSync() {
    if (!this.syncService || this.syncService.status().mode !== 'cloud') return;
    clearTimeout(this._syncTimer);
    this._syncTimer = setTimeout(() => this.syncService.sync(), 1000);
  },
  getStore() { return this.store; },
  getGoalStore() { return this.goalStore; },
  getServerApi() { return this.serverApi; },
  getMedia() { return this.mediaStore; },
  getSync() { return this.syncService; }
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createMemoryStorage } = require('./helpers/storage.cjs');
const { loadPage } = require('./helpers/page.cjs');

test('默认云端尚未完成连接时，我的页面不显示已保存成功', () => {
  const store = createDiaryStore(createMemoryStorage());
  const page = loadPage('pages/profile/profile.js', { getStore: () => store, getSync: () => ({ status: () => ({ mode: 'cloud', pending: 0, conflicts: 0, syncing: false, error: '', lastSyncedAt: '' }) }) });
  page.onShow();
  assert.equal(page.data.cloudMode, true);
  assert.match(page.data.syncLabel, /准备|连接/);
});

test('导出写出可恢复的真实文件，恢复后记录正文完整', context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-backup-test-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = createDiaryStore(createMemoryStorage());
  source.saveEntry({ type: 'diary', date: '2026-12-22', content: '这份备份里有中文和 emoji 🙂\n第二行。' });
  let exportedPath;
  const profile = loadPage('pages/profile/profile.js', { getStore: () => source, globalData: {} }, {
    env: { USER_DATA_PATH: directory },
    getFileSystemManager: () => fs,
    shareFileMessage(options) { exportedPath = options.filePath; options.complete(); }
  });
  profile.onShow();
  profile.onExport();
  assert.ok(exportedPath.endsWith('.json'));
  const restored = createDiaryStore(createMemoryStorage());
  restored.importBackup(fs.readFileSync(exportedPath, 'utf8'));
  assert.equal(restored.listDay('2026-12-22').diary.content, '这份备份里有中文和 emoji 🙂\n第二行。');
  assert.equal(profile.data.working, false);
});

test('恢复入口读取用户选中的备份文件并更新页面统计', context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-restore-test-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = createDiaryStore(createMemoryStorage());
  source.saveEntry({ type: 'moment', date: '2026-12-22', content: '恢复这个片段' });
  const filename = path.join(directory, 'backup.json');
  fs.writeFileSync(filename, source.exportBackup());
  const target = createDiaryStore(createMemoryStorage());
  const profile = loadPage('pages/profile/profile.js', { getStore: () => target, globalData: {} }, {
    getFileSystemManager: () => fs,
    chooseMessageFile(options) { options.success({ tempFiles: [{ path: filename, name: 'backup.json', size: fs.statSync(filename).size }] }); }
  });
  profile.onShow();
  profile.onImport();
  assert.equal(target.listDay('2026-12-22').moments[0].content, '恢复这个片段');
  assert.equal(profile.data.stats.momentCount, 1);
});

test('读取备份文件前先取得用户隐私同意，取消时不读取或导入文件', context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-consent-test-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = createDiaryStore(createMemoryStorage());
  source.saveEntry({ type: 'moment', date: '2026-12-22', content: '需要用户主动恢复的片段' });
  const filename = path.join(directory, 'backup.json');
  fs.writeFileSync(filename, source.exportBackup());
  const target = createDiaryStore(createMemoryStorage());
  const profile = loadPage('pages/profile/profile.js', { getStore: () => target, globalData: {} }, {
    getPrivacySetting(options) { options.success({ needAuthorization: true, privacyContractName: '《一万字日记隐私保护指引》' }); },
    getFileSystemManager: () => fs,
    chooseMessageFile(options) { options.success({ tempFiles: [{ path: filename, name: 'backup.json', size: fs.statSync(filename).size }] }); }
  });
  profile.onShow();
  profile.onImport();
  assert.equal(target.getStats().momentCount, 0);
  assert.equal(profile.data.showPrivacy, true);
  profile.onCancelPrivacy();
  assert.equal(profile.data.showPrivacy, false);
  assert.equal(target.getStats().momentCount, 0);
  profile.onImport();
  profile.onPrivacyAgreed();
  assert.equal(target.listDay('2026-12-22').moments[0].content, '需要用户主动恢复的片段');
});

test('我的页面支持数据存储、MCP 连接与其他 Tab 切换', () => {
  const store = createDiaryStore(createMemoryStorage());
  const page = loadPage('pages/profile/profile.js', { getStore: () => store, getSync: () => ({ status: () => ({ mode: 'cloud', pending: 0, conflicts: 0, syncing: false, error: '', lastSyncedAt: '' }) }) });
  page.onShow();
  assert.equal(page.data.tab, 'storage');
  page.onTab({ currentTarget: { dataset: { tab: 'mcp' } } });
  assert.equal(page.data.tab, 'mcp');
  page.onTab({ currentTarget: { dataset: { tab: 'more' } } });
  assert.equal(page.data.tab, 'more');
  page.onTab({ currentTarget: { dataset: { tab: 'unknown' } } });
  assert.equal(page.data.tab, 'more');
});

test('自动记录位置与天气默认关闭，只有主动开启才请求定位并保存设置', () => {
  const store = createDiaryStore(createMemoryStorage());
  let stored;
  let located = 0;
  const page = loadPage('pages/profile/profile.js', { getStore: () => store, getSync: () => ({ status: () => ({ mode: 'cloud', pending: 0, conflicts: 0, syncing: false, error: '', lastSyncedAt: '' }) }) }, {
    getStorageSync(key) { return stored && stored.key === key ? stored.value : ''; },
    setStorageSync(key, value) { stored = { key, value }; },
    removeStorageSync() { stored = undefined; },
    getLocation(options) { located += 1; options.success({ latitude: 31.23, longitude: 121.47 }); },
    showToast() {}
  });
  page.onShow();
  assert.equal(page.data.locationWeatherEnabled, false);
  assert.equal(located, 0);
  page.onToggleLocationWeather({ detail: { value: true } });
  assert.equal(located, 1);
  assert.equal(page.data.locationWeatherEnabled, true);
  assert.deepEqual(stored, { key: 'wanzi:v1:location-weather', value: true });
  page.onToggleLocationWeather({ detail: { value: false } });
  assert.equal(page.data.locationWeatherEnabled, false);
  assert.equal(stored, undefined);
});

test('定位权限被拒绝时不开启自动记录', () => {
  const store = createDiaryStore(createMemoryStorage());
  const page = loadPage('pages/profile/profile.js', { getStore: () => store, getSync: () => ({ status: () => ({ mode: 'cloud', pending: 0, conflicts: 0, syncing: false, error: '', lastSyncedAt: '' }) }) }, {
    getStorageSync() { return ''; },
    setStorageSync() { assert.fail('不应保存开启状态'); },
    getLocation(options) { options.fail({ errMsg: 'getLocation:fail auth deny' }); }
  });
  page.onShow();
  page.onToggleLocationWeather({ detail: { value: true } });
  assert.equal(page.data.locationWeatherEnabled, false);
  assert.match(page.data.error, /定位权限/);
});

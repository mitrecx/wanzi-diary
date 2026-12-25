const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createSyncService } = require('../miniprogram/lib/sync-service');
const { createServerApi } = require('../miniprogram/lib/server-api');
const { createMemoryStorage } = require('./helpers/storage.cjs');
const { loadPage } = require('./helpers/page.cjs');

function setup(api, mode = 'local') {
  const storage = createMemoryStorage(mode === 'default' ? {} : { 'wanzi:v1:sync:settings': { mode, cursor: 0, userId: '', lastSyncedAt: '' } });
  const store = createDiaryStore(storage, { now: () => new Date(2026, 11, 23, 12, 0, 0) });
  const sync = createSyncService({ storage, store, api });
  let modal;
  const page = loadPage('pages/storage/storage.js', { getStore: () => store, getSync: () => sync }, { showModal(options) { modal = options; } });
  page.onShow();
  return { store, sync, page, modal: () => modal };
}

test('首次进入默认云端，尚未连接时不会显示已保存到云端', () => {
  const { page, sync } = setup({ async authenticate() { return { userId: 'user-one' }; } }, 'default');
  assert.equal(sync.status().mode, 'cloud');
  assert.equal(page.data.mode, 'cloud');
  assert.equal(page.data.hasSynced, false);
  assert.match(page.data.syncLabel, /连接|准备/);
  page.onUnload();
});

test('云端开启先说明上传范围，取消不会切换模式或请求登录', async () => {
  let authentications = 0;
  const { page, modal, sync } = setup({ authenticate() { authentications += 1; } });
  page.onEnable();
  assert.match(modal().content, /正式日记/);
  await modal().success({ confirm: false });
  assert.equal(authentications, 0);
  assert.equal(sync.status().mode, 'local');
  page.onHide();
});

test('AppSecret 尚未配置时显示实际错误，已有记录仍在本机，开关不会假装成功', async () => {
  const { page, modal, sync, store } = setup({ async authenticate() { throw Object.assign(new Error('服务器尚未配置微信登录'), { code: 'LOGIN_NOT_CONFIGURED' }); } });
  store.saveEntry({ type: 'diary', date: '2026-12-23', content: '不会因开启失败丢掉' });
  page.onEnable();
  await modal().success({ confirm: true });
  assert.equal(sync.status().mode, 'local');
  assert.match(page.data.error, /尚未配置/);
  assert.equal(page.data.working, false);
  assert.equal(store.listDay('2026-12-23').diary.content, '不会因开启失败丢掉');
  page.onHide();
});

test('开启和关闭会更新当前模式，关闭后保留已经同步的本机记录', async () => {
  const { page, modal, sync } = setup({ async authenticate() { return { userId: 'user-one' }; }, async pull() { return { entries: [], cursor: 0, hasMore: false }; } });
  page.onEnable();
  await modal().success({ confirm: true });
  assert.equal(page.data.mode, 'cloud');
  page.onDisable();
  await modal().success({ confirm: true });
  assert.equal(page.data.mode, 'local');
  assert.equal(sync.status().mode, 'local');
  page.onUnload();
});

test('域名未获微信允许时，开启失败保留本地模式和正文，并提示连接配置问题', async () => {
  const api = createServerApi({
    platform: {
      login(options) { options.success({ code: 'one-time-code' }); },
      request(options) { options.fail({ errMsg: 'request:fail url not in domain list', errno: 600002 }); }
    },
    storage: createMemoryStorage(),
    baseUrl: 'https://example.com/v1'
  });
  const { page, modal, sync, store } = setup(api);
  store.saveEntry({ type: 'moment', date: '2026-12-23', content: '域名拦截也不能丢失的片段' });
  page.onEnable();
  await modal().success({ confirm: true });
  assert.equal(sync.status().mode, 'local');
  assert.equal(page.data.mode, 'local');
  assert.equal(page.data.working, false);
  assert.match(page.data.error, /微信.*连接云端服务/);
  assert.doesNotMatch(page.data.error, /联网后会继续/);
  assert.equal(store.listDay('2026-12-23').moments[0].content, '域名拦截也不能丢失的片段');
  page.onUnload();
});

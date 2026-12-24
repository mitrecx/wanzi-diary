const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createSyncService } = require('../miniprogram/lib/sync-service');
const { createServerApi } = require('../miniprogram/lib/server-api');
const { createMemoryStorage } = require('../tests/helpers/storage.cjs');
const { connectSimulator, waitPage, captureScreenshot, artifacts } = require('./simulator-session.cjs');
const config = require('../miniprogram/config');
const { configuredAppId } = require('./setup-local.cjs');

const marker = `__WANZI_LIVE_${Date.now()}__`;
const checks = [];
const report = { startedAt: new Date().toISOString(), version: require('../package.json').version, checks, status: 'running', cleanupCompleted: false, temporarySessionsRevoked: 0 };

async function run() {
  const expectedAppId = configuredAppId();
  const miniProgram = await connectSimulator();
  const devices = [];
  const testIds = new Set();
  let nativeEnabled = false;
  let date;

  async function request(options) {
    return miniProgram.evaluate(payload => new Promise(resolve => wx.request({
      ...payload,
      success(response) { resolve({ success: true, statusCode: response.statusCode, data: response.data }); },
      fail(error) { resolve({ success: false, errMsg: String(error.errMsg || ''), errno: error.errno }); }
    })), options);
  }

  function createDevice() {
    const storage = createMemoryStorage();
    const platform = {
      login(options) {
        miniProgram.evaluate(() => new Promise((resolve, reject) => wx.login({ timeout: 10000, success: result => resolve({ code: result.code }), fail: () => reject(new Error('WeChat login failed')) })))
          .then(result => options.success(result), () => options.fail({ errMsg: 'WeChat login failed' }));
      },
      request(options) {
        const { url, method, data, header, timeout } = options;
        request({ url, method, data, header, timeout }).then(result => {
          if (result.success) options.success({ statusCode: result.statusCode, data: result.data });
          else options.fail({ errMsg: result.errMsg, errno: result.errno });
        }, () => options.fail({ errMsg: 'Native request bridge failed' }));
      }
    };
    const store = createDiaryStore(storage);
    const api = createServerApi({ platform, storage, baseUrl: config.apiBaseUrl });
    const sync = createSyncService({ storage, store, api });
    const device = { storage, store, sync };
    devices.push(device);
    return device;
  }

  function assertSynced(device) {
    const status = device.sync.status();
    assert.equal(status.error, '', 'Live synchronization failed');
    assert.equal(status.pending, 0, 'A test operation is still pending');
    assert.equal(status.conflicts, 0, 'Live test has an unresolved conflict');
  }

  function passed(name) { checks.push(name); console.log(`PASS ${name}`); }

  async function nativeSync() {
    const status = await miniProgram.evaluate(async () => { await getApp().getSync().sync(); const current = getApp().getSync().status(); return { error: current.error, pending: current.pending, conflicts: current.conflicts }; });
    assert.equal(status.error, '', 'Native app synchronization failed');
    assert.equal(status.pending, 0);
    assert.equal(status.conflicts, 0);
  }

  try {
    const initial = await miniProgram.evaluate(() => ({ appId: wx.getAccountInfoSync().miniProgram.appId, environment: wx.getAccountInfoSync().miniProgram.envVersion, mode: getApp().getSync().status().mode, records: getApp().getStore().listEntries().length }));
    assert.equal(initial.appId, expectedAppId);
    assert.equal(initial.environment, 'develop');
    assert.equal(initial.mode, 'local', 'Live UI test requires local mode');
    assert.equal(initial.records, 0, 'Live UI test requires an empty local store to prevent uploading existing records');
    assert.equal(require('../project.config.json').setting.urlCheck, true);

    const first = createDevice();
    await first.sync.enable();
    assertSynced(first);
    passed('真实微信登录与原生 HTTPS 鉴权拉取');
    for (let day = 1; day <= 28; day += 1) {
      const candidate = `2000-02-${String(day).padStart(2, '0')}`;
      if (!first.store.listDay(candidate).diary && !first.storage.get(`wanzi:v1:sync:entry:diary:${candidate}`)) { date = candidate; break; }
    }
    assert.ok(date, 'No unused test date is available');
    const diary = first.store.saveEntry({ type: 'diary', date, title: '云端联调测试', content: `${marker}日记：中文、换行\n和 emoji 🙂` });
    testIds.add(diary.id);
    const moment = first.store.saveEntry({ type: 'moment', date, content: `${marker}第一条片段` });
    testIds.add(moment.id);
    const another = first.store.saveEntry({ type: 'moment', date, content: `${marker}第二条片段` });
    testIds.add(another.id);
    await first.sync.sync();
    assertSynced(first);

    const second = createDevice();
    await second.sync.enable();
    assertSynced(second);
    assert.ok(second.store.getEntry(diary.id).content === diary.content, 'Diary did not round trip');
    assert.ok(second.store.getEntry(moment.id).content === moment.content, 'First Moment did not round trip');
    assert.ok(second.store.getEntry(another.id).content === another.content, 'Second Moment did not round trip');
    passed('两套独立客户端存储取回日记及多个 Moments');

    const edited = `${marker}另一客户端修改的片段`;
    second.store.saveEntry({ ...second.store.getEntry(moment.id), content: edited });
    await second.sync.sync();
    assertSynced(second);
    await first.sync.sync();
    assertSynced(first);
    assert.ok(first.store.getEntry(moment.id).content === edited, 'Edited Moment did not synchronize');
    passed('另一客户端修改后取回新版本');

    await miniProgram.reLaunch('/pages/storage/storage');
    const page = await waitPage(miniProgram, 'pages/storage/storage');
    await miniProgram.mockWxMethod('showModal', { confirm: true, cancel: false });
    nativeEnabled = true;
    await (await page.$('.cloud-option')).tap();
    const deadline = Date.now() + 30000;
    let state;
    do {
      state = await page.data();
      if (!state.working && !state.syncing && (state.mode === 'cloud' || state.error)) break;
      await page.waitFor(100);
    } while (Date.now() < deadline);
    assert.equal(state.mode, 'cloud', 'Native cloud activation failed');
    assert.equal(state.error, '');
    await nativeSync();
    assert.ok(await miniProgram.evaluate((id, expected) => getApp().getStore().getEntry(id).content === expected, diary.id, diary.content), 'Native app did not retrieve the diary');
    passed('原生云端按钮、真实登录和已有记录取回');

    const nativeId = await miniProgram.evaluate((selectedDate, prefix) => getApp().getStore().saveEntry({ type: 'moment', date: selectedDate, content: `${prefix}原生小程序保存的片段` }).id, date, marker);
    testIds.add(nativeId);
    await nativeSync();
    await first.sync.sync();
    assertSynced(first);
    assert.ok(first.store.getEntry(nativeId).content === `${marker}原生小程序保存的片段`, 'Native save did not reach the server');
    passed('原生小程序保存，经云端被独立客户端读取');

    second.store.deleteEntry(moment.id, second.store.getEntry(moment.id).revision);
    await second.sync.sync();
    assertSynced(second);
    await first.sync.sync();
    assertSynced(first);
    await nativeSync();
    assert.equal(first.store.getEntry(moment.id), null);
    assert.ok(await miniProgram.evaluate(id => getApp().getStore().getEntry(id) === null, moment.id), 'Native app did not apply deletion');
    passed('删除通过云端传播到另一客户端和原生小程序');
    await captureScreenshot(miniProgram, 'native-cloud-connected-v0.2.1.png');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
    throw error;
  } finally {
    try {
      const first = devices[0];
      if (first && testIds.size) {
        await first.sync.sync();
        assertSynced(first);
        for (const id of testIds) {
          const entry = first.store.getEntry(id);
          if (!entry) continue;
          assert.ok(entry.date === date && entry.content.startsWith(marker), 'Refusing to clean an entry that is not owned by this test');
          first.store.deleteEntry(id, entry.revision);
        }
        await first.sync.sync();
        assertSynced(first);
        for (const device of devices) {
          await device.sync.sync();
          assertSynced(device);
          assert.ok([...testIds].every(id => device.store.getEntry(id) === null), 'Test entries were not removed');
        }
        if (nativeEnabled) {
          await nativeSync();
          assert.ok(await miniProgram.evaluate(ids => ids.every(id => getApp().getStore().getEntry(id) === null), [...testIds]), 'Native test entries were not removed');
        }
      }
      report.cleanupCompleted = true;
    } catch (error) { report.status = 'failed'; report.cleanupError = error.message; process.exitCode = 1; }
    for (const device of devices) {
      const session = device.storage.get('wanzi:v1:sync:session');
      if (!session) continue;
      try {
        const response = await request({ url: `${config.apiBaseUrl}/auth/session`, method: 'DELETE', header: { Authorization: `Bearer ${session.token}` }, timeout: 15000 });
        assert.equal(response.statusCode, 204);
        report.temporarySessionsRevoked += 1;
        device.storage.remove('wanzi:v1:sync:session');
      } catch (error) { report.status = 'failed'; report.sessionCleanupError = 'A temporary session could not be revoked'; process.exitCode = 1; }
    }
    try {
      if (nativeEnabled) await miniProgram.evaluate(() => getApp().getSync().disable());
      await miniProgram.restoreWxMethod('showModal');
      await miniProgram.reLaunch('/pages/home/home');
    } finally {
      report.finishedAt = new Date().toISOString();
      fs.writeFileSync(path.join(artifacts, 'cloud-live-v0.2.1.json'), JSON.stringify(report, null, 2));
      await miniProgram.disconnect();
    }
    console.log(JSON.stringify(report));
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });

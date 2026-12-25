const assert = require('node:assert/strict');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createSyncService } = require('../miniprogram/lib/sync-service');
const { createServerApi } = require('../miniprogram/lib/server-api');
const { createMemoryStorage } = require('../tests/helpers/storage.cjs');
const { formatDate } = require('../miniprogram/lib/calendar');

function createDevice(identity) {
  let online = true;
  const storage = createMemoryStorage();
  const platform = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getDeviceInfo: () => ({ platform: 'devtools' }),
    login(options) { options.success({ code: identity }); },
    request(options) {
      if (!online) { options.fail({ errMsg: 'offline' }); return; }
      const address = new URL(options.url);
      if (options.method === 'GET') Object.entries(options.data || {}).forEach(([key, value]) => address.searchParams.set(key, value));
      fetch(address, { method: options.method, headers: options.header, body: options.method === 'GET' ? undefined : JSON.stringify(options.data) }).then(async response => options.success({ statusCode: response.status, data: await response.json() })).catch(error => options.fail({ errMsg: error.message }));
    }
  };
  const store = createDiaryStore(storage);
  const api = createServerApi({ platform, storage, baseUrl: process.env.WANZI_INTEGRATION_API });
  const sync = createSyncService({ storage, store, api });
  return { store, sync, setOnline(value) { online = value; } };
}

async function run() {
  const first = createDevice('integration-alice');
  const second = createDevice('integration-alice');
  const stranger = createDevice('integration-bob');
  const date = formatDate(new Date());
  first.store.saveEntry({ type: 'diary', date, content: '真实 HTTP 与 PostgreSQL 往返。\n中文和 emoji 🙂' });
  const moment = first.store.saveEntry({ type: 'moment', date, content: '独立片段' });
  await first.sync.enable();
  assert.equal(first.sync.status().error, '');
  await second.sync.enable();
  assert.equal(second.store.listDay(date).diary.content, '真实 HTTP 与 PostgreSQL 往返。\n中文和 emoji 🙂');
  assert.equal(second.store.listDay(date).moments[0].content, '独立片段');
  await stranger.sync.enable();
  assert.equal(stranger.store.getStats().dayCount, 0);
  first.setOnline(false);
  first.store.saveEntry({ ...first.store.listDay(date).diary, content: '断网时也能写' });
  await first.sync.sync();
  assert.equal(first.sync.status().pending, 1);
  first.setOnline(true);
  await first.sync.sync();
  await second.sync.sync();
  assert.equal(second.store.listDay(date).diary.content, '断网时也能写');
  first.store.saveEntry({ ...first.store.listDay(date).diary, content: '第一台设备继续写' });
  second.store.saveEntry({ ...second.store.listDay(date).diary, content: '第二台设备的内容' });
  await first.sync.sync();
  await second.sync.sync();
  assert.equal(second.sync.status().conflicts, 1);
  assert.equal(second.store.listDay(date).diary.content, '第二台设备的内容');
  await second.sync.resolveConflict('diary:' + date, 'local');
  await first.sync.sync();
  assert.equal(first.store.listDay(date).diary.content, '第二台设备的内容');
  first.store.deleteEntry(moment.id, first.store.getEntry(moment.id).revision);
  await first.sync.sync();
  await second.sync.sync();
  assert.equal(second.store.getEntry(moment.id), null);
  second.sync.disable();
  second.store.saveEntry({ type: 'moment', date, content: '关闭后仅留本机' });
  await second.sync.sync();
  await first.sync.sync();
  assert.equal(first.store.listDay(date).moments.length, 0);
  console.log(JSON.stringify({ passed: true, checks: ['真实 HTTP 与 PostgreSQL', '日记和独立片段', '跨设备取回', '用户隔离', '离线补传', '冲突选择', '删除传播', '关闭同步'] }));
}

run().catch(error => { console.error(error); process.exitCode = 1; });

const assert = require('node:assert/strict');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createGoalStore } = require('../miniprogram/lib/goal-store');
const { createSyncService } = require('../miniprogram/lib/sync-service');
const { createServerApi } = require('../miniprogram/lib/server-api');
const { createMemoryStorage } = require('../tests/helpers/storage.cjs');
const { formatDate, shiftDate } = require('../miniprogram/lib/calendar');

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
  const goalStore = createGoalStore(storage);
  const api = createServerApi({ platform, storage, baseUrl: process.env.WANZI_INTEGRATION_API });
  const sync = createSyncService({ storage, store, goalStore, api });
  return { store, goalStore, sync, setOnline(value) { online = value; } };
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
  const deadline = shiftDate(formatDate(new Date()), 30);
  first.goalStore.createGoal({ title: '真实目标', deadline });
  const goal = first.goalStore.listGoals()[0];
  first.goalStore.createReview({ goalId: goal.id, content: '第一条真实复盘' });
  await first.sync.sync();
  assert.equal(first.sync.status().error, '');
  await second.sync.enable();
  assert.equal(second.goalStore.listGoals()[0].title, '真实目标');
  assert.equal(second.goalStore.listReviews(goal.id)[0].content, '第一条真实复盘');
  await stranger.sync.sync();
  assert.equal(stranger.goalStore.listGoals().length, 0);
  first.setOnline(false);
  first.goalStore.createReview({ goalId: goal.id, content: '离线写下的复盘' });
  await first.sync.sync();
  assert.equal(first.sync.status().pending, 1);
  first.setOnline(true);
  await first.sync.sync();
  await second.sync.sync();
  assert.deepEqual(second.goalStore.listReviews(goal.id).map(review => review.content).sort(), ['离线写下的复盘', '第一条真实复盘']);
  first.goalStore.updateGoal(goal.id, { title: '第一台设备更新目标', deadline }, first.goalStore.getGoal(goal.id).revision);
  await first.sync.sync();
  second.goalStore.updateGoal(goal.id, { title: '第二台设备更新目标', deadline }, second.goalStore.getGoal(goal.id).revision);
  await second.sync.sync();
  await first.sync.sync();
  assert.equal(second.sync.status().conflicts, 1);
  assert.equal(second.sync.conflicts()[0].kind, 'goal');
  await second.sync.resolveConflict(goal.id, 'local');
  await first.sync.sync();
  assert.equal(first.goalStore.getGoal(goal.id).title, '第二台设备更新目标');
  const current = first.goalStore.getGoal(goal.id);
  first.goalStore.deleteGoal(goal.id, current.revision);
  await first.sync.sync();
  await second.sync.sync();
  assert.equal(second.goalStore.getGoal(goal.id), null);
  assert.equal(second.goalStore.listReviews(goal.id).length, 0);
  console.log(JSON.stringify({ passed: true, checks: ['真实 HTTP 与 PostgreSQL', '日记和独立片段', '跨设备取回', '用户隔离', '离线补传', '冲突选择', '删除传播', '关闭同步', '目标和复盘', '目标冲突选择', '目标删除传播'] }));
}

run().catch(error => { console.error(error); process.exitCode = 1; });

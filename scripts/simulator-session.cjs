const fs = require('node:fs');
const path = require('node:path');
const automator = require('miniprogram-automator');
const assert = require('node:assert/strict');
const { configuredAppId } = require('./setup-local.cjs');

const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'artifacts');
fs.mkdirSync(artifacts, { recursive: true });

async function connectSimulator() {
  return automator.connect({ wsEndpoint: process.env.WECHAT_AUTOMATION_ENDPOINT || 'ws://127.0.0.1:9420' });
}

async function waitPage(miniProgram, route) {
  const deadline = Date.now() + 15000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const page = await miniProgram.currentPage();
      if (page && page.path === route) { await page.waitFor(120); return page; }
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`页面未就绪：${route}${lastError ? ` (${lastError.message})` : ''}`);
}

async function inputAndWait(page, selector, value) {
  const element = await page.$(selector);
  await element.input(value);
  const field = selector === '.title-input' ? 'title' : 'content';
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if ((await page.data())[field] === value) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`输入事件未完成：${selector}`);
}

async function waitForData(page, predicate, description) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const data = await page.data();
    if (predicate(data)) return data;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`页面状态未就绪：${description}`);
}

async function selectDate(page, date) {
  await (await page.$('.date-picker')).trigger('change', { value: date });
  const [year, month, day] = date.split('-').map(Number);
  return waitForData(page, data => data.selectedDate === date && data.parts.year === year && data.parts.month === month && data.parts.day === day, '选择记录日期');
}

async function captureScreenshot(miniProgram, filename) {
  const page = await miniProgram.currentPage();
  const before = await page.data();
  const filenamePath = path.join(artifacts, filename);
  await miniProgram.screenshot({ path: filenamePath });
  const current = await miniProgram.currentPage();
  const after = await current.data();
  assert.equal(current.path, page.path, '截图不能改变当前页面');
  for (const field of ['selectedDate', 'date', 'id']) {
    if (before[field] !== undefined) assert.equal(after[field], before[field], `截图不能改变 ${field}`);
  }
  return { path: filenamePath };
}

async function chooseTestDate(miniProgram) {
  return miniProgram.evaluate(() => {
    const store = getApp().getStore();
    if (getApp().getSync && getApp().getSync().status().mode !== 'local') throw new Error('原生验收仅允许在本地保存模式运行，避免上传测试记录。');
    for (let day = 1; day < 28; day += 1) {
      const date = `2000-01-${String(day).padStart(2, '0')}`;
      const entries = store.listDay(date);
      if (!entries.diary && !entries.moments.length && !store.getDraft(`diary:${date}`) && !store.getDraft(`moment:new:${date}`)) return date;
    }
    throw new Error('没有找到空闲的自动验收日期，已停止而未覆盖任何记录。');
  });
}

async function enterLocalTestMode(miniProgram) {
  return miniProgram.evaluate(expectedAppId => {
    const account = wx.getAccountInfoSync().miniProgram;
    if (account.appId !== expectedAppId || account.envVersion !== 'develop') throw new Error('验收只允许作用于当前项目开发版。');
    const key = 'wanzi:v1:sync:settings';
    const previous = { exists: wx.getStorageInfoSync().keys.includes(key), value: wx.getStorageSync(key) };
    const app = getApp();
    clearTimeout(app._syncTimer);
    app.getSync().disable();
    return previous;
  }, configuredAppId());
}

async function restoreStorageMode(miniProgram, previous) {
  if (!previous) return;
  await miniProgram.evaluate(snapshot => {
    const app = getApp();
    clearTimeout(app._syncTimer);
    if (snapshot.exists) wx.setStorageSync('wanzi:v1:sync:settings', snapshot.value);
    else wx.removeStorageSync('wanzi:v1:sync:settings');
    if (app.requestSync) app.requestSync();
  }, previous);
}

async function cleanTestRecords(miniProgram, date, marker) {
  if (!date) return;
  const result = await miniProgram.evaluate((selectedDate, prefix, expectedAppId) => {
    const account = wx.getAccountInfoSync().miniProgram;
    if (account.appId !== expectedAppId || account.envVersion !== 'develop') throw new Error('验收清理只允许作用于当前项目开发版。');
    const store = getApp().getStore();
    let removed = 0;
    for (const key of wx.getStorageInfoSync().keys) {
      if (!key.startsWith('wanzi:v1:record:') && !key.startsWith('wanzi:v1:draft:')) continue;
      const value = wx.getStorageSync(key);
      if (!value || value.date !== selectedDate || typeof value.content !== 'string' || !value.content.startsWith(prefix)) continue;
      if (key.startsWith('wanzi:v1:record:') && key === `wanzi:v1:record:${value.id}`) store.deleteEntry(value.id, value.revision);
      else if (key.startsWith('wanzi:v1:draft:')) store.clearDraft(key.slice('wanzi:v1:draft:'.length));
      removed += 1;
    }
    const remaining = wx.getStorageInfoSync().keys.filter(key => {
      if (!key.startsWith('wanzi:v1:record:') && !key.startsWith('wanzi:v1:draft:')) return false;
      const value = wx.getStorageSync(key);
      return value && value.date === selectedDate && typeof value.content === 'string' && value.content.startsWith(prefix);
    }).length;
    return { removed, remaining };
  }, date, marker, configuredAppId());
  assert.equal(result.remaining, 0, '验收数据没有清理完成，停止下一组测试以免覆盖或堆积记录');
  return result;
}

async function inspectLayout(miniProgram) {
  return miniProgram.evaluate(() => new Promise(resolve => {
    const query = wx.createSelectorQuery();
    query.selectAll('.primary-button, .secondary-button, .text-button, .round-button, .calendar-day, .mood-option, .delete-button, .action-row, .mode-option').boundingClientRect();
    query.selectAll('.title-input').boundingClientRect();
    query.selectAll('.content-input').boundingClientRect();
    query.select('.page').boundingClientRect();
    query.select('.editor-footer').boundingClientRect();
    query.select('.save-entry').boundingClientRect();
    query.select('.privacy-dialog').boundingClientRect();
    query.selectAll('.privacy-cancel, .privacy-agree').boundingClientRect();
    query.selectAll('.calendar-day').boundingClientRect();
    query.select('.calendar-grid').boundingClientRect();
    query.selectAll('.action-row').boundingClientRect();
    query.select('.profile-actions').boundingClientRect();
    query.exec(results => resolve({ window: wx.getWindowInfo(), buttons: results[0], inputs: results[1], textareas: results[2], page: results[3], footer: results[4], saveButton: results[5], dialog: results[6], consentButtons: results[7], calendarCells: results[8], calendarGrid: results[9], actionRows: results[10], actionsContainer: results[11] }));
  }));
}

module.exports = { root, artifacts, connectSimulator, waitPage, inputAndWait, waitForData, selectDate, captureScreenshot, chooseTestDate, cleanTestRecords, inspectLayout, enterLocalTestMode, restoreStorageMode };

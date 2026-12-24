const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { formatDate } = require('../miniprogram/lib/calendar');
const { createMemoryStorage } = require('./helpers/storage.cjs');
const { loadPage } = require('./helpers/page.cjs');

function setup(storage = createMemoryStorage()) {
  const store = createDiaryStore(storage);
  const app = { getStore: () => store, globalData: {} };
  const editor = loadPage('pages/editor/editor.js', app);
  return { store, editor, app, storage, date: formatDate(new Date()) };
}

test('编辑器保存真实输入，保存后清除未保存标记', () => {
  const { store, editor, date } = setup();
  editor.onLoad({ type: 'moment', date });
  editor.onContentInput({ detail: { value: '此刻，开始第一条记录。' } });
  assert.equal(editor.data.dirty, true);
  editor.onSave();
  editor.onUnload();
  assert.equal(store.listDay(date).moments[0].content, '此刻，开始第一条记录。');
  assert.equal(editor.data.dirty, false);
});

test('未保存的内容退出后不保留，不混入正式日记与统计', () => {
  const { store, editor, app, date } = setup();
  editor.onLoad({ type: 'diary', date });
  editor.onContentInput({ detail: { value: '写到一半，还想再想一想。' } });
  assert.equal(editor.data.dirty, true);
  editor.onUnload();
  assert.equal(store.listDay(date).diary, null);
  const reopened = loadPage('pages/editor/editor.js', app);
  reopened.onLoad({ type: 'diary', date });
  assert.equal(reopened.data.content, '');
  assert.equal(reopened.data.dirty, false);
  reopened.onUnload();
});

test('未保存修改会开启离开提示，丢弃后关闭提示并离开', () => {
  const store = createDiaryStore(createMemoryStorage());
  let alerts = 0;
  let cleared = 0;
  const editor = loadPage('pages/editor/editor.js', { getStore: () => store, globalData: {} }, {
    enableAlertBeforeUnload() { alerts += 1; },
    disableAlertBeforeUnload() { cleared += 1; },
    showModal(options) { options.success({ confirm: true, cancel: false }); }
  });
  const date = formatDate(new Date());
  editor.onLoad({ type: 'diary', date });
  editor.onContentInput({ detail: { value: '准备丢弃的内容' } });
  assert.equal(editor.data.dirty, true);
  assert.ok(alerts >= 1);
  editor.onDiscard();
  assert.ok(cleared >= 1);
  assert.equal(store.listDay(date).diary, null);
  editor.onUnload();
});

test('点击写日记时自动打开当天已有日记，保存后仍只有一篇', () => {
  const { store, editor, date } = setup();
  store.saveEntry({ type: 'diary', date, content: '已有正文' });
  editor.onLoad({ type: 'diary', date });
  assert.equal(editor.data.content, '已有正文');
  editor.onContentInput({ detail: { value: '修改后的正文' } });
  editor.onSave();
  assert.equal(store.getStats().diaryCount, 1);
  assert.equal(store.listDay(date).diary.content, '修改后的正文');
  editor.onUnload();
});

test('保存失败保留输入并显示错误，不能伪装成保存成功', () => {
  const { store, editor, storage, date } = setup();
  editor.onLoad({ type: 'moment', date });
  editor.onContentInput({ detail: { value: '这段文字不能丢' } });
  storage.set = () => { throw new Error('quota full'); };
  editor.onSave();
  assert.equal(editor.data.content, '这段文字不能丢');
  assert.ok(editor.data.error.includes('保存失败'));
  assert.equal(store.getStats().momentCount, 0);
  assert.equal(editor.data.saving, false);
  editor.onUnload();
});

test('较高的键盘弹出时，编辑区不能大于实际剩余窗口，收起后恢复', () => {
  const store = createDiaryStore(createMemoryStorage());
  let keyboardHandler;
  const editor = loadPage('pages/editor/editor.js', { getStore: () => store, globalData: {} }, {
    getWindowInfo: () => ({ windowHeight: 500 }),
    onKeyboardHeightChange(handler) { keyboardHandler = handler; }
  });
  editor.onLoad({ type: 'diary', date: formatDate(new Date()) });
  editor.onPlaceInput({ detail: { value: '上海市 黄浦区' } });
  keyboardHandler({ height: 340 });
  assert.equal(editor.data.viewportHeight, 160);
  assert.equal(editor.data.place, '上海市 黄浦区');
  keyboardHandler({ height: 650 });
  assert.equal(editor.data.viewportHeight, 0);
  keyboardHandler({ height: 0 });
  assert.equal(editor.data.viewportHeight, 500);
  assert.equal(editor.data.keyboardOpen, false);
  editor.onUnload();
});

test('未开启位置共享时不显示地点天气字段，今天的日记成功获取地点后可手动修改并保存', async () => {
  const store = createDiaryStore(createMemoryStorage());
  const app = { getStore: () => store, globalData: {}, getServerApi: () => ({ getWeather: async () => ({ place: '上海市 黄浦区', weather: '晴 20°C' }) }) };
  const date = formatDate(new Date());
  let located = 0;
  const off = loadPage('pages/editor/editor.js', app, {
    getStorageSync() { return ''; },
    getLocation() { located += 1; }
  });
  off.onLoad({ type: 'diary', date });
  assert.equal(off.data.showLocation, false);
  assert.equal(off.data.autoLocation, false);
  assert.equal(located, 0);
  off.onUnload();

  const editor = loadPage('pages/editor/editor.js', app, {
    getStorageSync(key) { return key === 'wanzi:v1:location-weather' ? true : ''; },
    getLocation(options) { located += 1; options.success({ latitude: 31.23, longitude: 121.47 }); }
  });
  editor.onLoad({ type: 'diary', date });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(located, 1);
  assert.equal(editor.data.showLocation, true);
  assert.equal(editor.data.place, '上海市 黄浦区');
  editor.onContentInput({ detail: { value: '带地点天气的日记' } });
  editor.onPlaceInput({ detail: { value: '上海市 浦东新区' } });
  editor.onWeatherInput({ detail: { value: '晴 20°C' } });
  editor.onSave();
  const saved = store.listDay(date).diary;
  assert.equal(saved.place, '上海市 浦东新区');
  assert.equal(saved.weather, '晴 20°C');
  editor.onUnload();
  const moment = loadPage('pages/editor/editor.js', { getStore: () => store, globalData: {} });
  moment.onLoad({ type: 'moment', date });
  assert.equal(moment.data.showLocation, false);
  moment.onUnload();
});

test('补记过去日期不显示地点天气也不请求定位', () => {
  const store = createDiaryStore(createMemoryStorage());
  let located = 0;
  const editor = loadPage('pages/editor/editor.js', { getStore: () => store, globalData: {} }, {
    getStorageSync() { return true; },
    getLocation() { located += 1; }
  });
  const past = formatDate(new Date(Date.now() - 86400000));
  editor.onLoad({ type: 'diary', date: past });
  assert.equal(editor.data.showLocation, false);
  assert.equal(editor.data.autoLocation, false);
  assert.equal(located, 0);
  editor.onUnload();
});

test('开启设置后今天的日记自动获取地点天气，失败时保持为空', async () => {
  const store = createDiaryStore(createMemoryStorage());
  const app = { getStore: () => store, globalData: {}, getServerApi: () => ({ getWeather: async () => ({ place: '上海市 黄浦区', weather: '晴 20°C' }) }) };
  let located = 0;
  const editor = loadPage('pages/editor/editor.js', app, {
    getStorageSync(key) { return key === 'wanzi:v1:location-weather' ? true : ''; },
    getLocation(options) { located += 1; options.success({ latitude: 31.23, longitude: 121.47 }); }
  });
  const date = formatDate(new Date());
  editor.onLoad({ type: 'diary', date });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(located, 1);
  assert.equal(editor.data.place, '上海市 黄浦区');
  assert.equal(editor.data.weather, '晴 20°C');
  assert.equal(editor.data.showLocation, true);
  assert.equal(editor.data.dirty, true);
  editor.onUnload();

  let failedLocation = 0;
  const failed = loadPage('pages/editor/editor.js', app, {
    getStorageSync(key) { return key === 'wanzi:v1:location-weather' ? true : ''; },
    getLocation(options) { failedLocation += 1; options.fail({ errMsg: 'getLocation:fail auth deny' }); }
  });
  failed.onLoad({ type: 'diary', date });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(failedLocation, 1);
  assert.equal(failed.data.place, '');
  assert.equal(failed.data.weather, '');
  assert.equal(failed.data.showLocation, false);
  failed.onUnload();
});

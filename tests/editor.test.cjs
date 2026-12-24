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

test('编辑器保存真实输入，退出生命周期不会把已保存内容重新变成草稿', () => {
  const { store, editor, date } = setup();
  editor.onLoad({ type: 'moment', date });
  editor.onContentInput({ detail: { value: '此刻，开始第一条记录。' } });
  editor.onSave();
  editor.onUnload();
  assert.equal(store.listDay(date).moments[0].content, '此刻，开始第一条记录。');
  assert.equal(store.getDraft(`moment:new:${date}`), null);
});

test('未保存的内容退出后恢复为草稿，不混入正式日记与统计', () => {
  const { store, editor, app, date } = setup();
  editor.onLoad({ type: 'diary', date });
  editor.onContentInput({ detail: { value: '写到一半，还想再想一想。' } });
  editor.onHide();
  editor.onUnload();
  assert.equal(store.listDay(date).diary, null);
  const reopened = loadPage('pages/editor/editor.js', app);
  reopened.onLoad({ type: 'diary', date });
  assert.equal(reopened.data.content, '写到一半，还想再想一想。');
  assert.equal(reopened.data.draftRestored, true);
  reopened.onUnload();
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
  editor.onTitleInput({ detail: { value: '正在编辑的标题' } });
  keyboardHandler({ height: 340 });
  assert.equal(editor.data.viewportHeight, 160);
  assert.equal(editor.data.title, '正在编辑的标题');
  keyboardHandler({ height: 650 });
  assert.equal(editor.data.viewportHeight, 0);
  keyboardHandler({ height: 0 });
  assert.equal(editor.data.viewportHeight, 500);
  assert.equal(editor.data.keyboardOpen, false);
  editor.onUnload();
});

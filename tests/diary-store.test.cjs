const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDiaryStore, DiaryError } = require('../miniprogram/lib/diary-store');
const { createMemoryStorage } = require('./helpers/storage.cjs');

function setup(storage = createMemoryStorage()) {
  let sequence = 0;
  let currentTime = '2026-12-23T09:30:00.000Z';
  const options = { now: () => new Date(currentTime), createId: () => `moment-test-${++sequence}` };
  return {
    storage,
    options,
    store: createDiaryStore(storage, options),
    setTime(value) { currentTime = value; }
  };
}

test('日记保存后重建服务仍能读取，且同一天不能创建第二篇', () => {
  const { store, storage, options } = setup();
  const saved = store.saveEntry({ type: 'diary', date: '2026-12-23', title: '给自己的一页', content: '今天开始记录。', mood: 'calm' });
  assert.equal(saved.id, 'diary:2026-12-23');
  assert.equal(saved.revision, 1);
  assert.equal(createDiaryStore(storage, options).listDay('2026-12-23').diary.content, '今天开始记录。');
  assert.throws(() => store.saveEntry({ type: 'diary', date: '2026-12-23', content: '另一篇' }), { code: 'CONFLICT' });
  assert.equal(store.getStats().diaryCount, 1);
});

test('没有日记时可以保存多个 Moment，且各自可独立编辑与删除', () => {
  const { store, setTime } = setup();
  const first = store.saveEntry({ type: 'moment', date: '2026-12-23', content: '窗外有阳光。' });
  setTime('2026-12-23T10:00:00.000Z');
  const second = store.saveEntry({ type: 'moment', date: '2026-12-23', content: '想起一个朋友。' });
  assert.equal(store.listDay('2026-12-23').diary, null);
  assert.deepEqual(store.listDay('2026-12-23').moments.map(entry => entry.content), ['窗外有阳光。', '想起一个朋友。']);
  store.saveEntry({ ...first, content: '窗外的阳光很好。' });
  store.deleteEntry(second.id, second.revision);
  assert.deepEqual(store.listDay('2026-12-23').moments.map(entry => entry.content), ['窗外的阳光很好。']);
});

test('编辑保持创建时间，不允许旧版本覆盖或删除新版本', () => {
  const { store, setTime } = setup();
  const entry = store.saveEntry({ type: 'diary', date: '2026-12-23', content: '最初' });
  setTime('2026-12-23T10:00:00.000Z');
  const updated = store.saveEntry({ ...entry, content: '后来补充' });
  assert.equal(updated.createdAt, '2026-12-23T09:30:00.000Z');
  assert.equal(updated.updatedAt, '2026-12-23T10:00:00.000Z');
  assert.equal(updated.revision, 2);
  assert.throws(() => store.saveEntry({ ...entry, content: '过时编辑' }), { code: 'CONFLICT' });
  assert.throws(() => store.deleteEntry(entry.id, 1), { code: 'CONFLICT' });
  assert.equal(store.getEntry(entry.id).content, '后来补充');
});

test('不同存储沙箱互相不可读写，空沙箱不会加载其他用户记录', () => {
  const first = setup();
  const second = setup();
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '私人的记录' });
  assert.deepEqual(second.store.listDay('2026-12-23'), { diary: null, moments: [] });
  second.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '另一个人的记录' });
  assert.equal(first.store.listDay('2026-12-23').diary.content, '私人的记录');
});

test('拒绝空白、超长、非法日期和未来日期，允许换行与 emoji', () => {
  const { store } = setup();
  assert.throws(() => store.saveEntry({ type: 'diary', date: '2026-12-23', content: ' \n ' }), { code: 'EMPTY_CONTENT' });
  assert.throws(() => store.saveEntry({ type: 'moment', date: '2026-12-23', content: '字'.repeat(1001) }), { code: 'TOO_LONG' });
  assert.throws(() => store.saveEntry({ type: 'diary', date: '2026-02-30', content: '不应保存' }), { code: 'INVALID_DATE' });
  assert.throws(() => store.saveEntry({ type: 'diary', date: '2026-12-24', content: '未来' }), { code: 'FUTURE_DATE' });
  assert.equal(store.saveEntry({ type: 'moment', date: '2026-12-23', content: '今天\n开心🙂' }).content, '今天\n开心🙂');
});

test('只派生真实记录的日历和统计', () => {
  const { store, setTime } = setup();
  setTime('2026-12-22T09:30:00.000Z');
  store.saveEntry({ type: 'diary', date: '2026-12-22', content: '两字' });
  store.saveEntry({ type: 'moment', date: '2026-12-22', content: '一' });
  setTime('2026-12-23T09:30:00.000Z');
  store.saveEntry({ type: 'moment', date: '2026-12-23', content: '三 个字🙂' });
  assert.deepEqual(store.listMonth('2026-12'), [
    { date: '2026-12-22', hasDiary: true, momentCount: 1, wordCount: 3 },
    { date: '2026-12-23', hasDiary: false, momentCount: 1, wordCount: 4 }
  ]);
  assert.deepEqual(store.getStats(), { diaryCount: 1, momentCount: 2, dayCount: 2, wordCount: 7, streakDays: 2 });
});

test('存储写入失败时不报告成功，也不覆盖已有记录', () => {
  const { store, storage } = setup();
  const original = store.saveEntry({ type: 'diary', date: '2026-12-23', content: '已有记录' });
  storage.set = () => { throw new Error('storage limit exceeded'); };
  assert.throws(() => store.saveEntry({ ...original, content: '没写进去' }), { code: 'STORAGE_FULL' });
  assert.equal(store.getEntry(original.id).content, '已有记录');
});

test('只能新增今天和昨天的记录，更早日期不能新增但已有记录可以修改和删除', () => {
  const { store } = setup();
  assert.equal(store.saveEntry({ type: 'diary', date: '2026-12-22', content: '补记昨天' }).date, '2026-12-22');
  assert.equal(store.saveEntry({ type: 'moment', date: '2026-12-22', content: '昨天的片段' }).date, '2026-12-22');
  assert.equal(store.listDay('2026-12-22').moments[0].content, '昨天的片段');
  assert.throws(() => store.saveEntry({ type: 'diary', date: '2026-12-21', content: '补记前天' }), { code: 'PAST_DATE' });
  assert.deepEqual(store.importBackup(JSON.stringify({ format: 'wanzi-diary', version: 1, entries: [{ type: 'diary', date: '2026-12-20', id: 'diary:2026-12-20', content: '历史记录', revision: 1, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' }] })), { imported: 1, skipped: 0 });
  const historical = store.getEntry('diary:2026-12-20');
  assert.equal(store.saveEntry({ ...historical, content: '过去记录可以修改' }).revision, 2);
  const updated = store.getEntry('diary:2026-12-20');
  store.deleteEntry(updated.id, updated.revision);
  assert.equal(store.getEntry('diary:2026-12-20'), null);
});

test('导出与恢复可在空沙箱往返，恢复不会覆盖已有记录', () => {
  const first = setup();
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '备份中的日记' });
  first.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '备份中的片段' });
  const text = first.store.exportBackup();
  const second = setup();
  second.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '现有日记优先' });
  assert.deepEqual(second.store.importBackup(text), { imported: 1, skipped: 1 });
  assert.equal(second.store.listDay('2026-12-23').diary.content, '现有日记优先');
  assert.equal(second.store.listDay('2026-12-23').moments[0].content, '备份中的片段');
  assert.deepEqual(second.store.importBackup(text), { imported: 0, skipped: 2 });
});

test('损坏或伪装的备份在写入任何记录前被拒绝', () => {
  const { store } = setup();
  assert.throws(() => store.importBackup('{'), { code: 'INVALID_BACKUP' });
  assert.throws(() => store.importBackup(JSON.stringify({ format: 'other-app', version: 1, entries: [] })), { code: 'INVALID_BACKUP' });
  assert.throws(() => store.importBackup(JSON.stringify({ format: 'wanzi-diary', version: 1, entries: [{ type: 'diary', date: '2026-12-23', id: '../other', content: '非法', revision: 1 }] })), { code: 'INVALID_BACKUP' });
  assert.equal(store.getStats().dayCount, 0);
});

test('手机日期或时区回退不会把已经保存的记录判定为损坏', () => {
  const { store, setTime } = setup();
  const entry = store.saveEntry({ type: 'diary', date: '2026-12-23', content: '在原来时区写下的记录' });
  setTime('2026-12-22T09:30:00.000Z');
  assert.equal(store.getEntry(entry.id).content, '在原来时区写下的记录');
  assert.equal(store.saveEntry({ ...entry, content: '仍然可以继续编辑' }).revision, 2);
});

test('恢复合法历史备份不因当前手机日期较早而失败', () => {
  const source = setup();
  source.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '跨时区的片段' });
  const target = setup();
  target.setTime('2026-12-22T09:30:00.000Z');
  assert.deepEqual(target.store.importBackup(source.store.exportBackup()), { imported: 1, skipped: 0 });
  assert.equal(target.store.listDay('2026-12-23').moments[0].content, '跨时区的片段');
});

test('日记一万字边界可保存，超过边界拒绝且不影响原记录', () => {
  const { store } = setup();
  const content = '记'.repeat(9999) + '🙂';
  const entry = store.saveEntry({ type: 'diary', date: '2026-12-23', content });
  assert.equal(Array.from(store.getEntry(entry.id).content).length, 10000);
  assert.throws(() => store.saveEntry({ ...entry, content: content + '多' }), { code: 'TOO_LONG' });
  assert.equal(store.getEntry(entry.id).content, content);
});

test('恢复过程遇到写入失败时回滚本次新增，保留原有数据', () => {
  const first = setup();
  first.setTime('2026-12-21T09:30:00.000Z');
  first.store.saveEntry({ type: 'diary', date: '2026-12-21', content: '第一条' });
  first.setTime('2026-12-22T09:30:00.000Z');
  first.store.saveEntry({ type: 'diary', date: '2026-12-22', content: '第二条' });
  const second = setup();
  second.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '原有记录' });
  const originalSet = second.storage.set;
  let writes = 0;
  second.storage.set = (key, value) => {
    if (++writes === 2) throw new Error('storage limit exceeded');
    originalSet(key, value);
  };
  assert.throws(() => second.store.importBackup(first.store.exportBackup()), DiaryError);
  assert.equal(second.store.getStats().diaryCount, 1);
  assert.equal(second.store.listDay('2026-12-23').diary.content, '原有记录');
});

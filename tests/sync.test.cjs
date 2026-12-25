const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createSyncService } = require('../miniprogram/lib/sync-service');
const { createMemoryStorage } = require('./helpers/storage.cjs');
const { createMediaFixture } = require('./helpers/media.cjs');

function createServer() {
  const entries = new Map();
  const mutations = new Map();
  const media = new Map();
  let sequence = 0;
  let online = true;
  let userId = 'user-one';
  let loseResponse = false;
  let beforeResponse;
  function check() { if (!online) throw new Error('网络不可用'); }
  function remote(record, revision, deleted = false) {
    return { id: record.id, revision, sequence: ++sequence, deleted, entry: deleted ? null : { ...record, revision } };
  }
  return {
    entries,
    mutations,
    media,
    setOnline(value) { online = value; },
    setUser(value) { userId = value; },
    loseNextResponse() { loseResponse = true; },
    onResponse(callback) { beforeResponse = callback; },
    change(record, deleted = false) {
      const previous = entries.get(record.id);
      const current = remote(record, previous ? previous.revision + 1 : 1, deleted);
      entries.set(record.id, current);
      return structuredClone(current);
    },
    api: {
      isConfigured: () => true,
      async authenticate() { check(); return { userId }; },
      async pull(cursor) {
        check();
        const changes = [...entries.values()].filter(entry => entry.sequence > cursor).sort((first, second) => first.sequence - second.sequence);
        const page = changes.slice(0, 2);
        return { entries: structuredClone(page), cursor: page.length ? page[page.length - 1].sequence : sequence, hasMore: changes.length > page.length };
      },
      async uploadMedia(id, bytes, mime) {
        check();
        if (!media.has(id)) media.set(id, { bytes: Buffer.from(bytes), mime });
        return { id, width: 120, height: 80 };
      },
      async push(operation) {
        check();
        if (mutations.has(operation.mutationId)) return structuredClone(mutations.get(operation.mutationId));
        if (operation.entry && operation.entry.attachments && operation.entry.attachments.some(item => !media.has(item.id))) {
          throw Object.assign(new Error('图片尚未上传'), { code: 'MEDIA_MISSING' });
        }
        const existing = entries.get(operation.entryId);
        if ((existing ? existing.revision : 0) !== operation.baseRevision) {
          throw Object.assign(new Error('记录发生冲突'), { code: 'CONFLICT', current: structuredClone(existing) });
        }
        const record = operation.entry || existing.entry || { id: operation.entryId };
        const current = remote({ ...record, id: operation.entryId }, operation.baseRevision + 1, operation.deleted);
        entries.set(operation.entryId, current);
        const response = { current };
        mutations.set(operation.mutationId, response);
        if (beforeResponse) { const callback = beforeResponse; beforeResponse = null; await callback(); }
        if (loseResponse) { loseResponse = false; throw new Error('服务器已接收，但响应丢失'); }
        return structuredClone(response);
      }
    }
  };
}

let deviceSequence = 0;

function device(server, storage = createMemoryStorage(), options = {}) {
  const deviceId = ++deviceSequence;
  let sequence = 0;
  const store = createDiaryStore(storage, { now: () => new Date(2026, 11, 23, 12, 0, 0), createId: () => `moment-device-${++sequence}` });
  const sync = createSyncService({ storage, store, api: server.api, createId: () => `operation-device-${deviceId}-${++sequence}`, now: () => new Date(2026, 11, 23, 12, 0, 0), ...options });
  return { storage, store, sync };
}

test('默认云端保存，无需手动开启即可上传日记与片段并在另一设备取回', async () => {
  const server = createServer();
  const first = device(server);
  assert.equal(first.sync.status().mode, 'cloud');
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '一天一篇日记🙂' });
  first.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '此刻的一点想法' });
  await first.sync.sync();
  assert.equal(server.entries.size, 2);
  assert.equal(first.sync.status().pending, 0);
  const second = device(server);
  await second.sync.sync();
  assert.equal(second.store.listDay('2026-12-23').diary.content, '一天一篇日记🙂');
  assert.equal(second.store.listDay('2026-12-23').moments[0].content, '此刻的一点想法');
});

test('明确选择本地后不登录或上传，重启仍保持本地，改回云端后同步', async () => {
  const server = createServer();
  const first = device(server);
  first.sync.disable();
  server.setOnline(false);
  first.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '明确只保存在本机' });
  const restarted = device(server, first.storage);
  await restarted.sync.sync();
  assert.equal(restarted.sync.status().mode, 'local');
  assert.equal(restarted.sync.status().error, '');
  assert.equal(server.entries.size, 0);
  server.setOnline(true);
  await restarted.sync.enable();
  assert.equal(server.entries.size, 1);
});

test('升级保留已有本地选择，已有云端选择也不被覆盖', async () => {
  for (const mode of ['local', 'cloud']) {
    const server = createServer();
    const storage = createMemoryStorage({ 'wanzi:v1:sync:settings': { mode, cursor: 0, userId: '', lastSyncedAt: '' } });
    assert.equal(device(server, storage).sync.status().mode, mode);
  }
});

test('默认云端在断网时保留缓存和待上传状态，重建后直接重试成功', async () => {
  const server = createServer();
  server.setOnline(false);
  const first = device(server);
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '联网后要存入云端' });
  await first.sync.sync();
  assert.equal(first.sync.status().mode, 'cloud');
  assert.equal(first.sync.status().pending, 1);
  assert.ok(first.sync.status().error);
  assert.equal(first.sync.status().lastSyncedAt, '');
  server.setOnline(true);
  const restarted = device(server, first.storage);
  await restarted.sync.sync();
  assert.equal(restarted.sync.status().pending, 0);
  assert.equal(server.entries.get('diary:2026-12-23').entry.content, '联网后要存入云端');
});

test('默认云端尚未配置服务时只保留缓存，不尝试认证或伪装上传成功', async () => {
  const server = createServer();
  let authentications = 0;
  server.api.isConfigured = () => false;
  server.api.authenticate = async () => { authentications += 1; return { userId: 'user-one' }; };
  const first = device(server);
  first.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '服务未配置也不能丢失' });
  await first.sync.sync();
  assert.equal(authentications, 0);
  assert.equal(server.entries.size, 0);
  assert.equal(first.sync.status().mode, 'cloud');
  assert.equal(first.sync.status().pending, 1);
  assert.equal(first.sync.status().errorCode, 'NOT_CONFIGURED');
});

test('断网保存和删除在重建服务后仍能补同步，删除不会从旧设备复活', async () => {
  const server = createServer();
  const first = device(server);
  const entry = first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '原文' });
  await first.sync.enable();
  const second = device(server);
  await second.sync.enable();
  server.setOnline(false);
  first.store.deleteEntry(entry.id, first.store.getEntry(entry.id).revision);
  await first.sync.sync();
  assert.equal(first.sync.status().pending, 1);
  const restarted = device(server, first.storage);
  server.setOnline(true);
  await restarted.sync.sync();
  await second.sync.sync();
  assert.equal(second.store.getEntry(entry.id), null);
  assert.equal(server.entries.get(entry.id).deleted, true);
});

test('两个设备修改同一天日记保留本机内容并显示冲突，用户可选择云端版本', async () => {
  const server = createServer();
  const first = device(server);
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '最初' });
  await first.sync.enable();
  const second = device(server);
  await second.sync.enable();
  first.store.saveEntry({ ...first.store.listDay('2026-12-23').diary, content: '设备一的新内容' });
  second.store.saveEntry({ ...second.store.listDay('2026-12-23').diary, content: '设备二的想法' });
  await first.sync.sync();
  await second.sync.sync();
  assert.equal(second.store.listDay('2026-12-23').diary.content, '设备二的想法');
  assert.equal(second.sync.status().conflicts, 1);
  assert.equal(second.sync.conflicts()[0].remote.entry.content, '设备一的新内容');
  await second.sync.resolveConflict('diary:2026-12-23', 'remote');
  assert.equal(second.store.listDay('2026-12-23').diary.content, '设备一的新内容');
  assert.equal(second.sync.status().conflicts, 0);
});

test('首次开启遇到同日不同日记时不覆盖，选择本机版本后按云端最新版本提交', async () => {
  const server = createServer();
  const first = device(server);
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '云端已有内容' });
  await first.sync.enable();
  const second = device(server);
  second.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '本机独立记录' });
  await second.sync.enable();
  assert.equal(second.sync.status().conflicts, 1);
  await second.sync.resolveConflict('diary:2026-12-23', 'local');
  assert.equal(server.entries.get('diary:2026-12-23').entry.content, '本机独立记录');
  assert.equal(server.entries.get('diary:2026-12-23').revision, 2);
});

test('响应丢失后重试同一个操作，不重复新增 Moment', async () => {
  const server = createServer();
  const first = device(server);
  await first.sync.enable();
  first.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '只应该有一条' });
  server.loseNextResponse();
  await first.sync.sync();
  const restarted = device(server, first.storage);
  await restarted.sync.sync();
  assert.equal(server.entries.size, 1);
  assert.equal(server.mutations.size, 1);
  assert.equal(restarted.sync.status().pending, 0);
});

test('上传期间继续编辑，不会被旧响应覆盖；下一轮上传最新内容', async () => {
  const server = createServer();
  const first = device(server);
  await first.sync.enable();
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '第一次提交' });
  server.onResponse(() => first.store.saveEntry({ ...first.store.listDay('2026-12-23').diary, content: '上传时继续写的内容' }));
  await first.sync.sync();
  assert.equal(first.store.listDay('2026-12-23').diary.content, '上传时继续写的内容');
  await first.sync.sync();
  assert.equal(server.entries.get('diary:2026-12-23').entry.content, '上传时继续写的内容');
});

test('关闭后停止网络调用，记录和云端副本均保留；重新开启合并离线改动', async () => {
  const server = createServer();
  const first = device(server);
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '已同步' });
  await first.sync.enable();
  first.sync.disable();
  first.store.saveEntry({ ...first.store.listDay('2026-12-23').diary, content: '仅本地修改' });
  await first.sync.sync();
  assert.equal(server.entries.get('diary:2026-12-23').entry.content, '已同步');
  await first.sync.enable();
  assert.equal(server.entries.get('diary:2026-12-23').entry.content, '仅本地修改');
});

test('身份变化会阻止上传，原账号本机数据不会泄露给其他账号', async () => {
  const server = createServer();
  const first = device(server);
  await first.sync.enable();
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '私密内容' });
  server.setUser('another-user');
  await first.sync.sync();
  assert.equal(server.entries.size, 0);
  assert.equal(first.sync.status().errorCode, 'ACCOUNT_CHANGED');
});

test('拉取更新会使旧编辑版本失效，旧版本保存被拒绝', async () => {
  const server = createServer();
  const first = device(server);
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '原内容' });
  await first.sync.enable();
  const old = first.store.listDay('2026-12-23').diary;
  server.change({ ...old, content: '另一台设备修改' });
  await first.sync.sync();
  assert.throws(() => first.store.saveEntry({ ...old, content: '旧页面输入' }), { code: 'CONFLICT' });
  assert.equal(server.entries.size, 1);
});

test('拉取时本机写入失败不推进游标，重试后能取回完整记录', async () => {
  const server = createServer();
  const first = device(server);
  await first.sync.enable();
  server.change({ id: 'diary:2026-12-23', type: 'diary', date: '2026-12-23', content: '不能漏掉', title: '', mood: '', createdAt: '2026-12-23T00:00:00.000Z', updatedAt: '2026-12-23T00:00:00.000Z' });
  const original = first.storage.set;
  first.storage.set = (key, value) => { if (key.startsWith('wanzi:v1:record:')) throw new Error('quota full'); original(key, value); };
  await first.sync.sync();
  first.storage.set = original;
  await first.sync.sync();
  assert.equal(first.store.listDay('2026-12-23').diary.content, '不能漏掉');
});

test('用户编辑期间暂停应用云端更新，退出编辑页后再取回', async () => {
  const server = createServer();
  let editing = false;
  const first = device(server, undefined, { isEditing: () => editing });
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '原文' });
  await first.sync.enable();
  const saved = first.store.listDay('2026-12-23').diary;
  server.change({ ...saved, content: '远端新版本' });
  editing = true;
  await first.sync.sync();
  assert.equal(first.store.listDay('2026-12-23').diary.content, '原文');
  assert.equal(first.sync.status().errorCode, 'EDITOR_BUSY');
  editing = false;
  await first.sync.sync();
  assert.equal(first.store.listDay('2026-12-23').diary.content, '远端新版本');
});

test('冲突选择弹窗打开后远端再次变化，不会接受未经用户核对的新版本', async () => {
  const server = createServer();
  const first = device(server);
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '本机原文' });
  await first.sync.enable();
  first.store.saveEntry({ ...first.store.listDay('2026-12-23').diary, content: '本机修改' });
  const original = server.entries.get('diary:2026-12-23').entry;
  server.change({ ...original, content: '远端修改' });
  await first.sync.sync();
  const revision = first.sync.conflicts()[0].remote.revision;
  server.change({ ...original, content: '远端又改了' });
  await first.sync.sync();
  await assert.rejects(first.sync.resolveConflict(original.id, 'remote', revision), { code: 'CONFLICT_CHANGED' });
  assert.equal(first.store.listDay('2026-12-23').diary.content, '本机修改');
});

test('上传在途时关闭同步，不继续发请求；重新开启后可确认已接受的操作', async () => {
  const server = createServer();
  const first = device(server);
  await first.sync.enable();
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '提交中的内容' });
  first.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '下一条暂不上传' });
  server.onResponse(() => first.sync.disable());
  await first.sync.sync();
  assert.equal(first.sync.status().mode, 'local');
  assert.equal(server.entries.size, 1);
  await first.sync.enable();
  assert.equal(server.entries.size, 2);
  assert.equal(first.sync.status().pending, 0);
});

test('升级前本机已有记录且没有存储设置时保持仅本地，不自动上传', async () => {
  const server = createServer();
  const storage = createMemoryStorage();
  createDiaryStore(storage, { now: () => new Date(2026, 11, 23, 12, 0, 0) }).saveEntry({ type: 'diary', date: '2026-12-23', content: '升级前只在本机的记录' });
  const legacy = device(server, storage);
  assert.equal(legacy.sync.status().mode, 'local');
  await legacy.sync.sync();
  assert.equal(server.entries.size, 0);
  await legacy.sync.enable();
  assert.equal(server.entries.size, 1);
});

test('小程序地点和天气随日记同步到云端并在另一设备取回', async () => {
  const server = createServer();
  const first = device(server);
  first.store.saveEntry({ type: 'diary', date: '2026-12-23', content: '带地点天气的日记', place: '上海市 黄浦区', weather: '晴 20°C' });
  await first.sync.sync();
  assert.equal(server.entries.get('diary:2026-12-23').entry.place, '上海市 黄浦区');
  assert.equal(server.entries.get('diary:2026-12-23').entry.weather, '晴 20°C');
  const second = device(server);
  await second.sync.sync();
  assert.equal(second.store.listDay('2026-12-23').diary.place, '上海市 黄浦区');
  assert.equal(second.store.listDay('2026-12-23').diary.weather, '晴 20°C');
});

test('照片先上传再提交记录，离线保存与图片在联网后一起同步', async () => {
  const server = createServer();
  server.setOnline(false);
  const directory = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'wanzi-sync-media-'));
  const storage = createMemoryStorage();
  const fixture = createMediaFixture(directory, storage, { api: { uploadMedia: server.api.uploadMedia } });
  const attachment = await fixture.media.addFromTemp({ tempFilePath: require('./helpers/media.cjs').tempImage(directory), width: 120, height: 80 }, 9);
  const first = device(server, storage, { media: fixture.media });
  first.store.saveEntry({ type: 'moment', date: '2026-12-23', content: '', attachments: [attachment] });
  await first.sync.sync();
  assert.equal(first.sync.status().pending, 1);
  assert.equal(server.entries.size, 0);
  server.setOnline(true);
  await first.sync.sync();
  assert.equal(first.sync.status().pending, 0);
  assert.equal(server.media.size, 1);
  assert.deepEqual(server.entries.get('moment-device-' + server.entries.size).entry.attachments, [attachment]);
  const secondStorage = createMemoryStorage();
  const second = device(server, secondStorage);
  await second.sync.sync();
  const synced = second.store.listDay('2026-12-23').moments[0];
  assert.deepEqual(synced.attachments, [attachment]);
  assert.equal(synced.content, '');
  require('node:fs').rmSync(directory, { recursive: true, force: true });
});

test('纯图片记录可保存，删除图片后空正文记录被拒绝', () => {
  const storage = createMemoryStorage();
  const store = createDiaryStore(storage, { now: () => new Date(2026, 11, 23, 12, 0, 0) });
  const attachment = { id: 'photo-1234567890abcdef', width: 120, height: 80 };
  const saved = store.saveEntry({ type: 'diary', date: '2026-12-23', content: '', attachments: [attachment] });
  assert.equal(saved.content, '');
  assert.deepEqual(saved.attachments, [attachment]);
  assert.throws(() => store.saveEntry({ type: 'diary', date: '2026-12-23', content: '', attachments: [], revision: 1 }), /内容或添加图片/);
  assert.throws(() => store.saveEntry({ type: 'diary', date: '2026-12-23', content: 'x', attachments: Array.from({ length: 10 }, (_, index) => ({ id: 'photo-' + String(index).padStart(16, '0'), width: 1, height: 1 })), revision: 1 }), /最多添加 9 张/);
});

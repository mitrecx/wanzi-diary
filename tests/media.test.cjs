const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createDiaryStore } = require('../miniprogram/lib/diary-store');
const { createMediaStore } = require('../miniprogram/lib/media-store');
const { exportArchive, importArchive } = require('../miniprogram/lib/backup');
const { zip, unzip, utf8Encode, utf8Decode } = require('../miniprogram/lib/zip');
const { createMemoryStorage } = require('./helpers/storage.cjs');
const { loadPage } = require('./helpers/page.cjs');
const { formatDate } = require('../miniprogram/lib/calendar');
const { createMediaFixture, tempImage, JPEG } = require('./helpers/media.cjs');

test('ZIP 读写支持中文名与二进制文件，并校验损坏数据', () => {
  const files = { '备份/说明.txt': utf8Encode('中文内容🙂'), 'images/photo-1234567890abcdef': new Uint8Array([0, 1, 2, 255]) };
  const packed = zip(files);
  const unpacked = unzip(packed);
  assert.equal(utf8Decode(unpacked['备份/说明.txt']), '中文内容🙂');
  assert.deepEqual(Array.from(unpacked['images/photo-1234567890abcdef']), [0, 1, 2, 255]);
  packed[packed.length - 30] ^= 0xFF;
  assert.throws(() => unzip(packed));
});

test('本机图片持久保存，上传成功后才标记，失败可重试', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-media-store-'));
  const storage = createMemoryStorage();
  let fail = true;
  const fixture = createMediaFixture(directory, storage, { api: {
    async uploadMedia(id, bytes, mime) {
      if (fail) throw Object.assign(new Error('离线'), { code: 'NETWORK' });
      return fixture.api.uploadMedia.call(null, id, bytes, mime);
    }
  } });
  // Replace the underlying API reference through a fresh store for controlled failures.
  const platform = fixture.platform;
  const calls = [];
  const api = {
    async uploadMedia(id, bytes, mime) {
      if (fail) throw Object.assign(new Error('离线'), { code: 'NETWORK' });
      calls.push({ id, bytes: Buffer.from(bytes), mime });
      return { id, width: 120, height: 80 };
    },
    async downloadMedia() { return null; }
  };
  const media = createMediaStore({ platform, storage, api, root: path.join(directory, 'media') });
  const attachment = await media.addFromTemp({ tempFilePath: tempImage(directory), width: 120, height: 80 }, 9);
  assert.match(attachment.id, /^[a-zA-Z0-9_-]{16,80}$/);
  const reopened = createMediaStore({ platform, storage, api, root: path.join(directory, 'media') });
  assert.ok(reopened.localPath(attachment.id, 'thumb'));
  await assert.rejects(reopened.ensureUploaded([attachment]), { code: 'NETWORK' });
  assert.equal(calls.length, 0);
  fail = false;
  await reopened.ensureUploaded([attachment]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mime, 'image/jpeg');
  assert.deepEqual(calls[0].bytes, JPEG);
  await reopened.ensureUploaded([attachment]);
  assert.equal(calls.length, 1);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('云端图片按缩略图下载缓存，缺图备份在写入记录前整体拒绝', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-media-archive-'));
  const storage = createMemoryStorage();
  const fixture = createMediaFixture(directory, storage);
  const store = createDiaryStore(storage, { now: () => new Date(2026, 11, 23, 12, 0, 0) });
  const id = 'photo-1234567890abcdef';
  const attachment = { id, width: 120, height: 80 };
  const changed = await fixture.media.ensureDisplay([attachment], 'thumb');
  assert.equal(changed, true);
  assert.equal(fixture.calls.downloads[0].variant, 'thumb');
  assert.ok(fixture.media.localPath(id, 'thumb'));
  const cached = await fixture.media.ensureDisplay([attachment], 'thumb');
  assert.equal(cached, false);
  assert.equal(fixture.calls.downloads.length, 1);

  store.saveEntry({ type: 'diary', date: '2026-12-23', content: '', attachments: [attachment] });
  const manifest = store.exportBackup();
  const missing = zip({ 'backup.json': utf8Encode(manifest) });
  const targetStorage = createMemoryStorage();
  const target = createDiaryStore(targetStorage);
  const targetFixture = createMediaFixture(directory, targetStorage);
  assert.throws(() => importArchive(missing, target, targetFixture.media), { code: 'INVALID_BACKUP' });
  assert.equal(target.listEntries().length, 0);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('首页与日历展示已保存图片的本机路径', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-media-display-'));
  const storage = createMemoryStorage();
  const fixture = createMediaFixture(directory, storage);
  const store = createDiaryStore(storage);
  const attachment = await fixture.media.addFromTemp({ tempFilePath: tempImage(directory), width: 120, height: 80 }, 9);
  const date = formatDate(new Date());
  store.saveEntry({ type: 'moment', date, content: '带图片段', attachments: [attachment] });
  const app = { getStore: () => store, getMedia: () => fixture.media, globalData: {} };
  const home = loadPage('pages/home/home.js', app);
  home.onLoad();
  home.onShow();
  assert.ok(home.data.moments[0].photos[0].src);
  const calendar = loadPage('pages/calendar/calendar.js', app);
  calendar.onLoad();
  calendar.onShow();
  assert.ok(calendar.data.moments[0].photos[0].src);
  fs.rmSync(directory, { recursive: true, force: true });
});

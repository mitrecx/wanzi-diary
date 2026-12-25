import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { exportArchive, importArchive } from '../src/backup';
import { normalize } from '../src/domain';
import { MediaStore } from '../src/media';
import { IndexedRepository } from '../src/repository';
import { DiaryStore, SyncEngine } from '../src/store';

const mediaId = () => `photo-${crypto.randomUUID()}`;
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const input = (content = '') => ({ type: 'moment', date: '2026-12-23', title: '', content, mood: '' });
const setup = (name = crypto.randomUUID(), scope = 'server|alice') => {
  const repository = new IndexedRepository(scope, name);
  const uploads = [];
  const api = {
    async uploadMedia(id, blob) { uploads.push({ id, blob }); return { id, width: 120, height: 80 }; },
    async mediaBlob() { return new Blob([jpeg], { type: 'image/jpeg' }); }
  };
  return { repository, store: new DiaryStore(repository, () => new Date(2026, 11, 23, 12, 0, 0)), media: new MediaStore(repository, api), uploads, name, scope };
};

describe('图片附件与媒体存储', () => {
  it('纯图片记录可以保存，附件顺序和数量限制与图片标识都会被校验', async () => {
    const { store, repository } = setup();
    const attachments = [{ id: mediaId(), width: 120, height: 80 }, { id: mediaId(), width: 120, height: 80 }];
    await store.save({ ...input(''), attachments }, 'moment-photo', 0);
    const saved = (await repository.read()).items['moment-photo'].current;
    expect(saved.content).toBe(''); expect(saved.attachments).toEqual(attachments);
    expect(() => normalize({ ...input(''), attachments: Array.from({ length: 10 }, () => ({ id: mediaId(), width: 1, height: 1 })) })).toThrow('9 张');
    expect(() => normalize({ ...input(''), attachments: [{ id: '../bad', width: 1, height: 1 }] })).toThrow('图片信息');
    await expect(store.save({ ...input(''), attachments: [] }, 'moment-empty', 0)).rejects.toMatchObject({ code: 'EMPTY_CONTENT' });
  });
  it('本地图片上传成功后才标记，重试不重复上传，退出会清理本账号图片', async () => {
    const { repository, media, uploads } = setup();
    const id = mediaId();
    await media.importBlob(id, new Blob([jpeg], { type: 'image/jpeg' }));
    await media.ensureUploaded([{ id, width: 120, height: 80 }]);
    await media.ensureUploaded([{ id, width: 120, height: 80 }]);
    expect(uploads).toHaveLength(1);
    expect(await repository.getMedia(`${id}:main`)).toMatchObject({ uploaded: true });
    await repository.clear();
    expect(await repository.getMedia(`${id}:main`)).toBeNull();
  });
  it('含图片备份打包保存并恢复图片字节，缺图备份不会导入记录', async () => {
    const source = setup();
    const attachment = { id: mediaId(), width: 120, height: 80 };
    await source.media.importBlob(attachment.id, new Blob([jpeg], { type: 'image/jpeg' }));
    await source.store.save({ ...input('带图片片段'), attachments: [attachment] }, 'moment-archive', 0);
    const archive = await exportArchive(source.store, source.media);
    const target = setup();
    expect(await importArchive(archive, target.store, target.media)).toEqual({ imported: 1, skipped: 0 });
    const restored = (await target.repository.read()).items['moment-archive'].current;
    expect(restored.attachments).toEqual([attachment]);
    expect(new Uint8Array(await (await target.media.mainBlob(attachment.id)).arrayBuffer())).toEqual(jpeg);
    const broken = setup();
    const missing = await (async () => {
      const { zipSync, strToU8 } = await import('fflate');
      const text = await source.store.exportBackup();
      return new Blob([zipSync({ 'backup.json': strToU8(text) })], { type: 'application/zip' });
    })();
    await expect(importArchive(missing, broken.store, broken.media)).rejects.toMatchObject({ code: 'INVALID_BACKUP' });
    expect((await broken.store.repository.read()).items).toEqual({});
  });
});

describe('图片同步顺序', () => {
  it('先上传本机图片，再提交带附件引用的记录', async () => {
    const { store, repository, media, uploads } = setup();
    const attachment = { id: mediaId(), width: 120, height: 80 };
    await media.importBlob(attachment.id, new Blob([jpeg], { type: 'image/jpeg' }));
    const events = [];
    const server = {
      async pull() { return { entries: [], cursor: 0, hasMore: false }; },
      async push(mutation) {
        events.push(['push', uploads.length]);
        return { current: { id: mutation.entryId, revision: 1, sequence: 1, deleted: false, entry: { ...mutation.entry, id: mutation.entryId, revision: 1, updatedAt: new Date().toISOString() } } };
      }
    };
    await store.save({ ...input(''), attachments: [attachment] }, 'moment-sync-photo', 0);
    await new SyncEngine(store, server, () => false, media).sync();
    expect(events).toEqual([['push', 1]]);
    expect(uploads.map(item => item.id)).toEqual([attachment.id]);
    const state = await repository.read();
    expect(state.items['moment-sync-photo'].base.entry.attachments).toEqual([attachment]);
  });
});

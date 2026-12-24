import 'fake-indexeddb/auto';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { IndexedRepository } from '../src/repository';
import { DiaryStore } from '../src/store';

const require = createRequire(import.meta.url);
const { createDiaryStore } = require('../../miniprogram/lib/diary-store.js');
const { createMemoryStorage } = require('../../tests/helpers/storage.cjs');

it('小程序生成的真实备份可在 Web 恢复，Web 导出含扩展字段的备份可在小程序恢复', async () => {
  const mini = createDiaryStore(createMemoryStorage(), { now: () => new Date('2026-12-24T00:00:00.000Z'), createId: () => 'moment-cross-platform' });
  mini.saveEntry({ type: 'diary', date: '2026-12-23', title: '跨端的一页', content: '中文、换行\n和表情🙂都保留。', mood: 'happy' });
  mini.saveEntry({ type: 'moment', date: '2026-12-23', title: '', content: '片段独立存在。', mood: '' });
  const web = new DiaryStore(new IndexedRepository('account|wechat', crypto.randomUUID()));
  expect(await web.importBackup(mini.exportBackup())).toEqual({ imported: 2, skipped: 0 });
  const anotherMini = createDiaryStore(createMemoryStorage());
  expect(anotherMini.importBackup(await web.exportBackup())).toEqual({ imported: 2, skipped: 0 });
  expect(anotherMini.listEntries().map(entry => entry.content).sort()).toEqual(mini.listEntries().map(entry => entry.content).sort());
});

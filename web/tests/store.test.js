import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { canCreateDate, dateTitle, DiaryError, chars, monthGrid, normalize, relativeDayLabel, ringVariant, seasonOfMonth, weekLabel, words } from '../src/domain';
import { IndexedRepository } from '../src/repository';
import { DiaryStore, entriesOf, pendingOf, SyncEngine } from '../src/store';

const input = (content = '今天的一点想法🙂', type = 'diary', date = '2026-12-23') => ({ type, date, title: '', content, mood: 'calm' });
const identity = () => crypto.randomUUID();
const testNow = () => new Date(2026, 11, 23, 12, 0, 0);
function local(databaseName = identity(), scope = 'server|alice') {
  const repository = new IndexedRepository(scope, databaseName);
  return { repository, store: new DiaryStore(repository, testNow) };
}
async function save(store, content, id = 'diary:2026-12-23', type = 'diary') {
  const state = await store.repository.read();
  await store.save(input(content, type), id, state.items[id]?.version || 0);
}
class Server {
  entries = new Map();
  mutations = new Map();
  sequence = 0;
  loseNext = false;
  async pull(cursor) {
    return { entries: structuredClone([...this.entries.values()].filter(entry => entry.sequence > cursor).sort((first, second) => first.sequence - second.sequence)), cursor: this.sequence, hasMore: false };
  }
  async push(mutation) {
    const previous = this.mutations.get(mutation.mutationId);
    if (previous) return structuredClone(previous);
    const existing = this.entries.get(mutation.entryId);
    if ((existing?.revision || 0) !== mutation.baseRevision) {
      const error = new DiaryError('CONFLICT', '需要核对版本'); error.current = structuredClone(existing); throw error;
    }
    const revision = mutation.baseRevision + 1;
    const current = { id: mutation.entryId, revision, sequence: ++this.sequence, deleted: mutation.deleted, entry: mutation.entry ? { ...mutation.entry, id: mutation.entryId, revision, updatedAt: new Date().toISOString() } : null };
    this.entries.set(current.id, current);
    const result = { current }; this.mutations.set(mutation.mutationId, structuredClone(result));
    if (this.loseNext) { this.loseNext = false; throw new DiaryError('NETWORK', '响应丢失'); }
    return structuredClone(result);
  }
}

describe('异步本机存储与账号边界', () => {
  it('重开 IndexedDB 仍有记录，同日保存更新同一篇日记', async () => {
    const name = identity(); const { store } = local(name);
    await save(store, '第一句'); await save(store, '继续写');
    const reopened = await local(name).repository.read();
    expect(entriesOf(reopened).map(entry => entry.content)).toEqual(['继续写']);
    expect(reopened.items['diary:2026-12-23'].version).toBe(2);
  });
  it('只有 Moments 时不创建日记，编辑和删除互不影响', async () => {
    const { store, repository } = local();
    await save(store, '一刻', 'moment-one', 'moment'); await save(store, '另一刻', 'moment-two', 'moment');
    await save(store, '这一刻的新想法', 'moment-one', 'moment'); await store.remove('moment-two', 1);
    expect(entriesOf(await repository.read()).map(entry => [entry.type, entry.content])).toEqual([['moment', '这一刻的新想法']]);
  });
  it('同一浏览器中不同用户和不同服务器的记录隔离', async () => {
    const name = identity(); const alice = local(name); const bob = local(name, 'server|bob'); const other = local(name, 'another-server|alice');
    await save(alice.store, '私密');
    for (const account of [bob, other]) { const state = await account.repository.read(); expect(entriesOf(state)).toEqual([]); }
  });
  it('并发标签页不能用旧版本覆盖，事务异常不部分写入', async () => {
    const name = identity(); const first = local(name); const second = local(name);
    await save(first.store, '原文'); await save(second.store, '另一页的新内容');
    await expect(first.store.save(input('旧内容'), 'diary:2026-12-23', 1)).rejects.toMatchObject({ code: 'LOCAL_CONFLICT' });
    await expect(first.repository.update(state => { state.cursor = 999; throw new Error('模拟存储失败'); })).rejects.toThrow('模拟存储失败');
    expect((await first.repository.read()).cursor).toBe(0);
    expect(entriesOf(await first.repository.read())[0].content).toBe('另一页的新内容');
  });
  it('超长文字正式保存被拒绝且不损坏原文', async () => {
    const { store, repository } = local(); await save(store, '原文');
    await expect(store.save(input('字'.repeat(10001)), 'diary:2026-12-23', 1)).rejects.toMatchObject({ code: 'TOO_LONG' });
    const state = await repository.read(); expect(entriesOf(state)[0].content).toBe('原文');
  });
  it('退出清除缓存后，在途页面不能重新写回；原账号重新验证可打开空缓存', async () => {
    const name = identity(); const first = local(name); const oldTab = local(name);
    await save(first.store, '退出前的文字'); await oldTab.repository.read();
    await first.repository.clear();
    await expect(oldTab.repository.update(state => { state.cursor = 90; })).rejects.toMatchObject({ code: 'ACCOUNT_CLOSED' });
    const reopened = local(name); await reopened.repository.activate();
    expect(entriesOf(await reopened.repository.read())).toEqual([]);
    await expect(oldTab.repository.update(state => { state.cursor = 100; })).rejects.toMatchObject({ code: 'ACCOUNT_CLOSED' });
  });
  it('备份校验后整体恢复，不覆盖已有记录', async () => {
    const original = local(); await save(original.store, '备份原文');
    const backup = await original.store.exportBackup(); const target = local();
    expect(await target.store.importBackup(backup)).toEqual({ imported: 1, skipped: 0 });
    await save(target.store, '保留现在的文字'); expect(await target.store.importBackup(backup)).toEqual({ imported: 0, skipped: 1 });
    const broken = JSON.parse(backup); broken.entries.push({ ...broken.entries[0], id: 'diary:2026-02-30', date: '2026-02-30' });
    await expect(target.store.importBackup(JSON.stringify(broken))).rejects.toMatchObject({ code: 'INVALID_BACKUP' });
    expect(entriesOf(await target.repository.read())[0].content).toBe('保留现在的文字');
  });
  it('只能新增今天和昨天的记录，更早日期不能新增但已有记录可以修改和删除', async () => {
    const { store, repository } = local();
    await store.save(input('补记昨天', 'diary', '2026-12-22'), 'diary:2026-12-22', 0);
    expect((await repository.read()).items['diary:2026-12-22'].current.content).toBe('补记昨天');
    await store.save(input('昨天的片段', 'moment', '2026-12-22'), 'moment-yesterday', 0);
    expect((await repository.read()).items['moment-yesterday'].current.date).toBe('2026-12-22');
    await expect(store.save(input('补记前天', 'diary', '2026-12-21'), 'diary:2026-12-21', 0)).rejects.toMatchObject({ code: 'PAST_DATE' });
    const historical = { ...input('过去写下的记录', 'diary', '2026-12-20'), id: 'diary:2026-12-20', revision: 1, createdAt: '2026-12-20T04:00:00.000Z', updatedAt: '2026-12-20T04:00:00.000Z', attachments: [] };
    await store.importBackup(JSON.stringify({ format: 'wanzi-diary', version: 1, entries: [historical] }));
    await store.save(input('过去记录可以修改', 'diary', '2026-12-20'), 'diary:2026-12-20', 1);
    expect((await repository.read()).items['diary:2026-12-20'].current.content).toBe('过去记录可以修改');
    const latest = (await repository.read()).items['diary:2026-12-20'].version;
    await store.remove('diary:2026-12-20', latest);
    expect((await repository.read()).items['diary:2026-12-20'].current).toBeNull();
    expect(canCreateDate('2026-12-23', '2026-12-23')).toBe(true);
    expect(canCreateDate('2026-12-22', '2026-12-23')).toBe(true);
    expect(canCreateDate('2026-12-21', '2026-12-23')).toBe(false);
    expect(canCreateDate('2026-12-31', '2027-01-01')).toBe(true);
    expect(canCreateDate('2026-12-30', '2027-01-01')).toBe(false);
  });
  it('手机时钟回退后，已保存的历史备份仍能恢复和编辑', async () => {
    const { store, repository } = local();
    const future = { ...input('曾经写下的记录', 'diary', '2099-01-01'), id: 'diary:2099-01-01', revision: 1, createdAt: '2099-01-01T00:00:00.000Z', updatedAt: '2099-01-01T00:00:00.000Z' };
    await store.importBackup(JSON.stringify({ format: 'wanzi-diary', version: 1, entries: [future] }));
    await store.save({ ...future, content: '校准时钟后继续写' }, future.id, 1);
    expect(entriesOf(await repository.read())[0].content).toBe('校准时钟后继续写');
    await expect(store.save(input('不能新建未来', 'diary', '2099-01-02'), 'diary:2099-01-02', 0)).rejects.toMatchObject({ code: 'FUTURE_DATE' });
  });
});

describe('旧版本本地数据升级', () => {
  it('缺少 attachments 的旧记录读取后补为空列表，不会导致页面渲染异常', async () => {
    const name = identity();
    const { repository } = local(name);
    await repository.activate();
    const stamp = '2026-12-23T00:00:00.000Z';
    const legacy = { type: 'diary', date: '2026-12-23', title: '', content: '旧版本地记录', mood: '', place: '', weather: '', id: 'diary:2026-12-23', revision: 1, createdAt: stamp, updatedAt: stamp };
    await repository.update(state => {
      state.items['diary:2026-12-23'] = {
        current: structuredClone(legacy), base: { id: legacy.id, revision: 1, sequence: 1, deleted: false, entry: structuredClone(legacy) },
        version: 1, mutation: null, conflict: null
      };
    });
    const state = await repository.read();
    expect(state.items['diary:2026-12-23'].current.attachments).toEqual([]);
    expect(state.items['diary:2026-12-23'].base.entry.attachments).toEqual([]);
    expect(entriesOf(state)[0].attachments).toEqual([]);
  });
});

describe('真实协议的离线队列与版本核对', () => {
  it('两端正式记录互通，删除日记后保留独立 Moments', async () => {
    const server = new Server(); const first = local(); const second = local();
    const firstEngine = new SyncEngine(first.store, server); const secondEngine = new SyncEngine(second.store, server);
    await save(first.store, '同一篇日记'); await save(first.store, '片段', 'moment-keep', 'moment');
    await firstEngine.sync(); await secondEngine.sync();
    expect(entriesOf(await second.repository.read())).toHaveLength(2);
    const state = await first.repository.read(); await first.store.remove('diary:2026-12-23', state.items['diary:2026-12-23'].version);
    await firstEngine.sync(); await secondEngine.sync();
    expect(entriesOf(await second.repository.read()).map(entry => entry.type)).toEqual(['moment']);
  });
  it('用户主动恢复备份可以找回已同步删除的记录，并以删除版本为基线补传', async () => {
    const server = new Server(); const { store, repository } = local(); const engine = new SyncEngine(store, server); const id = 'diary:2026-12-23';
    await save(store, '可恢复的原文'); await engine.sync(); const backup = await store.exportBackup();
    await store.remove(id, (await repository.read()).items[id].version); await engine.sync();
    expect(server.entries.get(id).deleted).toBe(true);
    expect(await store.importBackup(backup)).toEqual({ imported: 1, skipped: 0 });
    await engine.sync(); expect(server.entries.get(id).entry.content).toBe('可恢复的原文'); expect(server.entries.get(id).revision).toBe(3);
  });
  it('提交成功但响应丢失，重开后用同一操作编号确认，不重复创建', async () => {
    const name = identity(); const first = local(name); const server = new Server();
    await save(first.store, '不重复的片段', 'moment-retry', 'moment'); server.loseNext = true;
    const engine = new SyncEngine(first.store, server); await engine.sync();
    const operation = (await first.repository.read()).items['moment-retry'].mutation;
    expect(operation).not.toBeNull(); expect(engine.code).toBe('NETWORK');
    const reopened = local(name); await new SyncEngine(reopened.store, server).sync();
    expect(server.entries.size).toBe(1); expect(server.sequence).toBe(1); expect(pendingOf(await reopened.repository.read())).toBe(0);
  });
  it('离线期间多次保存保留最新文字，联网后补传', async () => {
    const { store, repository } = local(); const server = new Server();
    const offline = { pull: async () => { throw new DiaryError('NETWORK', '断网'); }, push: mutation => server.push(mutation) };
    await save(store, '离线第一句'); const engine = new SyncEngine(store, offline); await engine.sync();
    await save(store, '离线最后一句'); expect(pendingOf(await repository.read())).toBe(1);
    await new SyncEngine(store, server).sync(); expect([...server.entries.values()][0].entry.content).toBe('离线最后一句');
  });
  it('在途提交期间继续保存，不被旧确认覆盖', async () => {
    const { store, repository } = local(); const server = new Server();
    let release; let started;
    const ready = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    let blocked = true;
    const api = { pull: cursor => server.pull(cursor), push: async mutation => { if (blocked) { blocked = false; started(); await gate; } return server.push(mutation); } };
    await save(store, '发出的第一版'); const engine = new SyncEngine(store, api); const running = engine.sync(); await ready;
    await save(store, '在途期间的第二版'); release(); await running;
    expect(entriesOf(await repository.read())[0].content).toBe('在途期间的第二版');
    await engine.sync(); expect([...server.entries.values()][0].entry.content).toBe('在途期间的第二版');
  });
  it('Web 遇到较新的云端版本直接采用云端内容，不覆盖小程序或其它端', async () => {
    const server = new Server(); const first = local(); const second = local();
    const firstEngine = new SyncEngine(first.store, server); const secondEngine = new SyncEngine(second.store, server);
    await save(first.store, '最初'); await firstEngine.sync(); await secondEngine.sync();
    await save(first.store, '小程序新增'); await firstEngine.sync(); await save(second.store, '网页旧版'); await secondEngine.sync();
    const id = 'diary:2026-12-23'; const state = await second.repository.read();
    expect(state.items[id].current.content).toBe('小程序新增'); expect(state.items[id].conflict).toBeNull();
    expect(secondEngine.notice).toMatch(/小程序/); expect(server.entries.get(id).entry.content).toBe('小程序新增');
  });
  it('升级前遗留的冲突状态在同步时自动采用云端最新版本', async () => {
    const { store, repository } = local(); const server = new Server(); const id = 'diary:2026-12-23';
    await save(store, '本机内容');
    const remote = (await server.push({ mutationId: identity(), entryId: id, baseRevision: 0, deleted: false, entry: { ...input('云端第一版'), attachments: [], createdAt: new Date().toISOString() } })).current;
    await repository.update(state => { state.items[id].conflict = remote; });
    await new SyncEngine(store, server).sync();
    const state = await repository.read(); expect(state.items[id].current.content).toBe('云端第一版'); expect(state.items[id].conflict).toBeNull();
  });
  it('编辑期间不应用拉取数据；非法分页与写入失败不推进游标', async () => {
    const { store, repository } = local(); let editing = true; let calls = 0;
    const api = { pull: async () => { calls += 1; return { entries: [], cursor: 0, hasMore: true }; }, push: async () => { throw new Error(); } };
    const engine = new SyncEngine(store, api, () => editing); await engine.sync(); expect(calls).toBe(0);
    editing = false; await engine.sync(); expect(engine.code).toBe('SYNC_RESPONSE'); expect((await repository.read()).cursor).toBe(0);
  });
  it('旧版冲突选择接口仍拒绝不匹配的远端版本', async () => {
    const { store, repository } = local(); const server = new Server(); const id = 'diary:2026-12-23';
    await save(store, '本机内容');
    const remote = (await server.push({ mutationId: identity(), entryId: id, baseRevision: 0, deleted: false, entry: { ...input('云端第一版'), createdAt: new Date().toISOString() } })).current;
    await repository.update(state => { state.items[id].conflict = remote; });
    const displayed = remote.revision;
    const latest = (await server.push({ mutationId: identity(), entryId: id, baseRevision: remote.revision, deleted: false, entry: { ...input('云端第二版'), createdAt: new Date().toISOString() } })).current;
    await repository.update(state => { state.items[id].conflict = latest; });
    await expect(store.resolve(id, 'local', displayed)).rejects.toMatchObject({ code: 'CONFLICT_CHANGED' });
    const state = await repository.read(); expect(state.items[id].current.content).toBe('本机内容'); expect(state.items[id].conflict.entry.content).toBe('云端第二版');
  });
});

describe('跨端的纯文字与日期规则', () => {
  it('Unicode 和换行准确计数，日记一万字与 Moment 一千字边界一致', () => {
    expect(normalize(input('🙂'.repeat(10000))).content).toHaveLength(20000);
    expect(() => normalize(input('🙂'.repeat(10001)))).toThrow('一万字');
    expect(normalize(input('🙂'.repeat(1000), 'moment')).content).toHaveLength(2000);
    expect(() => normalize(input('🙂'.repeat(1001), 'moment'))).toThrow('一千字');
    expect(normalize(input('一\r\n二\r三')).content).toBe('一\n二\n三');
    expect(chars('🙂\n字')).toBe(3); expect(words('🙂\n 字')).toBe(2);
  });
  it('非法日期与空白拒绝，日历周一开始且闰年正确', () => {
    expect(() => normalize(input(' ', 'diary'))).toThrow();
    expect(() => normalize(input('想法', 'diary', '2026-02-30'))).toThrow();
    expect(monthGrid('2026-12').slice(0, 3)).toEqual([null, '2026-12-01', '2026-12-02']);
    expect(monthGrid('2024-02').filter(Boolean)).toHaveLength(29);
    expect(dateTitle('2026-12-24')).toBe('12月24日 星期四');
    expect(relativeDayLabel('2026-12-28', '2026-12-28')).toBe('今天');
    expect(relativeDayLabel('2027-02-13', '2026-12-28')).toBe('距离今天还有 47 天');
    expect(relativeDayLabel('2026-12-21', '2026-12-28')).toBe('距离今天已过去 7 天');
    expect(relativeDayLabel('2028-02-28', '2028-03-01')).toBe('距离今天已过去 2 天');
    expect(weekLabel('2026-01-01')).toBe('2026年第1周');
    expect(weekLabel('2026-12-28')).toBe('2026年第53周');
    expect(weekLabel('2026-12-29')).toBe('2026年第53周');
    expect(weekLabel('2027-01-01')).toBe('2027年第1周');
    expect(weekLabel('2027-01-03')).toBe('2027年第1周');
    expect(weekLabel('2027-01-04')).toBe('2027年第2周');
    expect(weekLabel('2024-12-30')).toBe('2024年第53周');
    expect(ringVariant('2026-12-28', 8)).toBe(ringVariant('2026-12-28', 8));
    expect(new Set(Array.from({ length: 31 }, (_, index) => ringVariant(`2026-12-${String(index + 1).padStart(2, '0')}`, 8))).size).toBe(8);
    expect([3, 4, 5].map(seasonOfMonth)).toEqual(['spring', 'spring', 'spring']);
    expect([6, 7, 8].map(seasonOfMonth)).toEqual(['summer', 'summer', 'summer']);
    expect([9, 10, 11].map(seasonOfMonth)).toEqual(['autumn', 'autumn', 'autumn']);
    expect([12, 1, 2].map(seasonOfMonth)).toEqual(['winter', 'winter', 'winter']);
  });
});

describe('日记地点与天气', () => {
  it('地点天气随日记同步并可恢复，Moments 不保留这些字段', async () => {
    const server = new Server(); const first = local(); const second = local();
    const firstEngine = new SyncEngine(first.store, server); const secondEngine = new SyncEngine(second.store, server);
    await first.store.save({ ...input('带地点天气'), place: '上海市 黄浦区', weather: '晴 20°C' }, 'diary:2026-12-23', 0);
    await firstEngine.sync(); await secondEngine.sync();
    const synced = entriesOf(await second.repository.read())[0];
    expect(synced.place).toBe('上海市 黄浦区');
    expect(synced.weather).toBe('晴 20°C');
    const secondState = await second.repository.read();
    await second.store.save({ ...input('带地点天气修改'), place: '上海市 黄浦区', weather: '晴 20°C' }, 'diary:2026-12-23', secondState.items['diary:2026-12-23'].version);
    const backup = JSON.parse(await second.store.exportBackup());
    expect(backup.entries[0].place).toBe('上海市 黄浦区');
    expect(backup.entries[0].weather).toBe('晴 20°C');
    await first.store.save({ ...input('带位置的片段', 'moment'), place: '应忽略', weather: '应忽略' }, 'moment-location', 0);
    const moment = (await first.repository.read()).items['moment-location'].current;
    expect(moment.place).toBe(''); expect(moment.weather).toBe('');
    expect(() => normalize({ ...input('超长地点'), place: '字'.repeat(81) })).toThrow('地点最多');
    expect(() => normalize({ ...input('超长天气'), weather: '字'.repeat(61) })).toThrow('天气最多');
  });
});

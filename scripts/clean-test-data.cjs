const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { artifacts, connectSimulator, waitPage, captureScreenshot } = require('./simulator-session.cjs');
const { enableAutomation } = require('./wechatide.cjs');
const { configuredAppId } = require('./setup-local.cjs');

const appId = configuredAppId();
const markers = ['__MVP_自动验收__', '__MVP_草稿验收__', '__MVP_布局验收__'];

async function run() {
  await enableAutomation();
  const miniProgram = await connectSimulator();
  try {
    await miniProgram.reLaunch('/pages/home/home');
    await waitPage(miniProgram, 'pages/home/home');
    const snapshot = await miniProgram.evaluate((expectedAppId, prefixes) => {
      const account = wx.getAccountInfoSync().miniProgram;
      if (account.appId !== expectedAppId || account.envVersion !== 'develop' || wx.getSystemInfoSync().platform !== 'devtools') throw new Error('只允许清理本项目开发工具中的验收数据。');
      const store = getApp().getStore();
      const entries = [];
      const drafts = [];
      for (const key of wx.getStorageInfoSync().keys) {
        if (key.startsWith('wanzi:v1:record:')) {
          const value = wx.getStorageSync(key);
          if (value && typeof value.content === 'string' && prefixes.some(prefix => value.content.startsWith(prefix)) && key === `wanzi:v1:record:${value.id}`) entries.push(store.getEntry(value.id));
        } else if (key.startsWith('wanzi:v1:draft:')) {
          const id = key.slice('wanzi:v1:draft:'.length);
          const value = store.getDraft(id);
          if (value && prefixes.some(prefix => value.content.startsWith(prefix))) drafts.push({ id, value });
        }
      }
      return { appId: account.appId, entries, drafts };
    }, appId, markers);
    const backupPath = path.join(artifacts, `test-data-backup-${Date.now()}.json`);
    fs.writeFileSync(backupPath, JSON.stringify({ format: 'wanzi-diary', version: 1, exportedAt: new Date().toISOString(), entries: snapshot.entries, testDrafts: snapshot.drafts }, null, 2));
    const result = await miniProgram.evaluate((expectedAppId, saved, prefixes) => {
      const account = wx.getAccountInfoSync().miniProgram;
      if (account.appId !== expectedAppId || account.envVersion !== 'develop' || wx.getSystemInfoSync().platform !== 'devtools') throw new Error('运行环境已变化，未删除任何数据。');
      const store = getApp().getStore();
      let removedEntries = 0;
      let removedDrafts = 0;
      let skippedChanges = 0;
      for (const entry of saved.entries) {
        const current = store.getEntry(entry.id);
        if (current && current.revision === entry.revision && current.updatedAt === entry.updatedAt && current.content === entry.content && current.title === entry.title) {
          store.deleteEntry(current.id, current.revision);
          removedEntries += 1;
        } else skippedChanges += 1;
      }
      const fields = ['type', 'date', 'id', 'revision', 'title', 'content', 'mood', 'updatedAt'];
      for (const draft of saved.drafts) {
        const current = store.getDraft(draft.id);
        if (current && fields.every(field => current[field] === draft.value[field])) { store.clearDraft(draft.id); removedDrafts += 1; }
        else skippedChanges += 1;
      }
      let remainingMarked = 0;
      let remainingUnmarked = 0;
      for (const key of wx.getStorageInfoSync().keys) {
        if (!key.startsWith('wanzi:v1:record:') && !key.startsWith('wanzi:v1:draft:')) continue;
        const value = wx.getStorageSync(key);
        if (value && typeof value.content === 'string' && prefixes.some(prefix => value.content.startsWith(prefix))) remainingMarked += 1;
        else remainingUnmarked += 1;
      }
      return { appId: account.appId, removedEntries, removedDrafts, skippedChanges, remainingMarked, remainingUnmarked };
    }, appId, snapshot, markers);
    await miniProgram.reLaunch('/pages/home/home');
    await waitPage(miniProgram, 'pages/home/home');
    if (result.remainingUnmarked === 0) await captureScreenshot(miniProgram, 'final-home-clean.png');
    fs.writeFileSync(path.join(artifacts, 'cleanup-report.json'), JSON.stringify({ ...result, backupPath, finishedAt: new Date().toISOString() }, null, 2));
    console.log(JSON.stringify({ appId: result.appId, removedEntries: result.removedEntries, removedDrafts: result.removedDrafts, skippedChanges: result.skippedChanges, remainingMarked: result.remainingMarked, backupPath }, null, 2));
    assert.equal(result.remainingMarked, 0, '有发生变化的验收数据被保留，请人工核对，不会强制删除。');
  } finally {
    await miniProgram.disconnect();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });

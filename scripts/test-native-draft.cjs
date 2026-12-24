const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { artifacts, connectSimulator, waitPage, inputAndWait, selectDate, chooseTestDate, cleanTestRecords, enterLocalTestMode, restoreStorageMode } = require('./simulator-session.cjs');

const marker = '__MVP_草稿验收__';

async function run() {
  const miniProgram = await connectSimulator();
  const evidence = [];
  const previousStorage = await enterLocalTestMode(miniProgram);
  const date = await chooseTestDate(miniProgram);
  try {
    await miniProgram.reLaunch('/pages/home/home');
    let page = await waitPage(miniProgram, 'pages/home/home');
    await selectDate(page, date);
    await (await page.$('.write-moment')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    await inputAndWait(page, '.content-input', `${marker}未保存的文字`);
    async function capture(stage) {
      const state = await miniProgram.evaluate(selectedDate => {
        const pages = getCurrentPages();
        const current = pages[pages.length - 1];
        return {
          route: current.route,
          loaded: current._loaded,
          saved: current._saved,
          key: current._draftKey,
          hasFlush: typeof current.flushDraft,
          content: current.data.content,
          status: current.data.draftStatus,
          error: current.data.error,
          draft: getApp().getStore().getDraft(`moment:new:${selectedDate}`)
        };
      }, date);
      evidence.push({ stage, state });
      console.log(stage, JSON.stringify(state));
    }
    await capture('after-input');
    await miniProgram.navigateBack();
    page = await waitPage(miniProgram, 'pages/home/home');
    await capture('after-back');
    await (await page.$('.write-moment')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    await capture('after-reopen');
    assert.equal((await page.data()).content, `${marker}未保存的文字`);
    console.log('PASS 原生模拟器立即返回后恢复草稿');
  } finally {
    await miniProgram.reLaunch('/pages/home/home');
    await cleanTestRecords(miniProgram, date, marker);
    await restoreStorageMode(miniProgram, previousStorage);
    fs.writeFileSync(path.join(artifacts, 'native-draft-diagnostics.json'), JSON.stringify(evidence, null, 2));
    await miniProgram.disconnect();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });

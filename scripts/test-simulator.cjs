const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { artifacts, connectSimulator, waitPage, inputAndWait, waitForData, selectDate, captureScreenshot, chooseTestDate, cleanTestRecords, inspectLayout, enterLocalTestMode, restoreStorageMode } = require('./simulator-session.cjs');
const { enableAutomation } = require('./wechatide.cjs');

const marker = '__MVP_自动验收__';
const checks = [];
const report = { startedAt: new Date().toISOString(), checks, runtimeErrors: [], status: 'running' };
fs.writeFileSync(path.join(artifacts, 'simulator-report.json'), JSON.stringify(report, null, 2));

function passed(name) { checks.push(name); console.log(`PASS ${name}`); }

async function run() {
  await enableAutomation();
  const miniProgram = await connectSimulator();
  miniProgram.on('exception', event => report.runtimeErrors.push(event));
  let date;
  let previousStorage;
  try {
    report.device = await miniProgram.systemInfo();
    await miniProgram.reLaunch('/pages/home/home');
    let page = await waitPage(miniProgram, 'pages/home/home');
    previousStorage = await enterLocalTestMode(miniProgram);
    date = await chooseTestDate(miniProgram);
    report.testDate = date;
    await selectDate(page, date);
    await waitForData(page, data => data.selectedDate === date && !data.diary && !data.moments.length, '过去空日期');
    assert.equal(await page.$('.write-diary'), null);
    assert.equal(await page.$('.write-moment'), null);
    await captureScreenshot(miniProgram, 'native-home-empty.png');
    passed('过去日期没有记录时不显示新增入口');

    const diaryContent = `${marker}这一天值得记住的事情。\n` + '日常的小事也值得记录。'.repeat(180);
    await miniProgram.evaluate((selectedDate, prefix, fullDiary) => {
      const stamp = '2000-01-01T12:00:00.000Z';
      const entries = [
        { id: `diary:${selectedDate}`, type: 'diary', date: selectedDate, title: '', content: fullDiary, place: '上海市 黄浦区', weather: '晴 20°C', attachments: [], revision: 1, createdAt: stamp, updatedAt: stamp },
        { id: 'moment-sim-one', type: 'moment', date: selectedDate, title: '', content: `${prefix}第一条片段\n窗外的阳光很好🙂`, place: '', weather: '', attachments: [], revision: 1, createdAt: stamp, updatedAt: stamp },
        { id: 'moment-sim-two', type: 'moment', date: selectedDate, title: '', content: `${prefix}第二条片段`, place: '', weather: '', attachments: [], revision: 1, createdAt: stamp, updatedAt: stamp }
      ];
      return getApp().getStore().importBackup(JSON.stringify({ format: 'wanzi-diary', version: 1, entries }));
    }, date, marker, diaryContent);
    await miniProgram.reLaunch('/pages/home/home');
    page = await waitPage(miniProgram, 'pages/home/home');
    await selectDate(page, date);
    await waitForData(page, data => data.selectedDate === date && data.diary && data.moments.length === 2, '载入历史验收记录');
    await captureScreenshot(miniProgram, 'native-home-records.png');
    passed('历史记录可正常展示');

    await (await page.$('.diary-card .edit-action')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    assert.equal(await page.data('revision'), 1);
    await captureScreenshot(miniProgram, 'native-editor-long-diary.png');
    const editorLayout = await inspectLayout(miniProgram);
    assert.ok(editorLayout.textareas[0].height >= 72);
    assert.ok(editorLayout.footer.bottom <= editorLayout.window.windowHeight + 2);
    await inputAndWait(page, '.content-input', `${diaryContent}继续补充`);
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    await waitForData(page, data => data.diary?.revision === 2, '保存日记修改');
    assert.equal((await page.data('diary')).content, `${diaryContent}继续补充`);
    passed('过去已有日记可以继续编辑，同一天保持一篇');

    await (await page.$$('.moment-entry .edit-action'))[1].tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    const editedId = await page.data('id');
    assert.ok(['moment-sim-one', 'moment-sim-two'].includes(editedId));
    await inputAndWait(page, '.content-input', `${marker}修改后的片段\n保留换行🙂`);
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    await waitForData(page, data => data.moments.some(entry => entry.id === editedId && entry.content.includes('修改后的片段')), '保存片段修改');
    passed('可从片段列表打开并编辑已有内容');

    await (await page.$$('.moment-entry .edit-action'))[1].tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    const discardId = await page.data('id');
    await inputAndWait(page, '.content-input', `${marker}准备丢弃的内容`);
    await miniProgram.mockWxMethod('showModal', { confirm: true, cancel: false });
    await (await page.$('.discard-button')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    await miniProgram.restoreWxMethod('showModal');
    assert.ok(!(await page.data('moments')).find(entry => entry.id === discardId).content.includes('准备丢弃'));
    passed('未保存内容可丢弃，原记录保持不变');

    await (await page.$$('.moment-entry .edit-action'))[0].tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    const deletingId = await page.data('id');
    await miniProgram.mockWxMethod('showModal', { confirm: false, cancel: true });
    await (await page.$('.delete-button')).tap();
    assert.ok(await miniProgram.evaluate(id => Boolean(getApp().getStore().getEntry(id)), deletingId));
    await miniProgram.mockWxMethod('showModal', { confirm: true, cancel: false });
    await (await page.$('.delete-button')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    await miniProgram.restoreWxMethod('showModal');
    await waitForData(page, data => data.moments.length === 1, '删除片段');
    assert.ok(!(await page.data('moments')).some(entry => entry.id === deletingId));
    assert.ok(await page.data('diary'));
    passed('取消删除保留记录；确认删除单条 Moment 不影响其他记录');

    await miniProgram.evaluate(() => getApp().onLaunch());
    await miniProgram.reLaunch('/pages/home/home');
    page = await waitPage(miniProgram, 'pages/home/home');
    await selectDate(page, date);
    await waitForData(page, data => data.selectedDate === date && data.diary, '重开后载入记录');
    assert.equal((await page.data('diary')).content, `${diaryContent}继续补充`);
    assert.equal((await page.data('moments')).length, 1);
    passed('重新初始化 App 后，从真实微信本地存储读回记录');

    await miniProgram.switchTab('/pages/calendar/calendar');
    page = await waitPage(miniProgram, 'pages/calendar/calendar');
    await (await page.$('picker')).trigger('change', { value: date.slice(0, 7) });
    await waitForData(page, data => data.month === date.slice(0, 7) && data.monthLabel === `${Number(date.slice(0, 4))}年 ${Number(date.slice(5, 7))}月`, '切换月份');
    const dayIndex = (await page.data('grid')).findIndex(item => item.date === date);
    await (await page.$$('.calendar-day'))[dayIndex].tap();
    await waitForData(page, data => data.selectedDate === date && data.diary && data.diary.id === `diary:${date}`, '选择日历日期');
    const cell = (await page.data('grid')).find(item => item.date === date);
    assert.equal(cell.hasDiary, true);
    assert.equal(cell.momentCount, 1);
    assert.equal((await page.data('diary')).content, `${diaryContent}继续补充`);
    await captureScreenshot(miniProgram, 'native-calendar.png');
    passed('日历可回看日期，日记与片段标记及正文一致');

    await miniProgram.switchTab('/pages/profile/profile');
    page = await waitPage(miniProgram, 'pages/profile/profile');
    assert.ok((await page.data('stats')).diaryCount >= 1);
    assert.ok((await page.data('stats')).momentCount >= 1);
    assert.equal((await page.data()).error, '');
    await captureScreenshot(miniProgram, 'native-profile.png');
    await (await page.$('.storage-settings')).tap();
    page = await waitPage(miniProgram, 'pages/storage/storage');
    await waitForData(page, data => data.mode === 'local', '默认本地保存模式');
    await captureScreenshot(miniProgram, 'native-storage.png');
    await miniProgram.mockWxMethod('showModal', { confirm: false, cancel: true });
    await (await page.$('.cloud-option')).tap();
    await page.waitFor(200);
    assert.equal(await page.data('mode'), 'local');
    assert.equal(await miniProgram.evaluate(() => getApp().getSync().status().mode), 'local');
    await miniProgram.restoreWxMethod('showModal');
    passed('明确选择本地后，取消改回云端不会登录或切换模式');
    await miniProgram.navigateBack();
    page = await waitPage(miniProgram, 'pages/profile/profile');
    await (await page.$$('.profile-tab'))[1].tap();
    await waitForData(page, data => data.tab === 'mcp', '切换到 MCP 连接 Tab');
    await page.waitFor('.mcp-settings');
    await (await page.$$('.profile-tab'))[2].tap();
    await waitForData(page, data => data.tab === 'more', '切换到其他 Tab');
    await page.waitFor('.web-login');
    await (await page.$$('.profile-tab'))[0].tap();
    await waitForData(page, data => data.tab === 'storage', '切回数据存储 Tab');
    passed('我的统计、容量提示和分类 Tab 均可打开');
    assert.equal(report.runtimeErrors.length, 0, JSON.stringify(report.runtimeErrors));
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack;
    try { await captureScreenshot(miniProgram, 'native-failure.png'); } catch (captureError) {}
    throw error;
  } finally {
    await miniProgram.restoreWxMethod('showModal');
    await miniProgram.reLaunch('/pages/home/home');
    await waitPage(miniProgram, 'pages/home/home');
    await cleanTestRecords(miniProgram, date, marker);
    await restoreStorageMode(miniProgram, previousStorage);
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(artifacts, 'simulator-report.json'), JSON.stringify(report, null, 2));
    await miniProgram.disconnect();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });

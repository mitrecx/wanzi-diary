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
    await page.waitFor('.write-moment');
    await captureScreenshot(miniProgram, 'native-home-empty.png');

    await (await page.$('.write-moment')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    assert.equal(await page.data('type'), 'moment');
    await inputAndWait(page, '.content-input', `${marker}第一条片段\n窗外的阳光很好🙂`);
    await (await page.$$('.mood-option'))[1].tap();
    await waitForData(page, data => data.mood === 'happy', '选择心情');
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    assert.equal((await page.data()).diary, null);
    assert.equal((await page.data('moments')).length, 1);
    assert.equal((await page.data('moments'))[0].mood, 'happy');
    passed('无日记时，输入中文换行和 emoji 并保存 Moment');

    await (await page.$('.write-moment')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    await inputAndWait(page, '.content-input', `${marker}第二条片段`);
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    assert.equal((await page.data('moments')).length, 2);
    const firstId = (await page.data('moments'))[0].id;
    const secondId = (await page.data('moments'))[1].id;
    passed('同一天可保存多条独立 Moment');

    await (await page.$$('.moment-entry'))[0].tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    await inputAndWait(page, '.content-input', `${marker}修改后的片段\n保留换行🙂`);
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    assert.equal((await page.data('moments'))[0].id, firstId);
    assert.equal((await page.data('moments'))[0].content, `${marker}修改后的片段\n保留换行🙂`);
    passed('可从片段列表打开并编辑已有内容');

    await (await page.$('.write-diary')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    const diaryContent = `${marker}今天值得记住的事情。\n` + '日常的小事也值得记录。'.repeat(180);
    await inputAndWait(page, '.content-input', diaryContent);
    await captureScreenshot(miniProgram, 'native-editor-long-diary.png');
    const editorLayout = await inspectLayout(miniProgram);
    assert.ok(editorLayout.textareas[0].height >= 72);
    assert.ok(editorLayout.footer.bottom <= editorLayout.window.windowHeight + 2);
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    assert.equal((await page.data('diary')).content, diaryContent);
    assert.equal((await page.data('moments')).length, 2);
    passed('长日记可输入保存，与当天多个 Moments 共存');
    await captureScreenshot(miniProgram, 'native-home-records.png');

    await (await page.$('.diary-card')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    assert.equal(await page.data('revision'), 1);
    await inputAndWait(page, '.content-input', `${diaryContent}继续补充`);
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    assert.equal((await page.data('diary')).revision, 2);
    assert.equal((await page.data('diary')).content, `${diaryContent}继续补充`);
    passed('已有日记继续编辑，同一天保持一篇');

    await (await page.$('.write-moment')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    await inputAndWait(page, '.content-input', `${marker}准备丢弃的内容`);
    await miniProgram.mockWxMethod('showModal', { confirm: true, cancel: false });
    await (await page.$('.discard-button')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    await miniProgram.restoreWxMethod('showModal');
    assert.equal((await page.data('moments')).length, 2);
    await (await page.$('.write-moment')).tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    assert.equal(await page.data('content'), '');
    assert.equal(await page.data('dirty'), false);
    await inputAndWait(page, '.content-input', `${marker}第三条片段`);
    await (await page.$('.save-entry')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    assert.equal((await page.data('moments')).length, 3);
    passed('未保存内容可丢弃，重新打开为空');

    await (await page.$$('.moment-entry'))[1].tap();
    page = await waitPage(miniProgram, 'pages/editor/editor');
    const deletingId = await page.data('id');
    assert.ok([firstId, secondId].includes(deletingId));
    await miniProgram.mockWxMethod('showModal', { confirm: false, cancel: true });
    await (await page.$('.delete-button')).tap();
    assert.ok(await miniProgram.evaluate(id => Boolean(getApp().getStore().getEntry(id)), deletingId));
    await miniProgram.mockWxMethod('showModal', { confirm: true, cancel: false });
    await (await page.$('.delete-button')).tap();
    page = await waitPage(miniProgram, 'pages/home/home');
    await miniProgram.restoreWxMethod('showModal');
    assert.equal((await page.data('moments')).length, 2);
    assert.ok(!(await page.data('moments')).some(entry => entry.id === deletingId));
    assert.ok(await page.data('diary'));
    passed('取消删除保留记录；确认删除单条 Moment 不影响其他记录');

    await miniProgram.evaluate(() => getApp().onLaunch());
    assert.equal((await miniProgram.evaluate(selectedDate => getApp().getStore().listDay(selectedDate), date)).diary.content, `${diaryContent}继续补充`);
    await miniProgram.reLaunch('/pages/home/home');
    page = await waitPage(miniProgram, 'pages/home/home');
    await selectDate(page, date);
    assert.equal((await page.data('diary')).content, `${diaryContent}继续补充`);
    assert.equal((await page.data('moments')).length, 2);
    passed('重新初始化 App 后，从真实微信本地存储读回记录');

    await miniProgram.switchTab('/pages/calendar/calendar');
    page = await waitPage(miniProgram, 'pages/calendar/calendar');
    await (await page.$('picker')).trigger('change', { value: date.slice(0, 7) });
    await waitForData(page, data => data.month === date.slice(0, 7) && data.monthLabel === '2000年 1月', '切换月份');
    const dayIndex = (await page.data('grid')).findIndex(item => item.date === date);
    await (await page.$$('.calendar-day'))[dayIndex].tap();
    await waitForData(page, data => data.selectedDate === date && data.diary && data.diary.id === `diary:${date}`, '选择日历日期');
    const cell = (await page.data('grid')).find(item => item.date === date);
    assert.equal(cell.hasDiary, true);
    assert.equal(cell.momentCount, 2);
    assert.equal((await page.data('diary')).content, `${diaryContent}继续补充`);
    await captureScreenshot(miniProgram, 'native-calendar.png');
    passed('日历可回看日期，日记与片段标记及正文一致');

    await miniProgram.switchTab('/pages/profile/profile');
    page = await waitPage(miniProgram, 'pages/profile/profile');
    assert.ok((await page.data('stats')).diaryCount >= 1);
    assert.ok((await page.data('stats')).momentCount >= 2);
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

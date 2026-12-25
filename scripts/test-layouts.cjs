const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { artifacts, connectSimulator, waitPage, waitForData, selectDate, captureScreenshot, chooseTestDate, cleanTestRecords, inspectLayout, enterLocalTestMode, restoreStorageMode } = require('./simulator-session.cjs');
const { callTool, enableAutomation } = require('./wechatide.cjs');

const marker = '__MVP_布局验收__';
const profileNames = process.env.LAYOUT_DEVICES ? JSON.parse(process.env.LAYOUT_DEVICES) : [
  'iPhone 12/13 (Pro)',
  'HUAWEI Pura X外',
  'HUAWEI Mate X6外',
  'HUAWEI nova 13',
  'iPhone 12/13 mini',
  'Mac 13-inch and below',
  'iPhone 16',
  'iPhone 17',
  'Pixel 9',
  'iPhone 14/15 Pro Max',
  'iPad mini 6/7'
];
const report = { startedAt: new Date().toISOString(), status: 'running', profiles: [] };
fs.writeFileSync(path.join(artifacts, 'layout-report.json'), JSON.stringify(report, null, 2));

function verifyBounds(layout, kind, availableHeight) {
  const errors = [];
  const width = layout.window.windowWidth;
  const height = availableHeight || layout.window.windowHeight;
  for (const box of [].concat(layout.buttons || [], layout.inputs || [], layout.textareas || [])) {
    if (!box || box.width <= 0 || box.height <= 0) continue;
    if (box.left < -1 || box.right > width + 1) errors.push(`控件横向越界：${JSON.stringify(box)}`);
  }
  if (kind === 'calendar') {
    const cells = layout.calendarCells || [];
    const row = cells.slice(0, 7);
    if (cells.length < 28 || row.length !== 7) errors.push('日历日期数量不完整');
    else {
      if (Math.max(...row.map(cell => cell.top)) - Math.min(...row.map(cell => cell.top)) > 1) errors.push('日历一周七天没有排在同一行');
      for (let index = 1; index < row.length; index += 1) {
        if (row[index].left < row[index - 1].right - 1) errors.push('日历日期互相重叠');
      }
      if (layout.calendarGrid && row[6].right - row[0].left < layout.calendarGrid.width * .95) errors.push('日历七列没有填满日期区域');
    }
  }
  if (kind === 'profile' && layout.actionsContainer) {
    for (const row of layout.actionRows || []) {
      if (row.width < layout.actionsContainer.width * .8) errors.push('记录工具按钮没有占满所在行');
    }
  }
  if (kind === 'profile-consent') {
    if (!layout.dialog || layout.dialog.top < 0 || layout.dialog.bottom > height + 1) errors.push('文件读取授权弹层超出可视区域');
    for (const button of layout.consentButtons || []) {
      if (button.top < 0 || button.bottom > height + 1) errors.push('文件读取授权按钮超出可视区域');
    }
  }
  if (kind.startsWith('editor')) {
    if (!layout.footer) errors.push('保存栏不存在');
    else if (layout.footer.top < 0 || layout.footer.bottom > height + 1) errors.push(`保存栏超出可视区：${layout.footer.bottom} > ${height}`);
    if (!layout.textareas || !layout.textareas[0]) errors.push('正文输入框不存在');
    else {
      const textarea = layout.textareas[0];
      if (textarea.height < 48) errors.push(`正文输入区过矮：${textarea.height}`);
      if (textarea.top < 0 || (layout.footer && textarea.bottom > layout.footer.top + 1)) errors.push('正文输入区与保存栏重叠');
    }
    if (layout.saveButton) {
      const button = layout.saveButton;
      if (button.height > 56 || button.width < 110) errors.push('保存按钮被压缩，无法清晰地单行显示');
    }
  }
  return errors;
}

async function run() {
  const devices = await callTool('simulator_get_device');
  report.originalDevice = devices.current.name;
  let blocked = false;
  try {
    for (const name of profileNames) {
      const device = devices.devices.find(item => item.name === name);
      assert.ok(device, `模拟器没有机型：${name}`);
      const profile = { name, description: device.desc, os: device.os, cases: [], errors: [] };
      report.profiles.push(profile);
      let miniProgram;
      let date;
      let previousStorage;
      try {
        profile.stage = 'set-device';
        await callTool('simulator_set_device', { device: name });
        profile.stage = 'bind-automation';
        await enableAutomation();
        profile.stage = 'connect';
        miniProgram = await connectSimulator();
        profile.stage = 'open-home';
        await miniProgram.reLaunch('/pages/home/home');
        let page = await waitPage(miniProgram, 'pages/home/home');
        previousStorage = await enterLocalTestMode(miniProgram);
        profile.stage = 'system-info';
        profile.system = await miniProgram.systemInfo();
        const expectedSize = device.desc.match(/(\d+)\s*x\s*(\d+)/);
        assert.equal(profile.system.screenWidth, Number(expectedSize[1]));
        assert.equal(profile.system.screenHeight, Number(expectedSize[2]));
        date = await chooseTestDate(miniProgram);
        const ids = await miniProgram.evaluate((selectedDate, prefix) => {
          const store = getApp().getStore();
          const stamp = '2000-01-01T12:00:00.000Z';
          const entries = [
            { id: `diary:${selectedDate}`, type: 'diary', date: selectedDate, title: '把平凡的今天，轻轻收好', content: `${prefix}今天的风很轻。\n` + '走过熟悉的街道，看见生活里细小的光。'.repeat(45), place: '', weather: '', attachments: [], revision: 1, createdAt: stamp, updatedAt: stamp },
            { id: 'moment-layout-one', type: 'moment', date: selectedDate, title: '', content: `${prefix}一杯热茶，和一点留给自己的时间。\n长长的英文也应该换行：${'rememberthismoment'.repeat(12)}`, place: '', weather: '', attachments: [], revision: 1, createdAt: stamp, updatedAt: stamp },
            { id: 'moment-layout-two', type: 'moment', date: selectedDate, title: '', content: `${prefix}在忙碌的一天里，给自己留一个小小的停顿。`, place: '', weather: '', attachments: [], revision: 1, createdAt: stamp, updatedAt: stamp }
          ];
          store.importBackup(JSON.stringify({ format: 'wanzi-diary', version: 1, entries }));
          return { diary: `diary:${selectedDate}`, moment: 'moment-layout-one' };
        }, date, marker);

        async function check(kind, selector, availableHeight) {
          profile.stage = kind;
          const currentPage = await miniProgram.currentPage();
          await currentPage.waitFor(selector);
          const layout = await inspectLayout(miniProgram);
          const errors = verifyBounds(layout, kind, availableHeight);
          const slug = name.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
          const image = await captureScreenshot(miniProgram, `layout-${profile.system.screenWidth}x${profile.system.screenHeight}-${slug}-${kind}.png`);
          profile.cases.push({ kind, status: errors.length ? 'failed' : 'passed', errors, layout, availableHeight, screenshot: image.path });
          profile.errors.push(...errors.map(error => `${kind}: ${error}`));
        }

        await selectDate(page, date);
        await check('home', '.diary-card');

        await miniProgram.switchTab('/pages/calendar/calendar');
        page = await waitPage(miniProgram, 'pages/calendar/calendar');
        await (await page.$('picker')).trigger('change', { value: date.slice(0, 7) });
        await waitForData(page, data => data.month === date.slice(0, 7) && data.monthLabel === `${Number(date.slice(0, 4))}年 ${Number(date.slice(5, 7))}月`, '布局验收月份');
        const index = (await page.data('grid')).findIndex(item => item.date === date);
        await (await page.$$('.calendar-day'))[index].tap();
        await waitForData(page, data => data.diary && data.diary.id === ids.diary, '布局验收日历日期');
        await check('calendar', '.calendar-grid');

        await miniProgram.switchTab('/pages/profile/profile');
        await waitPage(miniProgram, 'pages/profile/profile');
        await check('profile', '.profile-actions');
        page = await miniProgram.currentPage();
        await page.setData({ showPrivacy: true, privacyContractName: '《一万字日记隐私保护指引》' });
        await check('profile-consent', '.privacy-dialog');
        await (await page.$('.privacy-cancel')).tap();
        await waitForData(page, data => !data.showPrivacy, '取消文件读取授权');

        await miniProgram.navigateTo('/pages/storage/storage');
        page = await waitPage(miniProgram, 'pages/storage/storage');
        await check('storage-local', '.local-option');
        await page.setData({ mode: 'cloud', pending: 0, hasSynced: false, syncLabel: '正在准备连接云端', lastSyncedLabel: '', conflicts: [] });
        await check('storage-cloud-default', '.cloud-option');
        await page.setData({ mode: 'cloud', pending: 2, lastSyncedLabel: '2026/12/24 09:30', conflicts: [{ id: ids.diary, local: { date, title: '本机的想法', content: '即使两台设备都有修改，也先保留彼此的文字。\n' + '这是需要核对的本机内容。'.repeat(24) }, remote: { revision: 2, deleted: false, entry: { date, title: '云端的一页', content: '在另一台设备写下的不同想法。\n' + '这是来自云端的完整版本。'.repeat(24) } } }] });
        await check('storage-conflict', '.conflict-card');

        await miniProgram.navigateTo(`/pages/editor/editor?id=${encodeURIComponent(ids.diary)}`);
        page = await waitPage(miniProgram, 'pages/editor/editor');
        await waitForData(page, data => data.ready && data.id === ids.diary, '布局验收日记编辑器');
        await check('editor-diary', '.save-entry');

        const initialHeight = (await page.data()).viewportHeight;
        if (initialHeight >= 360) {
          const keyboardHeight = Math.min(300, Math.floor(initialHeight * .45));
          await miniProgram.evaluate(height => { const pages = getCurrentPages(); pages[pages.length - 1]._keyboardHandler({ height }); }, keyboardHeight);
          await waitForData(page, data => data.keyboardOpen, '键盘高度回调');
          await check('editor-keyboard', '.save-entry', initialHeight - keyboardHeight);
          await miniProgram.evaluate(height => { const pages = getCurrentPages(); pages[pages.length - 1]._keyboardHandler({ height }); }, initialHeight - 160);
          await waitForData(page, data => data.viewportHeight === 160, '极限键盘高度回调');
          await check('editor-keyboard-compact', '.save-entry', 160);
          await miniProgram.evaluate(() => { const pages = getCurrentPages(); pages[pages.length - 1]._keyboardHandler({ height: 0 }); });
          await waitForData(page, data => !data.keyboardOpen, '键盘高度恢复');
        }

        await miniProgram.redirectTo(`/pages/editor/editor?id=${encodeURIComponent(ids.moment)}`);
        page = await waitPage(miniProgram, 'pages/editor/editor');
        await waitForData(page, data => data.ready && data.id === ids.moment, '布局验收片段编辑器');
        await check('editor-moment', '.save-entry');
      } catch (error) {
        profile.errors.push(`${profile.stage}: ${error.stack}`);
        if (error.code === 'PENDING') { blocked = true; throw error; }
      } finally {
        if (miniProgram && date) {
          await miniProgram.reLaunch('/pages/home/home');
          await waitPage(miniProgram, 'pages/home/home');
          await cleanTestRecords(miniProgram, date, marker);
          await restoreStorageMode(miniProgram, previousStorage);
        }
        if (miniProgram) await miniProgram.disconnect();
        profile.status = profile.errors.length ? 'failed' : 'passed';
        console.log(`${profile.status === 'passed' ? 'PASS' : 'FAIL'} ${name} ${device.desc} (${profile.cases.length} 页/状态)`);
        fs.writeFileSync(path.join(artifacts, 'layout-report.json'), JSON.stringify(report, null, 2));
      }
    }
    report.status = report.profiles.every(profile => profile.status === 'passed') ? 'passed' : 'failed';
    assert.equal(report.status, 'passed', '存在布局问题，详情见 artifacts/layout-report.json');
  } finally {
    if (!blocked) await callTool('simulator_set_device', { device: report.originalDevice });
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(artifacts, 'layout-report.json'), JSON.stringify(report, null, 2));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });

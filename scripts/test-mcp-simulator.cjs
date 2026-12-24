const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { artifacts, connectSimulator, waitPage, waitForData, captureScreenshot, enterLocalTestMode, restoreStorageMode } = require('./simulator-session.cjs');
const { callTool, enableAutomation } = require('./wechatide.cjs');

const profiles = process.env.MCP_LAYOUT_DEVICES ? JSON.parse(process.env.MCP_LAYOUT_DEVICES) : ['Mac 13-inch and below', 'iPhone 12/13 (Pro)', 'iPhone 14/15 Pro Max'];
const report = { startedAt: new Date().toISOString(), status: 'running', apiFixtures: true, realMcpCredentialsCreated: false, profiles: [] };

async function installFixture(miniProgram) {
  await miniProgram.evaluate(() => {
    const app = getApp();
    const fixture = { originalApi: app.getServerApi, originalSync: app.getSync, mode: 'cloud', connections: [], created: 0, revoked: 0, copied: '', token: 'wzmcp_NATIVE_FIXTURE_ONLY' };
    fixture.api = {
      async listMcpConnections() { return { configured: true, url: 'https://example.com/wanzi-api/mcp/', connections: fixture.connections }; },
      async createMcpConnection(name) {
        fixture.created += 1;
        const connection = { id: '11111111-1111-4111-8111-111111111111', name, createdAt: '2026-12-24T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' };
        fixture.connections = [connection];
        return { connection, token: fixture.token, url: 'https://example.com/wanzi-api/mcp/' };
      },
      async revokeMcpConnection(id) { fixture.revoked += 1; fixture.connections = fixture.connections.filter(connection => connection.id !== id); }
    };
    app._mcpFixture = fixture;
    app.getServerApi = () => fixture.api;
    app.getSync = () => ({ status: () => ({ mode: fixture.mode, pending: 0, conflicts: 0, syncing: false, error: '', lastSyncedAt: '2026-12-24T00:00:00.000Z' }) });
  });
  await miniProgram.mockWxMethod('setClipboardData', function(options) { getApp()._mcpFixture.copied = options.data; return { errMsg: 'setClipboardData:ok' }; });
}

async function restoreFixture(miniProgram) {
  await miniProgram.evaluate(() => {
    const app = getApp();
    if (!app._mcpFixture) return;
    app.getServerApi = app._mcpFixture.originalApi;
    app.getSync = app._mcpFixture.originalSync;
    delete app._mcpFixture;
  });
  await miniProgram.restoreWxMethod('setClipboardData');
  await miniProgram.restoreWxMethod('showModal');
}

async function reveal(miniProgram, selector) {
  const position = await miniProgram.evaluate(selected => new Promise(resolve => {
    const query = wx.createSelectorQuery();
    query.select(selected).boundingClientRect();
    query.selectViewport().scrollOffset();
    query.exec(results => resolve({ box: results[0], scroll: results[1] }));
  }), selector);
  assert.ok(position.box, `没有找到控件 ${selector}`);
  await miniProgram.callWxMethod('pageScrollTo', { scrollTop: Math.max(0, position.scroll.scrollTop + position.box.top - 130), duration: 0 });
}

async function inspect(miniProgram, page, profile, state) {
  const layout = await miniProgram.evaluate(() => new Promise(resolve => {
    const query = wx.createSelectorQuery();
    query.selectAll('button, input').boundingClientRect();
    query.selectAll('.connection-title').boundingClientRect();
    query.selectAll('.revoke-connection').boundingClientRect();
    query.exec(results => resolve({ width: wx.getWindowInfo().windowWidth, controls: results[0], titles: results[1], revocations: results[2] }));
  }));
  for (const box of layout.controls) {
    if (!box.width || !box.height) continue;
    assert.ok(box.left >= -1 && box.right <= layout.width + 1, 'MCP 控件横向越界');
    assert.ok(box.height >= 43, 'MCP 控件点击高度不足');
  }
  layout.titles.forEach((title, index) => assert.ok(title.right <= layout.revocations[index].left + 1, '长连接名覆盖撤销按钮'));
  assert.equal(JSON.stringify(await page.data()).includes('wzmcp_NATIVE_FIXTURE_ONLY'), false, '密钥不能进入页面显示数据');
  const shot = await captureScreenshot(miniProgram, `mcp-${profile.system.screenWidth}x${profile.system.screenHeight}-${state}.png`);
  profile.cases.push({ state, status: 'passed', screenshot: shot.path, layout });
}

async function run() {
  await enableAutomation();
  const inventory = await callTool('simulator_get_device');
  report.originalDevice = inventory.current.name;
  let pending = false;
  try {
    for (const name of profiles) {
      const profile = { name, cases: [], status: 'running' };
      report.profiles.push(profile);
      let miniProgram;
      let previousStorage;
      try {
        await callTool('simulator_set_device', { device: name });
        await enableAutomation();
        miniProgram = await connectSimulator();
        await miniProgram.reLaunch('/pages/home/home');
        await waitPage(miniProgram, 'pages/home/home');
        previousStorage = await enterLocalTestMode(miniProgram);
        profile.system = await miniProgram.systemInfo();
        await installFixture(miniProgram);
        await miniProgram.switchTab('/pages/profile/profile');
        let page = await waitPage(miniProgram, 'pages/profile/profile');
        await (await page.$('.profile-tab-mcp')).tap();
        await waitForData(page, data => data.tab === 'mcp', 'MCP 连接 Tab');
        await (await page.$('.mcp-settings')).tap();
        page = await waitPage(miniProgram, 'pages/mcp/mcp');
        await waitForData(page, data => data.configured && !data.loading, 'MCP 服务信息');
        await inspect(miniProgram, page, profile, 'empty');

        await reveal(miniProgram, '.connection-name');
        await (await page.$('.connection-name')).input('我的电脑助手');
        await waitForData(page, data => data.canCreate, '连接名称');
        await reveal(miniProgram, '.create-connection');
        await miniProgram.mockWxMethod('showModal', { confirm: false, cancel: true });
        await (await page.$('.create-connection')).tap();
        assert.equal(await miniProgram.evaluate(() => getApp()._mcpFixture.created), 0);
        await miniProgram.mockWxMethod('showModal', { confirm: true, cancel: false });
        await (await page.$('.create-connection')).tap();
        await waitForData(page, data => data.hasSecret && !data.working, '一次性连接配置');
        await reveal(miniProgram, '.mcp-ready');
        await inspect(miniProgram, page, profile, 'created');
        await reveal(miniProgram, '.copy-config');
        await (await page.$('.copy-config')).tap();
        let copiedText = '';
        const copyDeadline = Date.now() + 5000;
        while (!copiedText && Date.now() < copyDeadline) {
          copiedText = await miniProgram.evaluate(() => getApp()._mcpFixture.copied);
          if (!copiedText) await page.waitFor(50);
        }
        assert.ok(copiedText, `复制回调未完成：${await page.data('error')}`);
        const copied = JSON.parse(copiedText);
        assert.equal(copied.mcpServers['wanzi-diary'].headers.Authorization, 'Bearer wzmcp_NATIVE_FIXTURE_ONLY');

        await reveal(miniProgram, '.revoke-connection');
        await miniProgram.mockWxMethod('showModal', { confirm: false, cancel: true });
        await (await page.$('.revoke-connection')).tap();
        assert.equal(await miniProgram.evaluate(() => getApp()._mcpFixture.revoked), 0);
        await miniProgram.mockWxMethod('showModal', { confirm: true, cancel: false });
        await (await page.$('.revoke-connection')).tap();
        await waitForData(page, data => !data.working && !data.connections.length && !data.hasSecret, '连接撤销');

        await miniProgram.evaluate(() => { getApp()._mcpFixture.mode = 'local'; });
        await miniProgram.navigateBack();
        page = await waitPage(miniProgram, 'pages/profile/profile');
        await (await page.$('.profile-tab-mcp')).tap();
        await waitForData(page, data => data.tab === 'mcp', 'MCP 连接 Tab');
        await (await page.$('.mcp-settings')).tap();
        page = await waitPage(miniProgram, 'pages/mcp/mcp');
        await waitForData(page, data => !data.loading && !data.cloudMode, '仅本地范围提示');
        await miniProgram.callWxMethod('pageScrollTo', { scrollTop: 0, duration: 0 });
        await inspect(miniProgram, page, profile, 'local');

        await miniProgram.evaluate(() => {
          getApp()._mcpFixture.connections = Array.from({ length: 10 }, (_, index) => ({ id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`, name: '长连接名称与英文边界检查'.repeat(3) + 'longname'.repeat(5), expiresAt: '2099-01-01T00:00:00.000Z' }));
        });
        await miniProgram.navigateBack();
        page = await waitPage(miniProgram, 'pages/profile/profile');
        await (await page.$('.profile-tab-mcp')).tap();
        await waitForData(page, data => data.tab === 'mcp', 'MCP 连接 Tab');
        await (await page.$('.mcp-settings')).tap();
        page = await waitPage(miniProgram, 'pages/mcp/mcp');
        await waitForData(page, data => data.connections.length === 10 && !data.loading, '连接列表长名称');
        await reveal(miniProgram, '.connection-row');
        await inspect(miniProgram, page, profile, 'long-list');
        profile.status = 'passed';
      } catch (error) {
        profile.status = 'failed';
        profile.error = error.message;
        if (error.code === 'PENDING') pending = true;
        throw error;
      } finally {
        if (miniProgram) {
          try {
            await restoreFixture(miniProgram);
            await miniProgram.reLaunch('/pages/home/home');
            await waitPage(miniProgram, 'pages/home/home');
            await restoreStorageMode(miniProgram, previousStorage);
          } finally { await miniProgram.disconnect(); }
        }
        console.log(`${profile.status === 'passed' ? 'PASS' : 'FAIL'} MCP ${name} (${profile.cases.length} 状态)`);
        fs.writeFileSync(path.join(artifacts, 'mcp-simulator-report.json'), JSON.stringify(report, null, 2));
      }
    }
    report.status = 'passed';
  } finally {
    if (!pending) await callTool('simulator_set_device', { device: report.originalDevice });
    report.finishedAt = new Date().toISOString();
    if (report.status !== 'passed') report.status = 'failed';
    fs.writeFileSync(path.join(artifacts, 'mcp-simulator-report.json'), JSON.stringify(report, null, 2));
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });

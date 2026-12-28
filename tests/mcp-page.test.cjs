const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadPage } = require('./helpers/page.cjs');

const identifier = '11111111-1111-4111-8111-111111111111';
const secret = 'wzmcp_private-test-secret';

function setup(mode = 'cloud') {
  let modal;
  const clipboard = [];
  const calls = [];
  const toasts = [];
  let connections = [];
  const api = {
    async listMcpConnections() { return { configured: true, url: 'https://example.com/mcp/', connections }; },
    async createMcpConnection(name) {
      calls.push(['create', name]);
      const connection = { id: identifier, name, createdAt: '2026-12-24T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', lastUsedAt: null };
      connections = [connection];
      return { connection, token: secret, url: 'https://example.com/mcp/' };
    },
    async revokeMcpConnection(id) { calls.push(['revoke', id]); connections = connections.filter(connection => connection.id !== id); }
  };
  const page = loadPage('pages/mcp/mcp.js', { getServerApi: () => api, getSync: () => ({ status: () => ({ mode }) }) }, {
    showModal(options) { modal = options; },
    showToast(options) { toasts.push(options); },
    setClipboardData(options) { clipboard.push(options.data); if (options.success) options.success(); }
  });
  return { page, api, calls, clipboard, toasts, modal: () => modal };
}

test('MCP 页面显示服务地址与云端范围，进入页面不会创建密钥', async () => {
  const { page, calls } = setup('local');
  await page.onShow();
  assert.equal(page.data.url, 'https://example.com/mcp/');
  assert.equal(page.data.cloudMode, false);
  assert.equal(page.data.connections.length, 0);
  assert.equal(page.data.hasSecret, false);
  assert.deepEqual(calls, []);
  page.onUnload();
});

test('MCP 密钥仅在内存中提供复制，离开页面后不再能复制旧密钥', async () => {
  const { page, calls, clipboard, toasts, modal } = setup();
  await page.onShow();
  page.onNameInput({ detail: { value: '我的智能体' } });
  page.onCreate();
  await modal().success({ confirm: true });
  assert.equal(page.data.hasSecret, true);
  assert.equal(page.data.connections[0].name, '我的智能体');
  assert.equal(JSON.stringify(page.data).includes(secret), false);
  page.onCopyConfig();
  assert.equal(toasts.length, 0);
  const configuration = JSON.parse(clipboard[0]);
  assert.equal(configuration.mcpServers['wanzi-diary'].url, 'https://example.com/mcp/');
  assert.equal(configuration.mcpServers['wanzi-diary'].headers.Authorization, 'Bearer ' + secret);
  page.onHide();
  assert.equal(page.data.hasSecret, false);
  page.onCopyConfig();
  assert.equal(clipboard.length, 1);
  assert.deepEqual(calls, [['create', '我的智能体']]);
});

test('取消创建和撤销不发请求，确认撤销后清理对应的一次性密钥', async () => {
  const { page, calls, modal } = setup();
  await page.onShow();
  page.onNameInput({ detail: { value: '测试助手' } });
  page.onCreate();
  await modal().success({ confirm: false });
  assert.equal(calls.length, 0);
  page.onCreate();
  await modal().success({ confirm: true });
  page.onRevoke({ currentTarget: { dataset: { id: identifier } } });
  await modal().success({ confirm: false });
  assert.equal(calls.length, 1);
  page.onRevoke({ currentTarget: { dataset: { id: identifier } } });
  await modal().success({ confirm: true });
  assert.equal(page.data.connections.length, 0);
  assert.equal(page.data.hasSecret, false);
  assert.deepEqual(calls[1], ['revoke', identifier]);
  page.onUnload();
});

test('永久有效的连接显示为永久有效', async () => {
  const { page, api } = setup();
  api.listMcpConnections = async () => ({ configured: true, url: 'https://example.com/mcp/', connections: [{ id: identifier, name: '永久连接', createdAt: '2026-12-24T00:00:00.000Z', expiresAt: null, lastUsedAt: null }] });
  await page.onShow();
  assert.equal(page.data.connections[0].expiresLabel, '永久有效');
  page.onUnload();
});

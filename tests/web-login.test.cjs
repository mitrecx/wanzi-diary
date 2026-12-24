const assert = require('node:assert/strict');
const test = require('node:test');
const { loadPage } = require('./helpers/page.cjs');

const requestId = 'a'.repeat(32);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('扫码只标记待确认，用户明确点击后才批准电脑登录，不改变云同步设置', async () => {
  const calls = [];
  const page = loadPage('pages/web-login/web-login.js', { getServerApi: () => ({
    scanWebLogin: async id => { calls.push(['scan', id]); return { origin: 'https://diary.test', expiresAt: new Date(Date.now() + 120000).toISOString() }; },
    decideWebLogin: async (id, confirm) => { calls.push(['decision', id, confirm]); }
  }) });
  page.onLoad({ scene: requestId });
  await tick();
  assert.equal(page.data.origin, 'https://diary.test');
  assert.equal(calls.length, 1);
  page.onConfirm();
  await tick();
  assert.deepEqual(calls[1], ['decision', requestId, true]);
  assert.equal(page.data.state, 'confirmed');
  page.onConfirm();
  assert.equal(calls.length, 2);
});

test('取消电脑登录发送拒绝；损坏或过期请求不能批准', async () => {
  const calls = [];
  const app = { getServerApi: () => ({ scanWebLogin: async () => ({ origin: 'https://diary.test', expiresAt: new Date(Date.now() + 120000).toISOString() }), decideWebLogin: async (id, confirm) => calls.push(confirm) }) };
  const cancelled = loadPage('pages/web-login/web-login.js', app);
  cancelled.onLoad({ scene: requestId }); await tick(); cancelled.onCancel(); await tick();
  assert.deepEqual(calls, [false]); assert.equal(cancelled.data.state, 'cancelled');
  const invalid = loadPage('pages/web-login/web-login.js', app);
  invalid.onLoad({ scene: 'bad-request' }); invalid.onConfirm();
  assert.ok(invalid.data.error); assert.equal(calls.length, 1);
  const expired = loadPage('pages/web-login/web-login.js', app);
  expired.onLoad({ scene: requestId }); await tick(); expired._expiresAt = 0; expired.onConfirm();
  assert.match(expired.data.error, /过期/); assert.equal(calls.length, 1);
});

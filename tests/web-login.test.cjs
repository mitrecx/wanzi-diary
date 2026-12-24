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
  assert.equal(invalid.data.state, 'scan'); assert.equal(invalid.data.error, ''); assert.equal(calls.length, 1);
  const expired = loadPage('pages/web-login/web-login.js', app);
  expired.onLoad({ scene: requestId }); await tick(); expired._expiresAt = 0; expired.onConfirm();
  assert.match(expired.data.error, /过期/); assert.equal(calls.length, 1);
});

test('小程序内扫码只接受日记网站的短期登录地址，扫码后仍需明确确认', async () => {
  const calls = [];
  const id = 'b'.repeat(32);
  const page = loadPage('pages/web-login/web-login.js', { getServerApi: () => ({
    scanWebLogin: async requestId => { calls.push(['scan', requestId]); return { origin: 'https://jo.mitrecx.top', expiresAt: new Date(Date.now() + 120000).toISOString() }; },
    decideWebLogin: async (requestId, confirm) => { calls.push(['decision', requestId, confirm]); }
  }) }, {
    scanCode(options) {
      assert.equal(options.onlyFromCamera, true);
      assert.equal(JSON.stringify(options.scanType), '["qrCode"]');
      options.success({ result: `https://jo.mitrecx.top/wanzi-login/${id}` });
    }
  });
  page.onLoad({});
  page.onScan();
  await tick();
  assert.deepEqual(calls, [['scan', id]]);
  assert.equal(page.data.state, 'waiting');
  assert.equal(page.data.origin, 'https://jo.mitrecx.top');
  page.onConfirm();
  await tick();
  assert.deepEqual(calls[1], ['decision', id, true]);
});

test('小程序拒绝其他网站、带查询参数和无效请求号的二维码', async () => {
  const results = [
    'https://attacker.test/wanzi-login/' + 'a'.repeat(32),
    'https://jo.mitrecx.top/wanzi-login/' + 'a'.repeat(32) + '?next=attacker',
    'https://jo.mitrecx.top/wanzi-login/not-valid'
  ];
  let scans = 0;
  for (const result of results) {
    const page = loadPage('pages/web-login/web-login.js', { getServerApi: () => ({ scanWebLogin: async () => { scans += 1; } }) }, { scanCode(options) { options.success({ result }); } });
    page.onLoad({});
    page.onScan();
    await tick();
    assert.match(page.data.error, /一万字日记网页/);
  }
  assert.equal(scans, 0);
});

test('登录确认页模板按状态渲染扫码、核对、待确认与出错视图', () => {
  const path = require('node:path');
  const { wxmlToJs } = require('miniprogram-compiler');
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  const hadGwx = Object.prototype.hasOwnProperty.call(globalThis, '$gwx');
  const previousGwx = globalThis.$gwx;
  try {
    if (!hadWindow) globalThis.window = globalThis;
    const gwx = new Function('global', wxmlToJs(path.resolve(__dirname, '../miniprogram')))({});
    const render = gwx('pages/web-login/web-login.wxml');
    const text = data => {
      const parts = [];
      const walk = node => {
        if (!node) return;
        if (typeof node === 'string') parts.push(node);
        else if (Array.isArray(node)) node.forEach(walk);
        else if (node.children) walk(node.children);
      };
      walk(render(data));
      return parts.join(' ');
    };
    const base = { loading: false, working: false, origin: '', error: '', state: 'scan' };
    const scanView = text(base);
    assert.match(scanView, /扫描电脑二维码/);
    assert.doesNotMatch(scanView, /正在核对登录请求|确认登录电脑端|重新扫描/);
    const loadingView = text({ ...base, loading: true, state: 'waiting' });
    assert.match(loadingView, /正在核对登录请求/);
    assert.doesNotMatch(loadingView, /确认登录电脑端|扫描电脑二维码|回到日记本/);
    const waitingView = text({ ...base, state: 'waiting', origin: 'https://jo.mitrecx.top' });
    assert.match(waitingView, /确认登录电脑端/);
    assert.match(waitingView, /https:\/\/jo\.mitrecx\.top/);
    assert.doesNotMatch(waitingView, /正在核对登录请求/);
    const errorView = text({ ...base, state: 'waiting', error: '请求已过期' });
    assert.match(errorView, /请求已过期/);
    assert.match(errorView, /重新扫描/);
    assert.doesNotMatch(errorView, /确认登录电脑端/);
  } finally {
    if (hadWindow) globalThis.window = previousWindow; else delete globalThis.window;
    if (hadGwx) globalThis.$gwx = previousGwx; else delete globalThis.$gwx;
  }
});

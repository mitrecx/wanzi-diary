const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServerApi } = require('../miniprogram/lib/server-api');
const { createMemoryStorage } = require('./helpers/storage.cjs');

test('未配置云端地址时，不发起微信登录或真实网络请求', async () => {
  let logins = 0;
  const platform = {
    login(options) { logins += 1; options.success({ code: 'no-server-configured' }); },
    request() { assert.fail('未配置地址不能发起请求'); }
  };
  const api = createServerApi({ platform, storage: createMemoryStorage() });
  await assert.rejects(api.authenticate(), { code: 'NOT_CONFIGURED' });
  assert.equal(logins, 0);
});

test('微信登录只发送 code，使用服务器签发的令牌同步，客户端不携带 AppSecret', async () => {
  const calls = [];
  const platform = {
    login(options) { options.success({ code: 'one-time-code' }); },
    request(options) {
      calls.push(options);
      options.success({ statusCode: 200, data: options.url.endsWith('/auth/wechat') ? { userId: 'internal-user', token: 'opaque-server-session', expiresAt: '2099-01-01T00:00:00.000Z' } : { entries: [], cursor: 0, hasMore: false } });
    }
  };
  const api = createServerApi({ platform, storage: createMemoryStorage(), baseUrl: 'https://example.com/wanzi-api/v1' });
  await api.authenticate();
  await api.pull(0);
  assert.deepEqual(calls[0].data, { code: 'one-time-code' });
  assert.equal(calls[1].header.Authorization, 'Bearer opaque-server-session');
  assert.equal(calls[1].url, 'https://example.com/wanzi-api/v1/sync/pull');
  assert.equal(JSON.stringify(calls).includes('AppSecret'), false);
});

test('过期令牌被移除，下一次同步重新取得微信登录身份', async () => {
  let logins = 0;
  let rejectNext = true;
  const platform = {
    login(options) { logins += 1; options.success({ code: 'new-code' }); },
    request(options) {
      if (options.url.endsWith('/auth/wechat')) options.success({ statusCode: 200, data: { userId: 'same-user', token: 'token-' + logins, expiresAt: '2099-01-01T00:00:00.000Z' } });
      else if (rejectNext) { rejectNext = false; options.success({ statusCode: 401, data: { error: { code: 'UNAUTHORIZED', message: '登录已过期' } } }); }
      else options.success({ statusCode: 200, data: { entries: [], cursor: 0, hasMore: false } });
    }
  };
  const storage = createMemoryStorage();
  const api = createServerApi({ platform, storage, baseUrl: 'https://example.com/v1' });
  await api.authenticate();
  await assert.rejects(api.pull(0), { code: 'UNAUTHORIZED' });
  await api.authenticate();
  await api.pull(0);
  assert.equal(logins, 2);
});

test('请求只上传正式记录字段与附件引用，保留服务端返回的版本', async () => {
  let received;
  const remote = { id: 'diary:2026-12-23', revision: 2, deleted: false };
  const platform = { request(options) {
    received = options.data;
    options.success({ statusCode: 409, data: { error: { code: 'CONFLICT', message: '有新版本' }, current: remote } });
  } };
  const api = createServerApi({ platform, storage: createMemoryStorage(), baseUrl: 'https://example.com/v1' });
  await assert.rejects(api.push({ mutationId: 'operation-123', entryId: remote.id, baseRevision: 1, deleted: false, entry: { id: remote.id, revision: 9, updatedAt: 'local-time', type: 'diary', date: '2026-12-23', content: '私密文字', title: '', mood: '', place: '上海市 黄浦区', weather: '晴 20°C', attachments: [{ id: 'photo-1234567890abcdef', width: 120, height: 80 }], createdAt: '2026-12-23T00:00:00.000Z' } }), error => error.code === 'CONFLICT' && error.current.revision === 2);
  assert.equal(received.entry.id, undefined);
  assert.equal(received.entry.revision, undefined);
  assert.equal(received.entry.content, '私密文字');
  assert.equal(received.entry.place, '上海市 黄浦区');
  assert.equal(received.entry.weather, '晴 20°C');
  assert.deepEqual(received.entry.attachments, [{ id: 'photo-1234567890abcdef', width: 120, height: 80 }]);
});

test('正式客户端拒绝明文 HTTP；开发工具本机联调可使用回环地址', () => {
  assert.throws(() => createServerApi({ platform: {}, storage: createMemoryStorage(), baseUrl: 'http://example.com/v1' }), { code: 'INVALID_SERVER' });
  assert.throws(() => createServerApi({ platform: {}, storage: createMemoryStorage(), baseUrl: 'http://127.0.0.1:8864/v1' }), { code: 'INVALID_SERVER' });
  const platform = { getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }), getDeviceInfo: () => ({ platform: 'devtools' }) };
  assert.equal(createServerApi({ platform, storage: createMemoryStorage(), baseUrl: 'http://127.0.0.1:8864/v1' }).isConfigured(), true);
});

test('微信域名拦截被识别为配置问题，不误报为普通断网或承诺联网后自动同步', async () => {
  for (const failure of [{ errMsg: 'request:fail url not in domain list' }, { errMsg: 'request:fail', errno: 600002 }]) {
    const api = createServerApi({
      platform: {
        login(options) { options.success({ code: 'one-time-code' }); },
        request(options) { options.fail(failure); }
      },
      storage: createMemoryStorage(),
      baseUrl: 'https://example.com/v1'
    });
    await assert.rejects(api.authenticate(), error => {
      assert.equal(error.code, 'DOMAIN_NOT_ALLOWED');
      assert.match(error.message, /微信.*连接云端服务/);
      assert.doesNotMatch(error.message, /联网后会继续|url not in domain list/);
      return true;
    });
  }
});

test('连接失败保留可重试的网络错误，不泄露平台原始信息或承诺未开启的自动同步', async () => {
  const api = createServerApi({
    platform: { request(options) { options.fail({ errMsg: 'request:fail private-platform-details' }); } },
    storage: createMemoryStorage(),
    baseUrl: 'https://example.com/v1'
  });
  await assert.rejects(api.pull(0), error => {
    assert.equal(error.code, 'NETWORK');
    assert.match(error.message, /重试/);
    assert.doesNotMatch(error.message, /private-platform-details|联网后会继续/);
    return true;
  });
});

test('MCP 连接管理先登录，创建和撤销只提交连接字段', async () => {
  const calls = [];
  const identifier = '11111111-1111-4111-8111-111111111111';
  const platform = {
    login(options) { options.success({ code: 'mcp-management-code' }); },
    request(options) {
      calls.push(options);
      const data = options.url.endsWith('/auth/wechat') ? { userId: 'owner-one', token: 'application-session', expiresAt: '2099-01-01T00:00:00.000Z' } : options.method === 'GET' ? { configured: true, url: 'https://example.com/mcp/', connections: [] } : options.method === 'POST' ? { connection: { id: identifier }, token: 'wzmcp_test-only-secret', url: 'https://example.com/mcp/' } : null;
      options.success({ statusCode: options.method === 'DELETE' ? 204 : 200, data });
    }
  };
  const api = createServerApi({ platform, storage: createMemoryStorage(), baseUrl: 'https://example.com/v1' });
  assert.equal((await api.listMcpConnections()).configured, true);
  assert.equal((await api.createMcpConnection('我的助手')).connection.id, identifier);
  await api.revokeMcpConnection(identifier);
  assert.equal(calls[0].url, 'https://example.com/v1/auth/wechat');
  assert.deepEqual(calls[2].data, { name: '我的助手' });
  assert.equal(calls[3].url, 'https://example.com/v1/mcp/connections/' + identifier);
  assert.equal(calls[3].method, 'DELETE');
  assert.ok(calls.slice(1).every(call => call.header.Authorization === 'Bearer application-session'));
  const count = calls.length;
  await assert.rejects(api.revokeMcpConnection('../auth/session'), { code: 'INVALID_CONNECTION' });
  assert.equal(calls.length, count);
});

test('天气接口使用登录会话并校验坐标', async () => {
  const calls = [];
  const platform = {
    login(options) { options.success({ code: 'weather-code' }); },
    request(options) {
      calls.push(options);
      options.success({ statusCode: 200, data: options.url.endsWith('/auth/wechat') ? { userId: 'owner-one', token: 'application-session', expiresAt: '2099-01-01T00:00:00.000Z' } : { place: '上海市 黄浦区', weather: '晴 20°C' } });
    }
  };
  const api = createServerApi({ platform, storage: createMemoryStorage(), baseUrl: 'https://example.com/v1' });
  const result = await api.getWeather(31.2314, 121.4737);
  assert.equal(result.weather, '晴 20°C');
  assert.equal(calls[1].url, 'https://example.com/v1/weather?lat=31.2314&lon=121.4737');
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].header.Authorization, 'Bearer application-session');
  const count = calls.length;
  await assert.rejects(api.getWeather(NaN, 0), { code: 'INVALID_LOCATION' });
  assert.equal(calls.length, count);
});

test('图片使用原样二进制上传并带认证，下载使用带认证的文件请求', async () => {
  const calls = [];
  let download;
  const platform = {
    login(options) { options.success({ code: 'media-code' }); },
    request(options) {
      calls.push(options);
      if (options.url.endsWith('/auth/wechat')) options.success({ statusCode: 200, data: { userId: 'media-user', token: 'media-token', expiresAt: '2099-01-01T00:00:00.000Z' } });
      else options.success({ statusCode: 200, data: { id: 'photo-1234567890abcdef', width: 120, height: 80 } });
    },
    downloadFile(options) { download = options; options.success({ statusCode: 200, tempFilePath: '/tmp/downloaded.jpg' }); }
  };
  const storage = createMemoryStorage();
  const api = createServerApi({ platform, storage, baseUrl: 'https://example.com/v1' });
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer;
  const result = await api.uploadMedia('photo-1234567890abcdef', bytes, 'image/jpeg');
  assert.equal(result.width, 120);
  const upload = calls[1];
  assert.equal(upload.method, 'PUT');
  assert.equal(upload.url, 'https://example.com/v1/media/photo-1234567890abcdef');
  assert.equal(upload.data, bytes);
  assert.equal(upload.header['Content-Type'], 'image/jpeg');
  assert.equal(upload.header.Authorization, 'Bearer media-token');
  const path = await api.downloadMedia('photo-1234567890abcdef', 'thumb');
  assert.equal(path, '/tmp/downloaded.jpg');
  assert.equal(download.url, 'https://example.com/v1/media/photo-1234567890abcdef?variant=thumb');
  assert.equal(download.header.Authorization, 'Bearer media-token');
});

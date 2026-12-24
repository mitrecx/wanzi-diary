const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServerApi } = require('../miniprogram/lib/server-api');
const { createMemoryStorage } = require('./helpers/storage.cjs');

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

test('请求只上传正式记录字段，版本冲突保留服务端返回的版本供用户选择', async () => {
  let received;
  const remote = { id: 'diary:2026-12-23', revision: 2, deleted: false };
  const platform = { request(options) {
    received = options.data;
    options.success({ statusCode: 409, data: { error: { code: 'CONFLICT', message: '有新版本' }, current: remote } });
  } };
  const api = createServerApi({ platform, storage: createMemoryStorage(), baseUrl: 'https://example.com/v1' });
  await assert.rejects(api.push({ mutationId: 'operation-123', entryId: remote.id, baseRevision: 1, deleted: false, entry: { id: remote.id, revision: 9, updatedAt: 'local-time', type: 'diary', date: '2026-12-23', content: '私密文字', title: '', mood: '', createdAt: '2026-12-23T00:00:00.000Z' } }), error => error.code === 'CONFLICT' && error.current.revision === 2);
  assert.equal(received.entry.id, undefined);
  assert.equal(received.entry.revision, undefined);
  assert.equal(received.entry.content, '私密文字');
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

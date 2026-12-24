import { afterEach, expect, it, vi } from 'vitest';
import { Api } from '../src/api';

afterEach(() => vi.unstubAllGlobals());
it('每次同步发送同源 Cookie、CSRF 和固定账号绑定，不把凭据放入 URL', async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ entries: [], cursor: 0, hasMore: false }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  const api = new Api(); api.csrfToken = 'csrf-private'; api.userId = 'alice'; await api.pull(0);
  const [url, options] = fetch.mock.calls[0];
  expect(url).not.toContain('csrf-private'); expect(url).not.toContain('alice');
  expect(options.credentials).toBe('same-origin'); expect(options.cache).toBe('no-store');
  expect(options.headers['X-Wanzi-CSRF']).toBe('csrf-private'); expect(options.headers['X-Wanzi-User']).toBe('alice');
});
it('账号变化不能更新当前页面的身份，网络错误与服务器冲突保留可处理状态', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ userId: '22222222-2222-4222-8222-222222222222', csrfToken: 'new', expiresAt: new Date(Date.now() + 3600000).toISOString() }))));
  const api = new Api(); api.userId = '11111111-1111-4111-8111-111111111111';
  await expect(api.session(api.userId)).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
  expect(api.userId).toBe('11111111-1111-4111-8111-111111111111');
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('failed'); }));
  await expect(api.pull(0)).rejects.toMatchObject({ code: 'NETWORK' });
});
it('重新扫码时换成另一微信账号，领取结果不能改变原页面的请求身份', async () => {
  const bob = { userId: '22222222-2222-4222-8222-222222222222', csrfToken: 'bob-csrf', expiresAt: new Date(Date.now() + 3600000).toISOString() };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(bob))));
  const api = new Api(); api.userId = '11111111-1111-4111-8111-111111111111'; api.csrfToken = 'alice-csrf';
  await expect(api.claim('request-id', api.userId)).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
  expect(api.userId).toBe('11111111-1111-4111-8111-111111111111');
  expect(api.csrfToken).toBe('alice-csrf');
});
it('MCP 连接管理使用同源接口、携带 CSRF 并拒绝非法连接标识', async () => {
  const identifier = '11111111-1111-4111-8111-111111111111';
  const fetch = vi.fn(async (url, options) => {
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    if (options.method === 'POST') return new Response(JSON.stringify({ connection: { id: identifier, name: '我的助手', createdAt: '2026-12-24T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', lastUsedAt: null }, token: 'wzmcp_test', url: 'https://diary.test/wanzi-api/mcp/' }), { status: 201 });
    return new Response(JSON.stringify({ configured: true, url: 'https://diary.test/wanzi-api/mcp/', connections: [] }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetch);
  const api = new Api(); api.csrfToken = 'csrf-private'; api.userId = 'alice';
  const listing = await api.listMcpConnections();
  expect(listing.configured).toBe(true);
  const created = await api.createMcpConnection('我的助手');
  expect(created.token).toBe('wzmcp_test');
  await api.revokeMcpConnection(identifier);
  expect(fetch.mock.calls[0][0]).toBe('/wanzi-api/v1/mcp/connections');
  expect(fetch.mock.calls[1][0]).toBe('/wanzi-api/v1/mcp/connections');
  expect(fetch.mock.calls[1][1].method).toBe('POST');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ name: '我的助手' });
  expect(fetch.mock.calls[2][0]).toBe(`/wanzi-api/v1/mcp/connections/${identifier}`);
  expect(fetch.mock.calls[2][1].method).toBe('DELETE');
  for (const [, options] of fetch.mock.calls) {
    expect(options.headers['X-Wanzi-CSRF']).toBe('csrf-private');
    expect(options.headers['X-Wanzi-User']).toBe('alice');
    expect(options.credentials).toBe('same-origin');
  }
  const count = fetch.mock.calls.length;
  await expect(api.revokeMcpConnection('../auth/session')).rejects.toMatchObject({ code: 'INVALID_CONNECTION' });
  expect(fetch.mock.calls.length).toBe(count);
});

it('获取天气使用同源接口并携带 CSRF 与账号绑定', async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ place: '上海市 黄浦区', weather: '晴 20°C' }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  const api = new Api(); api.csrfToken = 'csrf-private'; api.userId = 'alice';
  const result = await api.weather(31.2314, 121.4737);
  expect(result.place).toBe('上海市 黄浦区');
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe('/wanzi-api/v1/weather?lat=31.2314&lon=121.4737');
  expect(options.headers['X-Wanzi-CSRF']).toBe('csrf-private');
  expect(options.headers['X-Wanzi-User']).toBe('alice');
});

it('图片上传使用同源原始 Blob 并携带 CSRF 和账号绑定，下载不暴露公开地址', async () => {
  const id = 'photo-1234567890abcdef';
  const fetch = vi.fn(async (url, options) => {
    if (options.method === 'PUT') return new Response(JSON.stringify({ id, width: 120, height: 80 }), { status: 200 });
    return new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }), { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
  });
  vi.stubGlobal('fetch', fetch);
  const api = new Api(); api.csrfToken = 'csrf-private'; api.userId = 'alice';
  const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
  expect(await api.uploadMedia(id, blob)).toEqual({ id, width: 120, height: 80 });
  expect(fetch.mock.calls[0][0]).toBe(`/wanzi-api/v1/media/${id}`);
  expect(fetch.mock.calls[0][1].method).toBe('PUT');
  expect(fetch.mock.calls[0][1].body).toBe(blob);
  expect(fetch.mock.calls[0][1].headers['Content-Type']).toBe('image/jpeg');
  expect(fetch.mock.calls[0][1].headers['X-Wanzi-CSRF']).toBe('csrf-private');
  expect(fetch.mock.calls[0][1].headers['X-Wanzi-User']).toBe('alice');
  expect(fetch.mock.calls[0][1].credentials).toBe('same-origin');
  const downloaded = await api.mediaBlob(id, 'thumb');
  expect(downloaded.type).toBe('image/jpeg');
  expect(fetch.mock.calls[1][0]).toBe(`/wanzi-api/v1/media/${id}?variant=thumb`);
  await expect(api.uploadMedia('../bad', blob)).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT' });
  expect(fetch).toHaveBeenCalledTimes(2);
});

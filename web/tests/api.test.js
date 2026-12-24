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

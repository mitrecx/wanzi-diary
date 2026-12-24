function configuredWebOrigin() {
  const value = process.env.WANZI_DEPLOY_ORIGIN || '';
  let parsed;
  try { parsed = new URL(value); }
  catch { throw new Error('请在部署环境文件中配置有效的 WANZI_DEPLOY_ORIGIN。'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || value.includes('?') || value.includes('#') || /\s/.test(value)) {
    throw new Error('WANZI_DEPLOY_ORIGIN 必须为无凭据、路径和查询参数的 HTTPS 来源。');
  }
  const hostname = parsed.hostname.replace(/\.+$/, '');
  const exampleDomains = ['example.com', 'example.net', 'example.org'];
  if (exampleDomains.includes(hostname) || exampleDomains.some(domain => hostname.endsWith('.' + domain)) || hostname.endsWith('.example') || hostname.endsWith('.invalid')) {
    throw new Error('请将部署配置示例替换为实际站点。');
  }
  return parsed.origin;
}

const webOrigin = configuredWebOrigin();
if (process.argv.includes('--check')) {
  console.log('网页登录联调配置检查通过。');
  process.exit(0);
}

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServerApi } = require('../miniprogram/lib/server-api');
const { createMemoryStorage } = require('../tests/helpers/storage.cjs');
const { connectSimulator, artifacts } = require('./simulator-session.cjs');
const { configuredAppId } = require('./setup-local.cjs');
const config = require('../miniprogram/config');

const report = { startedAt: new Date().toISOString(), version: require('../package.json').version, checks: [], status: 'running', sessionsRevoked: 0 };

function cookieHeader(response) {
  const values = response.headers.getSetCookie ? response.headers.getSetCookie() : [response.headers.get('set-cookie')].filter(Boolean);
  return values.map(value => value.split(';', 1)[0]).join('; ');
}

async function run() {
  const miniProgram = await connectSimulator();
  const storage = createMemoryStorage();
  let browserCookie = '';
  let webSession = null;
  try {
    const account = await miniProgram.evaluate(() => wx.getAccountInfoSync().miniProgram);
    assert.equal(account.appId, configuredAppId());
    assert.equal(account.envVersion, 'develop');

    const start = await fetch(`${config.apiBaseUrl}/web/login`, {
      method: 'POST', headers: { Origin: webOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ remember: false })
    });
    assert.equal(start.status, 200);
    browserCookie = cookieHeader(start);
    const request = await start.json();
    assert.match(request.id, /^[a-f0-9]{32}$/);
    assert.equal(request.scanUrl, `${webOrigin}/wanzi-login/${request.id}`);
    report.checks.push('网页创建短期登录请求与普通二维码地址');

    async function nativeRequest(options) {
      return miniProgram.evaluate(payload => new Promise(resolve => wx.request({
        ...payload,
        success(response) { resolve({ success: true, statusCode: response.statusCode, data: response.data }); },
        fail(error) { resolve({ success: false, errMsg: String(error.errMsg || ''), errno: error.errno }); }
      })), options);
    }

    const platform = {
      login(options) {
        miniProgram.evaluate(() => new Promise((resolve, reject) => wx.login({ timeout: 10000, success: result => resolve({ code: result.code }), fail: reject })))
          .then(result => options.success(result), () => options.fail({ errMsg: 'WeChat login failed' }));
      },
      request(options) {
        const { url, method, data, header, timeout } = options;
        nativeRequest({ url, method, data, header, timeout }).then(result => {
          if (result.success) options.success({ statusCode: result.statusCode, data: result.data });
          else options.fail({ errMsg: result.errMsg, errno: result.errno });
        }, () => options.fail({ errMsg: 'Native request bridge failed' }));
      }
    };
    const api = createServerApi({ platform, storage, baseUrl: config.apiBaseUrl });
    const scanned = await api.scanWebLogin(request.id);
    assert.equal(scanned.origin, webOrigin);
    assert.ok(Date.parse(scanned.expiresAt) > Date.now());
    report.checks.push('真实 wx.login 身份扫描网页二维码');

    const state = await fetch(`${config.apiBaseUrl}/web/login/${request.id}`, { headers: { Cookie: browserCookie } });
    assert.equal(state.status, 200);
    assert.equal((await state.json()).state, 'scanned');
    await api.decideWebLogin(request.id, true);
    report.checks.push('手机明确确认电脑登录');

    const claim = await fetch(`${config.apiBaseUrl}/web/login/${request.id}/claim`, { method: 'POST', headers: { Origin: webOrigin, Cookie: browserCookie, 'Content-Type': 'application/json' } });
    assert.equal(claim.status, 200);
    browserCookie = cookieHeader(claim);
    const session = await claim.json();
    webSession = session;
    assert.ok(session.userId && session.csrfToken && Date.parse(session.expiresAt) > Date.now());
    const current = await fetch(`${config.apiBaseUrl}/web/session`, { headers: { Cookie: browserCookie } });
    assert.equal(current.status, 200);
    assert.equal((await current.json()).userId, session.userId);
    report.checks.push('原浏览器一次性领取 Cookie 会话');

    const logout = await fetch(`${config.apiBaseUrl}/auth/session`, { method: 'DELETE', headers: { Origin: webOrigin, Cookie: browserCookie, 'X-Wanzi-CSRF': session.csrfToken, 'X-Wanzi-User': session.userId } });
    assert.equal(logout.status, 204);
    webSession = null;
    report.sessionsRevoked += 1;
    const expired = await fetch(`${config.apiBaseUrl}/web/session`, { headers: { Cookie: browserCookie } });
    assert.equal(expired.status, 401);
    report.checks.push('退出撤销网页登录会话');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
    throw error;
  } finally {
    try {
      if (webSession) {
        try {
          const response = await fetch(`${config.apiBaseUrl}/auth/session`, { method: 'DELETE', headers: { Origin: webOrigin, Cookie: browserCookie, 'X-Wanzi-CSRF': webSession.csrfToken, 'X-Wanzi-User': webSession.userId } });
          if (response.status === 204) report.sessionsRevoked += 1;
          else throw new Error('Web session revocation failed');
          webSession = null;
        } catch (error) {
          report.status = 'failed';
          report.cleanupError = report.cleanupError || '网页临时会话未撤销';
          process.exitCode = 1;
        }
      }
      const miniSession = storage.get('wanzi:v1:sync:session');
      if (miniSession) {
        try {
          const revoked = await miniProgram.evaluate(payload => new Promise(resolve => wx.request({
            url: payload.url, method: 'DELETE', header: { Authorization: `Bearer ${payload.token}` },
            success(response) { resolve(response.statusCode); }, fail() { resolve(0); }
          })), { url: `${config.apiBaseUrl}/auth/session`, token: miniSession.token });
          if (revoked === 204) report.sessionsRevoked += 1;
          else throw new Error('Mini program session revocation failed');
        } catch (error) {
          report.status = 'failed';
          report.cleanupError = report.cleanupError || '小程序临时会话未撤销';
          process.exitCode = 1;
        }
      }
    } finally {
      report.finishedAt = new Date().toISOString();
      fs.writeFileSync(path.join(artifacts, `web-login-live-v${report.version}.json`), JSON.stringify(report, null, 2));
      try { await miniProgram.disconnect(); } catch (error) {}
      console.log(JSON.stringify(report));
    }
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });

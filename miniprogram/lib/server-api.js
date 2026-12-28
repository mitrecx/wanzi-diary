const { DiaryError } = require('./diary-store');

const SESSION_KEY = 'wanzi:v1:sync:session';

function createServerApi({ platform, storage, baseUrl = '' }) {
  const address = baseUrl.replace(/\/+$/, '');
  const local = /^http:\/\/127\.0\.0\.1:\d+\/[a-zA-Z0-9/_-]*$/.test(address);
  const development = platform.getAccountInfoSync && platform.getDeviceInfo && platform.getAccountInfoSync().miniProgram.envVersion === 'develop' && platform.getDeviceInfo().platform === 'devtools';
  if (address && !/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/[a-zA-Z0-9/_-]*$/.test(address) && !(local && development)) throw new DiaryError('INVALID_SERVER', '同步服务器必须使用 HTTPS 地址。');
  let session;
  let loginPromise;

  function currentSession() {
    if (!session) {
      const stored = storage.get(SESSION_KEY);
      if (stored && stored.server === address && typeof stored.token === 'string' && typeof stored.userId === 'string' && Date.parse(stored.expiresAt) > Date.now() + 60000) session = stored;
    }
    if (session && Date.parse(session.expiresAt) <= Date.now() + 60000) session = null;
    return session;
  }

  function request(path, method, data, authenticated = true) {
    if (!address) return Promise.reject(new DiaryError('NOT_CONFIGURED', '云端服务尚未配置。'));
    const identity = currentSession();
    return new Promise((resolve, reject) => platform.request({
      url: address + path, method, data, timeout: 15000,
      header: { 'Content-Type': 'application/json', ...(authenticated && identity ? { Authorization: `Bearer ${identity.token}` } : {}) },
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) { resolve(response.data); return; }
        if (response.statusCode === 401) {
          session = null;
          try { storage.remove(SESSION_KEY); } catch (failure) {}
        }
        const payload = response.data && typeof response.data === 'object' ? response.data : {};
        const error = new DiaryError(payload.error && payload.error.code || 'SERVER_ERROR', payload.error && payload.error.message || '服务器暂时无法同步，记录仍会保留。');
        if (payload.current) error.current = payload.current;
        reject(error);
      },
      fail(failure) {
        const domainDenied = Boolean(failure && (failure.errno === 600002 || /url not in domain list/i.test(String(failure.errMsg || ''))));
        reject(new DiaryError(domainDenied ? 'DOMAIN_NOT_ALLOWED' : 'NETWORK', domainDenied ? '微信尚未允许连接云端服务，暂时无法同步。记录仍会保留，请联系应用维护者。' : '暂时无法连接同步服务器，记录仍会保留，请检查网络后重试。'));
      }
    }));
  }

  async function login() {
    const code = await new Promise((resolve, reject) => platform.login({
      timeout: 10000,
      success(result) { if (result.code) resolve(result.code); else reject(new DiaryError('LOGIN_FAILED', '微信登录没有完成，请稍后重试。')); },
      fail() { reject(new DiaryError('LOGIN_FAILED', '暂时无法完成微信登录，请稍后重试。')); }
    }));
    const identity = await request('/auth/wechat', 'POST', { code }, false);
    if (!identity || typeof identity.token !== 'string' || !identity.token || typeof identity.userId !== 'string' || !identity.userId || !(Date.parse(identity.expiresAt) > Date.now())) throw new DiaryError('LOGIN_FAILED', '服务器登录结果不正确，请稍后重试。');
    const stored = { ...identity, server: address };
    try { storage.set(SESSION_KEY, stored); }
    catch (failure) { throw new DiaryError('SYNC_STORAGE', '无法保存登录状态，请检查本机存储空间。'); }
    session = stored;
    return { userId: identity.userId };
  }

  function authenticate() {
    if (!address) return Promise.reject(new DiaryError('NOT_CONFIGURED', '云端服务尚未配置，记录仍会保留。'));
    const identity = currentSession();
    if (identity) return Promise.resolve({ userId: identity.userId });
    if (!loginPromise) loginPromise = login().finally(() => { loginPromise = null; });
    return loginPromise;
  }

  function push(operation) {
    let entry = null;
    if (operation.entry) {
      const { type, date, title, content, place, weather, createdAt, attachments } = operation.entry;
      entry = { type, date, title, content, place: place || '', weather: weather || '', createdAt };
      if (Array.isArray(attachments)) entry.attachments = attachments.map(item => ({ id: item.id, width: item.width, height: item.height }));
    }
    return request('/sync/push', 'POST', { mutationId: operation.mutationId, entryId: operation.entryId, baseRevision: operation.baseRevision, deleted: operation.deleted, entry });
  }

  function pushGoal(operation) {
    const payload = { mutationId: operation.mutationId, entityKind: operation.entityKind, entityId: operation.entityId, baseRevision: operation.baseRevision, deleted: operation.deleted };
    if (operation.goal) payload.goal = operation.goal;
    if (operation.review) payload.review = operation.review;
    return request('/goals/sync/push', 'POST', payload);
  }

  function pullGoals(cursor) { return request('/goals/sync/pull', 'GET', { after: cursor, limit: 50 }); }

  function uploadMedia(id, bytes, contentType = 'image/jpeg') {
    return authenticate().then(() => new Promise((resolve, reject) => {
      const identity = currentSession();
      if (!address || !identity) { reject(new DiaryError('NOT_CONFIGURED', '云端服务尚未配置。')); return; }
      platform.request({
        url: address + `/media/${encodeURIComponent(id)}`, method: 'PUT', data: bytes, timeout: 60000,
        header: { 'Content-Type': contentType, Authorization: `Bearer ${identity.token}` },
        success(response) {
          if (response.statusCode >= 200 && response.statusCode < 300) { resolve(response.data); return; }
          if (response.statusCode === 401) { session = null; try { storage.remove(SESSION_KEY); } catch (failure) {} }
          const payload = response.data && typeof response.data === 'object' ? response.data : {};
          reject(new DiaryError(payload.error && payload.error.code || 'UPLOAD_FAILED', payload.error && payload.error.message || '图片上传失败，稍后会自动重试。'));
        },
        fail() { reject(new DiaryError('NETWORK', '暂时无法上传图片，图片仍保存在本机，请检查网络后重试。')); }
      });
    }));
  }

  function downloadMedia(id, variant = 'thumb') {
    return authenticate().then(() => new Promise((resolve, reject) => {
      const identity = currentSession();
      if (!address || !identity) { reject(new DiaryError('NOT_CONFIGURED', '云端服务尚未配置。')); return; }
      if (!platform.downloadFile) { reject(new DiaryError('DOWNLOAD_UNAVAILABLE', '当前环境不支持读取云端图片。')); return; }
      platform.downloadFile({
        url: address + `/media/${encodeURIComponent(id)}?variant=${variant === 'main' ? 'main' : 'thumb'}`,
        header: { Authorization: `Bearer ${identity.token}` }, timeout: 30000,
        success(response) {
          if (response.statusCode >= 200 && response.statusCode < 300) { resolve(response.tempFilePath); return; }
          if (response.statusCode === 401) { session = null; try { storage.remove(SESSION_KEY); } catch (failure) {} }
          reject(new DiaryError('MEDIA_DOWNLOAD_FAILED', '图片暂时无法读取，请稍后重试。'));
        },
        fail() { reject(new DiaryError('NETWORK', '暂时无法下载图片，请检查网络后重试。')); }
      });
    }));
  }

  async function scanWebLogin(id) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new DiaryError('INVALID_LOGIN', '电脑登录请求不正确，请重新扫码。');
    await authenticate();
    return request(`/web/login/${id}/scan`, 'GET');
  }

  async function decideWebLogin(id, confirm) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new DiaryError('INVALID_LOGIN', '电脑登录请求不正确，请重新扫码。');
    await authenticate();
    return request(`/web/login/${id}/decision`, 'POST', { confirm });
  }

  async function getWeather(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new DiaryError('INVALID_LOCATION', '位置信息不正确。');
    await authenticate();
    return request(`/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, 'GET');
  }

  async function listMcpConnections() {
    await authenticate();
    return request('/mcp/connections', 'GET');
  }

  async function createMcpConnection(name) {
    await authenticate();
    return request('/mcp/connections', 'POST', { name });
  }

  async function revokeMcpConnection(id) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw new DiaryError('INVALID_CONNECTION', '连接标识不正确，请刷新后重试。');
    await authenticate();
    return request(`/mcp/connections/${id}`, 'DELETE');
  }

  return { isConfigured: () => Boolean(address), authenticate, push, pushGoal, pull: cursor => request('/sync/pull', 'GET', { after: cursor, limit: 50 }), pullGoals, uploadMedia, downloadMedia, scanWebLogin, decideWebLogin, getWeather, listMcpConnections, createMcpConnection, revokeMcpConnection };
}

module.exports = { createServerApi };

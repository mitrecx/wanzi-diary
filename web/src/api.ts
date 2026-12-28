import { DiaryError } from './domain';
import { mediaIdPattern } from './domain';
import type { Attachment, Entry, Kind, LoginRequest, McpConnections, McpCreated, Mutation, PullPage, Remote, Session } from './domain';
import type { GoalMutation, GoalPullPage, GoalRemote } from './goal-domain';

export const apiBase = (import.meta.env.VITE_API_BASE || '/wanzi-api/v1').replace(/\/+$/, '');
if (!apiBase.startsWith('/') || apiBase.startsWith('//') || apiBase.includes('..') || /[?#]/.test(apiBase)) throw new Error('API 必须使用同源路径。');

export class Api {
  csrfToken = '';
  userId = '';
  async request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(apiBase + path, {
        method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(this.csrfToken ? { 'X-Wanzi-CSRF': this.csrfToken } : {}), ...(this.userId ? { 'X-Wanzi-User': this.userId } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new DiaryError('NETWORK', '暂时无法连接云端，文字会保存在此浏览器，联网后重试。');
    }
    const payload = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const error = new DiaryError(payload?.error?.code || 'SERVER_ERROR', payload?.error?.message || '云端暂时不可用，请稍后重试。');
      error.current = payload?.current;
      throw error;
    }
    return payload as T;
  }
  async session(expectedUser = ''): Promise<Session> {
    const session = await this.request<Session>('/web/session');
    if (!session || !/^[a-f0-9-]{36}$/.test(session.userId) || !session.csrfToken || !(Date.parse(session.expiresAt) > Date.now())) throw new DiaryError('INVALID_SESSION', '无法确认登录，请重新扫码。');
    if (expectedUser && expectedUser !== session.userId) throw new DiaryError('ACCOUNT_CHANGED', '当前微信账号与此页面不同。原账号的文字仍保留，请重新登录原账号。');
    this.csrfToken = session.csrfToken;
    this.userId = session.userId;
    return session;
  }
  start(remember: boolean) { return this.request<LoginRequest>('/web/login', 'POST', { remember }); }
  loginState(id: string) { return this.request<{ state: string }>(`/web/login/${id}`); }
  async claim(id: string, expectedUser = '') {
    await this.request<Session>(`/web/login/${id}/claim`, 'POST');
    return this.session(expectedUser);
  }
  pull(cursor: number) { return this.request<PullPage>(`/sync/pull?after=${cursor}&limit=50`); }
  push(mutation: Mutation) { return this.request<{ current: Remote }>('/sync/push', 'POST', mutation); }
  pullGoals(cursor: number) { return this.request<GoalPullPage>(`/goals/sync/pull?after=${cursor}&limit=50`); }
  pushGoal(mutation: GoalMutation) { return this.request<{ current: GoalRemote }>('/goals/sync/push', 'POST', mutation); }
  search(query: string, type: Kind | 'all') { return this.request<{ entries: Entry[]; hasMore: boolean }>('/search', 'POST', { query, type }); }
  weather(lat: number, lon: number) { return this.request<{ place: string; weather: string }>(`/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`); }
  listMcpConnections() { return this.request<McpConnections>('/mcp/connections'); }
  createMcpConnection(name: string) { return this.request<McpCreated>('/mcp/connections', 'POST', { name }); }
  revokeMcpConnection(id: string) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return Promise.reject(new DiaryError('INVALID_CONNECTION', '连接标识不正确，请刷新后重试。'));
    return this.request<null>(`/mcp/connections/${encodeURIComponent(id)}`, 'DELETE');
  }
  logout() { return this.request<void>('/auth/session', 'DELETE'); }
  async uploadMedia(id: string, blob: Blob): Promise<Attachment> {
    if (!mediaIdPattern.test(id)) throw new DiaryError('INVALID_ATTACHMENT', '图片标识不正确。');
    let response: Response;
    try {
      response = await fetch(`${apiBase}/media/${encodeURIComponent(id)}`, {
        method: 'PUT', credentials: 'same-origin', cache: 'no-store', redirect: 'error', body: blob,
        headers: { 'Content-Type': blob.type || 'image/jpeg', ...(this.csrfToken ? { 'X-Wanzi-CSRF': this.csrfToken } : {}), ...(this.userId ? { 'X-Wanzi-User': this.userId } : {}) },
        signal: AbortSignal.timeout(60000),
      });
    } catch { throw new DiaryError('NETWORK', '暂时无法上传图片，图片仍保留在此浏览器，联网后重试。'); }
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new DiaryError(payload?.error?.code || 'UPLOAD_FAILED', payload?.error?.message || '图片上传失败，稍后会重试。');
    if (!payload || typeof payload.width !== 'number' || typeof payload.height !== 'number') throw new DiaryError('UPLOAD_FAILED', '服务器返回的图片信息不正确。');
    return { id, width: payload.width, height: payload.height };
  }
  async mediaBlob(id: string, variant: 'main' | 'thumb'): Promise<Blob> {
    if (!mediaIdPattern.test(id)) throw new DiaryError('INVALID_ATTACHMENT', '图片标识不正确。');
    let response: Response;
    try {
      response = await fetch(`${apiBase}/media/${encodeURIComponent(id)}?variant=${variant}`, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { ...(this.userId ? { 'X-Wanzi-User': this.userId } : {}) },
        signal: AbortSignal.timeout(30000),
      });
    } catch { throw new DiaryError('NETWORK', '暂时无法读取云端图片，请检查网络后重试。'); }
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new DiaryError(payload?.error?.code || 'MEDIA_DOWNLOAD_FAILED', payload?.error?.message || '图片暂时无法读取，请稍后重试。');
    }
    return response.blob();
  }
}

import { Api, apiBase } from './api';
import { DiaryError } from './domain';

export type AiSourceStatus = 'current' | 'updated' | 'deleted';
export type AiEntrySource = { kind?: 'entry'; id: string; type: 'diary' | 'moment'; date: string; title: string; revision: number; status?: AiSourceStatus };
export type AiGoalSource = { kind: 'goal'; id: string; title: string; deadline: string; goalStatus?: 'active' | 'completed' | 'abandoned'; revision: number; checksum?: string; status?: AiSourceStatus };
export type AiSource = AiEntrySource | AiGoalSource;
export type AiFilters = { type: 'all' | 'diary' | 'moment'; startDate: string | null; endDate: string | null };
export type AiTurn = { id: string; conversation_id: string; question: string; answer: string; state: 'queued' | 'running' | 'completed' | 'stopped' | 'error' | 'pending'; stage: string; sources: AiSource[]; filters: AiFilters; used: number; version: number; errorCode: string; coverage: { total?: number; read?: number; imageOnly?: number; complete?: boolean }; createdAt: string };
export type AiConfig = { available: boolean; blocked: boolean; textOnly: boolean };
export type AiQuota = { month: string; limit: number; used: number; reserved: number; pending: number; available: number; resetsAt: string; activeTurn: { id: string; conversationId: string } | null };
export type AiConversation = { id: string; title: string; updatedAt?: string };
export type AiEntry = { id: string; date: string; title: string; content: string; type: 'diary' | 'moment'; revision: number };
export type AiGoal = { id: string; title: string; deadline: string; status: 'active' | 'completed' | 'abandoned'; endedAt: string | null; revision: number; createdAt: string; updatedAt: string };
export type AiGoalReview = { id: string; goalId: string; date: string; content: string; revision: number; createdAt: string; updatedAt: string };
export type AiSourceBody = { entry: AiEntry } | { goal: AiGoal; reviews: AiGoalReview[] };
const prefix = '/web/ai';

export class AssistantApi {
  constructor(private api: Api) {}
  config() { return this.api.request<AiConfig>(prefix + '/config'); }
  quota() { return this.api.request<AiQuota>(prefix + '/quota'); }
  conversations(offset = 0) { return this.api.request<{ conversations: AiConversation[]; hasMore: boolean }>(prefix + '/conversations?offset=' + offset); }
  create() { return this.api.request<AiConversation>(prefix + '/conversations', 'POST', {}); }
  remove(id?: string) { return this.api.request(prefix + '/conversations' + (id ? '/' + id : ''), 'DELETE'); }
  history(id: string, offset = 0) { return this.api.request<{ turns: AiTurn[]; hasMore: boolean }>(prefix + '/conversations/' + id + '?offset=' + offset); }
  submit(id: string, requestId: string, question: string) { return this.api.request<AiTurn>(prefix + '/conversations/' + id + '/turns', 'POST', { requestId, question }); }
  turn(id: string) { return this.api.request<AiTurn>(prefix + '/turns/' + id); }
  cancel(id: string) { return this.api.request(prefix + '/turns/' + id + '/cancel', 'POST', {}); }
  source(id: string) { return this.api.request<AiSourceBody>(prefix + '/sources/' + encodeURIComponent(id)); }

  async watch(id: string, signal: AbortSignal, receive: (turn: AiTurn) => void) {
    const owner = this.api.userId;
    const response = await fetch(apiBase + prefix + '/turns/' + id + '/events', {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'X-Wanzi-User': owner, 'X-Wanzi-CSRF': this.api.csrfToken },
    });
    if (!response.ok || !response.body) throw new DiaryError('AI_STREAM', '回答连接中断，正在恢复原请求，不会重新生成。');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!signal.aborted && this.api.userId === owner) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (frame.startsWith('event: unavailable')) throw new DiaryError('AI_UNAVAILABLE', '会话已失效或对话已删除，请刷新页面。');
          const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
          if (data && !signal.aborted && this.api.userId === owner) receive(JSON.parse(data) as AiTurn);
        }
        if (buffer.length > 2_000_000) throw new Error('回答数据超出限制。');
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}

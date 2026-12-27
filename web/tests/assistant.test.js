import { afterEach, expect, it, vi } from 'vitest';
import { Api } from '../src/api';
import { AssistantApi } from '../src/assistant-api';
import { canonicalPath, parseRoute } from '../src/routes';

afterEach(() => vi.unstubAllGlobals());

it('助手地址刷新后保留会话，而非法标识不会进入私密会话', () => {
  const path = '/assistant/12345678-1234-1234-1234-123456789abc';
  expect(canonicalPath(parseRoute(path))).toBe(path);
  expect(canonicalPath(parseRoute('/assistant'))).toBe('/assistant');
  expect(parseRoute('/assistant/invalid').view).toBe('journal');
});

it('恢复原任务使用账号绑定的流，不重新发起模型任务', async () => {
  const api = new Api();
  api.userId = 'alice';
  api.csrfToken = 'offline-csrf';
  const turn = { id: 'task', version: 2, answer: '虚构回答🙂', state: 'completed' };
  const bytes = new TextEncoder().encode('id: 2\nevent: snapshot\ndata: ' + JSON.stringify(turn) + '\n\n');
  const stream = new ReadableStream({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += 3) controller.enqueue(bytes.slice(offset, offset + 3));
    controller.close();
  } });
  const fetchMock = vi.fn(async () => new Response(stream));
  vi.stubGlobal('fetch', fetchMock);
  const receive = vi.fn();
  await new AssistantApi(api).watch('task', new AbortController().signal, receive);
  expect(receive).toHaveBeenCalledExactlyOnceWith(turn);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toContain('/web/ai/turns/task/events');
  expect(options.headers['X-Wanzi-User']).toBe('alice');
  expect(options.headers['X-Wanzi-CSRF']).toBe('offline-csrf');
  expect(options.cache).toBe('no-store');
  expect(options.body).toBeUndefined();
});

it('换号后丢弃旧账号流中的私密内容', async () => {
  const api = new Api();
  api.userId = 'alice';
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode('event: snapshot\ndata: {"answer":"alice-private"}\n\n'));
    controller.close();
  } });
  vi.stubGlobal('fetch', vi.fn(async () => { api.userId = 'bob'; return new Response(stream); }));
  const receive = vi.fn();
  await new AssistantApi(api).watch('task', new AbortController().signal, receive);
  expect(receive).not.toHaveBeenCalled();
});

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Api } from './api';
import { AssistantApi } from './assistant-api';
import type { AiConfig, AiConversation, AiQuota, AiSourceBody, AiTurn } from './assistant-api';
import { statusLabel } from './goal-domain';
import './assistant.css';

const active = (turn: AiTurn) => turn.state === 'queued' || turn.state === 'running';
const messageOf = (failure: unknown) => failure instanceof Error ? failure.message : '操作未完成，请重试。';
const currentConversation = () => /^\/assistant\/([a-f0-9-]{36})\/?$/.exec(location.pathname)?.[1] || '';
type Confirm = (options: { title: string; text: string; action: () => Promise<void> }) => void;

export function Assistant({ api, userId, confirm, draftChanged }: { api: Api; userId: string; confirm: Confirm; draftChanged: (dirty: boolean, path: string) => void }) {
  const client = useRef(new AssistantApi(api)).current;
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [quota, setQuota] = useState<AiQuota | null>(null);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [moreConversations, setMoreConversations] = useState(false);
  const [conversationId, setConversationId] = useState(currentConversation);
  const [turns, setTurns] = useState<AiTurn[]>([]);
  const [moreTurns, setMoreTurns] = useState(false);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [source, setSource] = useState<AiSourceBody | null>(null);
  const [mobileList, setMobileList] = useState(false);
  const alive = useRef(true);
  const selected = useRef(conversationId);
  selected.current = conversationId;
  const pendingRequest = useRef<{ content: string; id: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const generating = turns.find(active);
  function valid() { return alive.current && api.userId === userId; }
  async function refresh() {
    const [nextConfig, nextQuota, list] = await Promise.all([client.config(), client.quota(), client.conversations()]);
    if (valid()) { setConfig(nextConfig); setQuota(nextQuota); setConversations(list.conversations); setMoreConversations(list.hasMore); }
  }
  function select(id: string) {
    if (question && !window.confirm('还有尚未发送的问题，切换对话将丢弃它。')) return;
    setQuestion(''); setError(''); setTurns([]); setConversationId(id); setMobileList(false);
    history.pushState(null, '', '/assistant' + (id ? '/' + id : ''));
  }
  useEffect(() => {
    alive.current = true;
    void refresh().catch(failure => { if (valid()) setError(messageOf(failure)); }).finally(() => { if (valid()) setLoading(false); });
    const pop = () => {
      if (!location.pathname.startsWith('/assistant')) return;
      const identifier = currentConversation();
      if (identifier !== selected.current) { setConversationId(identifier); setQuestion(''); }
    };
    addEventListener('popstate', pop);
    return () => { alive.current = false; removeEventListener('popstate', pop); };
  }, []);
  useEffect(() => {
    draftChanged(Boolean(question.trim()), '/assistant' + (conversationId ? '/' + conversationId : ''));
    return () => draftChanged(false, '/assistant');
  }, [question, conversationId]);
  useEffect(() => {
    let cancelled = false;
    setSource(null);
    if (!conversationId) { setTurns([]); setMoreTurns(false); return; }
    void client.history(conversationId).then(result => {
      if (!cancelled && valid()) {
        setTurns(previous => {
          const merged = new Map(result.turns.map(turn => [turn.id, turn]));
          for (const turn of previous) if (turn.conversation_id === conversationId && (!merged.has(turn.id) || merged.get(turn.id)!.version < turn.version)) merged.set(turn.id, turn);
          return [...merged.values()].sort((first, second) => first.createdAt.localeCompare(second.createdAt));
        });
        setMoreTurns(result.hasMore);
      }
    }).catch(failure => { if (!cancelled && valid()) setError(messageOf(failure)); });
    return () => { cancelled = true; };
  }, [conversationId]);
  useEffect(() => {
    if (!generating) return;
    const controller = new AbortController();
    const taskId = generating.id;
    void (async () => {
      while (!controller.signal.aborted && valid()) {
        let finished = false;
        try {
          await client.watch(taskId, controller.signal, update => {
            if (!valid() || selected.current !== update.conversation_id) return;
            setTurns(previous => previous.map(turn => turn.id === update.id && turn.version <= update.version ? update : turn));
            finished = !active(update);
          });
          if (finished) { await refresh(); return; }
        } catch (failure) {
          if (controller.signal.aborted || !valid()) return;
          setError(messageOf(failure));
          try {
            const latest = await client.turn(taskId);
            if (!valid() || controller.signal.aborted) return;
            setTurns(previous => previous.map(turn => turn.id === latest.id ? latest : turn));
            if (!active(latest)) { await refresh(); return; }
          } catch { return; }
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    })();
    return () => controller.abort();
  }, [generating?.id]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [turns.at(-1)?.answer, turns.at(-1)?.stage]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (question.trim()) event.preventDefault(); };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [question]);
  async function run(action: () => Promise<void>) {
    setWorking(true); setError('');
    try { await action(); } catch (failure) { if (valid()) setError(messageOf(failure)); }
    finally { if (valid()) setWorking(false); }
  }
  async function send(event: FormEvent) {
    event.preventDefault();
    if (!question.trim() || working || generating) return;
    await run(async () => {
      let identifier = conversationId;
      if (!identifier) {
        const created = await client.create();
        if (!valid()) return;
        identifier = created.id; setConversationId(identifier);
        history.replaceState(null, '', '/assistant/' + identifier);
      }
      const content = JSON.stringify([identifier, question.trim()]);
      if (pendingRequest.current?.content !== content) pendingRequest.current = { content, id: crypto.randomUUID() };
      const result = await client.submit(identifier, pendingRequest.current.id, question.trim());
      if (!valid()) return;
      pendingRequest.current = null; setQuestion('');
      setTurns(previous => [...previous.filter(turn => turn.id !== result.id), result]);
      await refresh();
    });
  }
  const disabled = !config?.available || config.blocked || !quota?.available || Boolean(quota.activeTurn) || working;
  return <section className={'ai-workspace' + (mobileList ? ' ai-show-list' : '')} aria-label="AI 助手">
    <aside className="ai-conversations" aria-label="聊天记录">
      <div className="ai-list-heading"><h2>和记录聊聊</h2><button className="text-button" onClick={() => select('')}>＋ 新对话</button><button className="text-button ai-mobile-toggle" onClick={() => setMobileList(false)}>收起</button></div>
      <p className="ai-scope-note">从写下的日子里，找一点答案。</p>
      <div className="ai-conversation-list">{conversations.map(item => <button key={item.id} className={item.id === conversationId ? 'selected' : ''} onClick={() => select(item.id)}>{item.title}</button>)}</div>
      {moreConversations && <button className="text-button" onClick={() => void run(async () => {
        const result = await client.conversations(conversations.length);
        if (valid()) { setConversations(previous => [...previous, ...result.conversations]); setMoreConversations(result.hasMore); }
      })}>更多对话</button>}
      <div className="ai-list-actions">
        {conversationId && <button className="text-button danger" onClick={() => confirm({ title: '删除这段聊天？', text: '聊天内容会从所有浏览器删除，日记和 Moments 不受影响。已消耗额度不返还。', action: async () => { await client.remove(conversationId); if (valid()) { setQuestion(''); setConversationId(''); setTurns([]); history.replaceState(null, '', '/assistant'); await refresh(); } } })}>删除当前对话</button>}
        {conversations.length > 0 && <button className="text-button danger" onClick={() => confirm({ title: '清空全部聊天？', text: '将删除这个账号的全部 AI 聊天，不删除日记和 Moments，也不退还额度。', action: async () => { await client.remove(); if (valid()) { setQuestion(''); setConversationId(''); setTurns([]); history.replaceState(null, '', '/assistant'); await refresh(); } } })}>清空聊天</button>}
      </div>
    </aside>
    <div className="ai-chat">
      <header className="ai-header"><div><button className="text-button ai-mobile-toggle" onClick={() => setMobileList(value => !value)}>☰ 聊天记录</button><h1>AI 助手</h1><p>基于你的日记与 Moments 回答</p></div>
        {quota && <div className="ai-quota"><strong>{quota.used.toLocaleString()} <span>/ 1,000,000 token</span></strong><progress value={Math.min(quota.limit, quota.used + quota.reserved)} max={quota.limit} aria-label="本月 AI 额度占用" /><small>当前可用 {quota.available.toLocaleString()}{quota.reserved > 0 ? ' · 占用 ' + quota.reserved.toLocaleString() : ''}</small><small>北京时间 {new Date(quota.resetsAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} 重置</small></div>}
      </header>
      {error && <p className="error ai-banner" role="alert">{error}<button className="text-button" onClick={() => void run(refresh)}>刷新状态</button></p>}
      {!loading && !config?.available && <p className="notice ai-banner" role="status">AI 助手尚未开通。中转站地址、模型、密钥及用量兼容性配置完成后即可使用；日记、搜索和同步照常可用。</p>}
      {config?.blocked && <p className="error ai-banner" role="alert">模型用量需要维护者核对，暂时不能继续生成。</p>}
      {quota && quota.used >= quota.limit * 0.8 && <p className="notice ai-banner">本月额度已使用 {Math.floor(quota.used / quota.limit * 100)}%。未使用额度不结转，用尽后等待下月恢复，暂不支持充值。</p>}
      {quota?.pending ? <p className="notice ai-banner">有 {quota.pending.toLocaleString()} token 额度正在等待对账；它是占用量，不是已经确认的实际消耗。</p> : null}
      {quota?.activeTurn && quota.activeTurn.conversationId !== conversationId && <p className="notice ai-banner">这个账号在另一段对话中有回答正在生成。<button className="text-button" onClick={() => select(quota.activeTurn!.conversationId)}>查看原请求</button></p>}
      <div className="ai-messages" aria-live="polite" aria-busy={Boolean(generating)}>
        {loading ? <p className="muted">正在打开助手…</p> : !turns.length && <div className="ai-empty"><span className="eyebrow">写下过，也能再找回</span><h2>最近，你想回顾些什么？</h2><div className="ai-suggestions">{['这个月有哪些让我开心的事？', '找一找我最近提到的旅行计划', '回顾最近一周的日记和 Moments'].map(example => <button key={example} className="secondary" onClick={() => setQuestion(example)}>{example} ↗</button>)}</div></div>}
        {moreTurns && <button className="text-button" onClick={() => void run(async () => {
          const identifier = conversationId; const result = await client.history(identifier, turns.length);
          if (valid() && selected.current === identifier) { setTurns(previous => [...result.turns, ...previous]); setMoreTurns(result.hasMore); }
        })}>加载更早的消息</button>}
        {turns.map(turn => <article key={turn.id} className="ai-turn"><div className="ai-question"><span>你</span><p>{turn.question}</p></div><div className="ai-answer"><span>日记助手</span>{turn.answer && <p>{turn.answer}</p>}<small className={turn.state === 'error' || turn.state === 'pending' ? 'danger' : ''}>{turn.stage}{turn.used ? ' · 已确认 ' + turn.used.toLocaleString() + ' token' : ''}</small>
          {turn.coverage.total !== undefined && <small>本轮开始时范围共 {turn.coverage.total} 条，已阅读全文 {turn.coverage.read} 条；纯图片 {turn.coverage.imageOnly} 条未分析。{turn.coverage.complete ? '已覆盖范围内文字记录。' : '当前仅覆盖部分记录。'}</small>}
          {turn.sources.length > 0 && <div className="ai-sources" aria-label="回答来源">{turn.sources.map((item, index) => <button key={item.id} className="secondary" disabled={item.status === 'deleted'} onClick={() => void run(async () => {
            const result = await client.source(item.id); if (valid()) setSource(result);
          })}>[来源{index + 1}] {item.kind === 'goal' ? `目标 · 截止 ${item.deadline}` : `${item.date} · ${item.type === 'diary' ? '日记' : 'Moment'}`}{item.status === 'deleted' ? ' · 已删除' : item.status === 'updated' ? ' · 原文已更新' : ''}</button>)}</div>}
        </div></article>)}
        <div ref={end} />
      </div>
      <form className="ai-composer" onSubmit={event => void send(event)}>
        <label className="sr-only" htmlFor="ai-question">向日记助手提问</label><textarea id="ai-question" value={question} maxLength={4000} rows={3} placeholder="问问写下的经历、感受和片段…" onChange={event => setQuestion(event.target.value)} disabled={working} />
        <div className="ai-composer-actions"><small>回答可能有误，请核对来源。</small>{generating ? <button type="button" className="secondary" disabled={working} onClick={() => void run(async () => { await client.cancel(generating.id); })}>停止生成</button> : <button type="submit" className="primary" disabled={disabled || !question.trim()}>{working ? '正在提交…' : '发送问题'}</button>}</div>
      </form>
    </div>
    {source && <SourceDialog source={source} close={() => setSource(null)} />}
  </section>;
}

function SourceDialog({ source, close }: { source: AiSourceBody; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close(); }, []);
  if ('goal' in source) {
    const { goal, reviews } = source;
    return <dialog ref={dialog} className="ai-source-dialog" aria-labelledby="ai-source-title" onCancel={event => { event.preventDefault(); close(); }}><header><div><small>阶段目标 · 截止 {goal.deadline} · {statusLabel(goal.status)}</small><h2 id="ai-source-title">{goal.title}</h2></div><button className="text-button" onClick={close} aria-label="关闭目标原文">关闭</button></header>
      {reviews.length ? <div className="ai-goal-reviews">{reviews.map(review => <section key={review.id}><small>{review.date}</small><p>{review.content}</p></section>)}</div> : <p>这个目标还没有复盘记录。</p>}
    </dialog>;
  }
  const entry = source.entry;
  return <dialog ref={dialog} className="ai-source-dialog" aria-labelledby="ai-source-title" onCancel={event => { event.preventDefault(); close(); }}><header><div><small>{entry.date} · {entry.type === 'diary' ? '日记' : 'Moment'}</small><h2 id="ai-source-title">{entry.title || '记录原文'}</h2></div><button className="text-button" onClick={close} aria-label="关闭原文">关闭</button></header><p>{entry.content || '这条记录没有文字。首版助手暂不分析图片。'}</p></dialog>;
}

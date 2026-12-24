import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Api, apiBase } from './api';
import { chars, dateTitle, DiaryError, limits, monthGrid, moods, shiftMonth, today, words } from './domain';
import type { Entry, EntryInput, Kind, LoginRequest, Session } from './domain';
import { IndexedRepository } from './repository';
import type { Account, Draft, Item } from './repository';
import { DiaryStore, entriesOf, pendingOf, SyncEngine } from './store';

const api = new Api();
type View = 'journal' | 'calendar' | 'search' | 'settings';
type WorkspaceContext = { userId: string; store: DiaryStore; offline: boolean };
const messageOf = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。';
const draftKeyFor = (id: string, date: string) => id || `new-moment:${date}`;
const scopeFor = (userId: string) => `${location.origin}${apiBase}|${userId}`;

function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    book: <><path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-3H4z" /><path d="M20 4h-4a3 3 0 0 0-3 3v14a4 4 0 0 1 4-3h3z" /></>,
    calendar: <><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M8 3v4m8-4v4M4 11h16m-12 4h2m4 0h2m-8 3h2" /></>,
    search: <><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></>,
    settings: <><circle cx="12" cy="8" r="4" /><path d="M4 21v-2a8 8 0 0 1 16 0v2" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    expand: <path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6" />,
    sync: <><path d="M20 10a8 8 0 0 0-14-5L3 8m0-5v5h5m-4 6a8 8 0 0 0 14 5l3-3m0 5v-5h-5" /></>,
  };
  return <svg className="icon" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.book}</svg>;
}

function Modal({ title, close, children, wide = false }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className={`modal ${wide ? 'modal-wide' : ''}`} aria-labelledby={heading} onCancel={event => { event.preventDefault(); close(); }}>
    <header className="modal-header"><h2 id={heading}>{title}</h2><button className="icon-button" onClick={close} aria-label="关闭弹窗">×</button></header>
    {children}
  </dialog>;
}

export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  async function open(session: Pick<Session, 'userId'>, offline = false) {
    const repository = new IndexedRepository(scopeFor(session.userId));
    if (!offline) await repository.activate();
    const store = new DiaryStore(repository);
    await store.repository.read();
    try { localStorage.setItem('wanzi:last-account', session.userId); } catch {}
    api.userId = session.userId;
    setWorkspace({ userId: session.userId, store, offline });
  }
  useEffect(() => {
    let active = true;
    (async () => {
      try { const session = await api.session(); if (active) await open(session); }
      catch (error) {
        if (error instanceof DiaryError && error.code === 'NETWORK') {
          try {
            const userId = localStorage.getItem('wanzi:last-account');
            if (userId && /^[a-f0-9-]{36}$/.test(userId)) {
              const repository = new IndexedRepository(scopeFor(userId));
              const state = await repository.read();
              if (active && state.complete) await open({ userId }, true);
              else if (active) setNotice('首次使用需要联网并用微信扫码登录。');
            } else if (active) setNotice('首次使用需要联网并用微信扫码登录。');
          } catch (failure) { if (active) setNotice(messageOf(failure)); }
        } else if (active && !(error instanceof DiaryError && error.code === 'UNAUTHORIZED')) setNotice(messageOf(error));
      } finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, []);
  if (loading) return <main className="boot" role="status"><span className="seal">予己</span><p>正在打开你的日记本…</p></main>;
  if (!workspace) return <Login notice={notice} onLogin={open} />;
  return <Workspace key={workspace.userId} context={workspace} onExit={() => { setWorkspace(null); setNotice('已退出此浏览器，云端记录仍为你保留。'); }} />;
}

function Login({ notice, onLogin, expectedUser = '' }: { notice: string; onLogin: (session: Session) => Promise<void>; expectedUser?: string }) {
  const [remember, setRemember] = useState(false);
  const [request, setRequest] = useState<LoginRequest | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const claiming = useRef(false);
  const [seconds, setSeconds] = useState(120);
  async function start() {
    setWorking(true); setError(''); setStatus(''); setRequest(null);
    try { const result = await api.start(remember); setRequest(result); setStatus('waiting'); }
    catch (failure) { setError(messageOf(failure)); }
    finally { setWorking(false); }
  }
  useEffect(() => {
    if (!request || ['expired', 'cancelled', 'consumed'].includes(status)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const remaining = Math.max(0, Math.ceil((Date.parse(request!.expiresAt) - Date.now()) / 1000));
        if (!active) return;
        setSeconds(remaining);
        if (!remaining) { setStatus('expired'); return; }
        const result = await api.loginState(request!.id);
        if (!active) return;
        setStatus(result.state);
        if (result.state === 'confirmed' && !claiming.current) {
          claiming.current = true;
          try { await onLogin(await api.claim(request!.id, expectedUser)); }
          finally { claiming.current = false; }
          return;
        }
        if (active) timer = setTimeout(poll, 1500);
      } catch (failure) { if (active) { setError(messageOf(failure)); timer = setTimeout(poll, 4000); } }
    }
    timer = setTimeout(poll, 500);
    return () => { active = false; clearTimeout(timer); };
  }, [request, status, onLogin, expectedUser]);
  return <main className="login-page">
    <section className="login-story">
      <div className="brand"><span className="seal">予己</span><span>一万字日记<small>把日子，写给自己。</small></span></div>
      <div className="story-copy"><p className="eyebrow">留一页，给今天的自己</p><h1>那些微小的时刻，<br />也值得被记住。</h1><p>一天一篇日记，或是此时此刻的一点感想。<br />在电脑上慢慢写，在手机上随手记。</p></div>
      <div className="paper-preview" aria-hidden="true"><span>写给自己的一页</span><div>不必每一天都精彩。<br />有些平常的日子，<br />因为写下来，也有了形状。</div><small>日记 / 此刻 / 只属于你</small></div>
      <p className="story-footer">一万字，是一页的容量；想写多少，由你决定。</p>
    </section>
    <section className="login-panel" aria-labelledby="login-title">
      <p className="eyebrow">我的私人日记本</p><h2 id="login-title">从这里，继续写自己</h2><p className="muted">用微信扫码，在小程序里确认电脑登录。</p>
      <div className="qr-frame">
        {request && !['expired', 'cancelled', 'consumed'].includes(status) ? <img key={request.id} src={api.qrUrl(request.id)} width="224" height="224" alt="使用微信扫一扫此小程序码，随后在手机确认登录" onError={() => setError('小程序码加载失败，请刷新重试；若持续失败，请联系维护者检查微信配置。')} /> : <div className="qr-empty"><Icon name="book" /><span>{status === 'expired' ? '小程序码已过期' : status === 'cancelled' ? '已在手机取消登录' : '打开只属于你的空间'}</span></div>}
      </div>
      <p className="login-state" aria-live="polite">{status === 'scanned' ? '已扫码，请在手机点击「确认登录电脑端」' : status === 'waiting' ? `等待微信扫码 · ${seconds} 秒后过期` : status === 'confirmed' ? '已确认，正在打开日记本…' : '手机仅本地保存的记录不会自动上传。'}</p>
      <label className="remember"><input type="checkbox" checked={remember} disabled={working || Boolean(request && !['expired', 'cancelled'].includes(status))} onChange={event => setRemember(event.target.checked)} />在这台电脑保持登录 7 天</label>
      <button className="primary login-start" onClick={start} disabled={working || status === 'confirmed'}>{working ? '正在准备…' : request ? '刷新小程序码' : '微信扫码登录'}</button>
      {(error || notice) && <p className={error ? 'error' : 'notice'} role={error ? 'alert' : 'status'}>{error || notice}</p>}
      <p className="login-privacy">只读取你的云端个人空间。无需昵称、头像或手机号。公用电脑使用完毕后，请退出登录。</p>
    </section>
  </main>;
}

function Workspace({ context, onExit }: { context: WorkspaceContext; onExit: () => void }) {
  const { store, userId } = context;
  const [state, setState] = useState<Account | null>(null);
  const [view, setView] = useState<View>('journal');
  const [date, setDate] = useState(today());
  const [tab, setTab] = useState<Kind>('diary');
  const [focus, setFocus] = useState(false);
  const [datesOpen, setDatesOpen] = useState(false);
  const [moment, setMoment] = useState<{ id: string; key: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: () => Promise<void> } | null>(null);
  const [authNeeded, setAuthNeeded] = useState(false);
  const [syncIssue, setSyncIssue] = useState('');
  const editing = useRef(false);
  const editorFlush = useRef(new Map<string, () => Promise<void>>());
  const momentRef = useRef(moment);
  momentRef.current = moment;
  const engine = useRef<SyncEngine | null>(null);
  const refreshVersion = useRef(0);
  if (!engine.current) engine.current = new SyncEngine(store, api, () => editing.current || Boolean(momentRef.current));
  const sync = engine.current;
  const [online, setOnline] = useState(navigator.onLine);
  async function refresh() {
    const version = ++refreshVersion.current;
    try { const next = await store.repository.read(); if (version === refreshVersion.current) setState(next); }
    catch (failure) { setError(messageOf(failure)); }
  }
  async function synchronize() {
    if (editing.current || momentRef.current) { setNotice('草稿保存在此浏览器。保存或离开编辑后会继续同步。'); return; }
    try { await api.session(userId); setAuthNeeded(false); setSyncIssue(''); await sync.sync(); }
    catch (failure) { setSyncIssue(messageOf(failure)); if (failure instanceof DiaryError && ['UNAUTHORIZED', 'ACCOUNT_CHANGED'].includes(failure.code)) setAuthNeeded(true); }
    if (['UNAUTHORIZED', 'ACCOUNT_CHANGED'].includes(sync.code)) setAuthNeeded(true);
    await refresh();
  }
  useEffect(() => {
    void refresh();
    const unsubscribe = store.subscribe(() => { void refresh(); });
    const connected = () => { setOnline(navigator.onLine); if (navigator.onLine) void synchronize(); };
    const visible = () => { if (document.visibilityState === 'visible') void synchronize(); };
    const interval = setInterval(() => { if (!document.hidden && navigator.onLine) void synchronize(); }, 30000);
    window.addEventListener('online', connected); window.addEventListener('offline', connected);
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    if (!context.offline) void synchronize();
    return () => { unsubscribe(); clearInterval(interval); window.removeEventListener('online', connected); window.removeEventListener('offline', connected); window.removeEventListener('focus', visible); document.removeEventListener('visibilitychange', visible); };
  }, [store]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (editing.current || (state && pendingOf(state))) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard);
  }, [state]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(timer); }, [notice]);
  async function run(action: () => Promise<void>) { try { setError(''); await action(); } catch (failure) { setError(messageOf(failure)); } }
  async function go(action: () => void) { try { for (const flush of editorFlush.current.values()) await flush(); action(); return true; } catch (failure) { setError(messageOf(failure)); return false; } }
  const select = (nextDate: string, nextTab: Kind = 'diary') => go(() => { setDate(nextDate); setTab(nextTab); setView('journal'); setDatesOpen(false); setFocus(false); });
  if (!state) return <main className="boot" role="status">正在读取本机日记…{error && <p className="error">{error}</p>}</main>;
  const entries = entriesOf(state);
  const day = entries.filter(entry => entry.date === date);
  const diary = day.find(entry => entry.type === 'diary');
  const moments = day.filter(entry => entry.type === 'moment').sort((first, second) => first.createdAt.localeCompare(second.createdAt));
  const pending = pendingOf(state);
  const conflicts = Object.entries(state.items).filter(([, item]) => item.conflict);
  const dates = [...new Set([today(), date, ...entries.map(entry => entry.date), ...Object.values(state.drafts).map(draft => draft.input.date)])].sort().reverse();
  const syncLabel = conflicts.length ? `${conflicts.length} 条记录需核对` : sync.running ? '正在同步…' : sync.error || syncIssue ? '同步待重试' : pending ? `${pending} 条记录待同步` : Object.keys(state.drafts).length ? '草稿仅存本机' : !state.complete ? '尚未完成首次同步' : !online ? '离线 · 本机副本' : '已同步到云端';
  async function afterSave() { editing.current = false; await refresh(); setNotice(navigator.onLine ? '已保存到本机，正在同步。' : '已保存到本机，联网后补传。'); void synchronize(); }
  async function logout() {
    const latest = await store.repository.read();
    if (sync.running || pendingOf(latest) || Object.values(latest.items).some(item => item.conflict) || Object.keys(latest.drafts).length || editing.current) {
      setError('请先处理草稿、版本冲突和待同步记录，再退出。可先导出备份，避免丢失文字。'); setView('settings'); return;
    }
    setConfirm({ title: '退出此浏览器？', text: '将撤销网页登录并清除此账号在本浏览器的副本。云端记录继续保留。', action: async () => {
      await sync.pause();
      try {
        const current = await store.repository.read();
        if (pendingOf(current) || Object.keys(current.drafts).length || Object.values(current.items).some(item => item.conflict)) throw new DiaryError('LOGOUT_BUSY', '其他页面产生了新草稿或待同步内容，请核对后再退出。');
        await api.logout(); await store.repository.clear();
      } catch (failure) { sync.resume(); throw failure; }
      try { localStorage.removeItem('wanzi:last-account'); } catch {}
      api.csrfToken = ''; api.userId = ''; onExit();
    } });
  }
  return <div className={`workspace ${focus ? 'is-focused' : ''}`}>
    <aside className="sidebar" aria-label="主要导航">
      <button className="brand brand-button" aria-label="一万字日记，回到今天" onClick={() => select(today())}><span className="seal">予己</span><span>一万字日记<small>写给自己</small></span></button>
      <nav>{([{ id: 'journal', label: '日记本', icon: 'book' }, { id: 'calendar', label: '日历', icon: 'calendar' }, { id: 'search', label: '搜索', icon: 'search' }] as const).map(item => <button key={item.id} className={`nav-item ${view === item.id ? 'selected' : ''}`} aria-label={item.label} aria-current={view === item.id ? 'page' : undefined} onClick={() => void go(() => { setView(item.id); setFocus(false); })}><Icon name={item.icon} /><span>{item.label}</span></button>)}</nav>
      <button className="moment-add" onClick={() => void go(() => setMoment({ id: '', key: draftKeyFor('', date) }))}><Icon name="plus" /><span>记一刻</span></button>
      <div className="sidebar-bottom"><p>日子很长，<br />慢慢写就好。</p><button className={`nav-item ${view === 'settings' ? 'selected' : ''}`} aria-label="存储与账号" onClick={() => void go(() => { setView('settings'); setFocus(false); })}><Icon name="settings" /><span>存储与账号</span>{conflicts.length > 0 && <span className="badge">{conflicts.length}</span>}</button><span className="private-label">我的空间 · 仅自己可见</span></div>
    </aside>
    {view === 'journal' && <aside className={`date-index ${datesOpen ? 'dates-open' : ''}`} aria-label="日期索引">
      <div className="date-index-heading"><h2>日子</h2><button className="text-button" onClick={() => select(today())}>今天</button></div>
      <label className="date-picker">跳到某一天<input aria-label="选择记录日期" type="date" min="1000-01-01" max={today()} value={date} onChange={event => { if (event.target.value && event.target.value <= today()) select(event.target.value); }} /></label>
      <div className="date-list">{dates.map(value => {
        const records = entries.filter(entry => entry.date === value);
        const entry = records.find(record => record.type === 'diary');
        const count = records.filter(record => record.type === 'moment').length;
        const hasDraft = Object.values(state.drafts).some(draft => draft.input.date === value);
        return <button className={`date-row ${value === date ? 'selected' : ''}`} key={value} onClick={() => select(value)} aria-current={value === date ? 'date' : undefined}>
          <span className="date-row-top"><strong>{value === today() ? '今天' : `${Number(value.slice(5, 7))} 月 ${Number(value.slice(8))} 日`}</strong><small>{value.slice(0, 4)}</small></span>
          <span className="date-preview">{entry?.title || entry?.content.slice(0, 24) || (count ? '把此刻留在这里' : hasDraft ? '还有未完成的草稿' : '今天，想写点什么？')}</span>
          <span className="date-meta">{entry && <i className="diary-dot" />}{count > 0 && `${count} 个 Moments`}{hasDraft && <span> · 草稿</span>}{!entry && !count && !hasDraft && '留一页给自己'}</span>
        </button>;
      })}</div><div className="date-index-footer">{new Set(entries.map(entry => entry.date)).size} 个被记住的日子</div>
    </aside>}
    <main className={`main-pane ${view !== 'journal' ? 'full-pane' : ''}`}>
      <header className="workspace-header"><div><p className="eyebrow">{view === 'journal' ? date.slice(0, 4) + ' 年的某一天' : '一万字日记 / 我的空间'}</p><h1>{view === 'journal' ? dateTitle(date) : view === 'calendar' ? '回到某一天' : view === 'search' ? '找回一句话' : '存储与账号'}</h1></div><div className="header-actions">{view === 'journal' && <><button className="text-button dates-toggle" onClick={() => setDatesOpen(!datesOpen)} aria-expanded={datesOpen}>选日期</button><button className="icon-button focus-toggle" onClick={() => setFocus(!focus)} aria-label={focus ? '退出专注书写' : '专注书写'} title={focus ? '退出专注书写' : '专注书写'}><Icon name="expand" /></button></>}<button className={`sync-status ${sync.error || syncIssue || conflicts.length ? 'status-warning' : ''}`} onClick={() => void synchronize()} disabled={sync.running} title="立即同步"><span className={`status-dot ${sync.running ? 'pulsing' : ''}`} />{syncLabel}</button></div></header>
      {(!online || authNeeded || sync.error || syncIssue || error) && <div className="status-banner" role="status">{authNeeded ? '登录需要重新验证。原账号的本机记录和草稿仍保留。' : error || syncIssue || sync.error || '当前离线。正式保存的内容会在联网后补传。'}{authNeeded && <button className="text-button" onClick={() => setAuthNeeded(true)}>重新扫码</button>}{(error || syncIssue || sync.error) && !authNeeded && <button className="text-button" onClick={() => { setError(''); void synchronize(); }}>重试</button>}</div>}
      {view === 'journal' && <><div className="journal-tabs" role="tablist" aria-label="当天记录"><button id="diary-tab" role="tab" aria-selected={tab === 'diary'} aria-controls="day-panel" tabIndex={tab === 'diary' ? 0 : -1} className={tab === 'diary' ? 'active' : ''} onClick={() => void go(() => setTab('diary'))} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); void go(() => { setTab('moment'); document.getElementById('moment-tab')?.focus(); }); } }}>日记</button><button id="moment-tab" role="tab" aria-selected={tab === 'moment'} aria-controls="day-panel" tabIndex={tab === 'moment' ? 0 : -1} className={tab === 'moment' ? 'active' : ''} onClick={() => void go(() => setTab('moment'))} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); void go(() => { setTab('diary'); document.getElementById('diary-tab')?.focus(); }); } }}>Moments <span>{moments.length}</span></button></div>
        <section id="day-panel" role="tabpanel" aria-labelledby={tab === 'diary' ? 'diary-tab' : 'moment-tab'} className="day-panel">
          {tab === 'diary' ? <Editor key={`diary:${date}`} store={store} id={`diary:${date}`} draftKey={`diary:${date}`} type="diary" date={date} item={state.items[`diary:${date}`]} draft={state.drafts[`diary:${date}`]} registerFlush={(flush, key) => { if (flush) editorFlush.current.set(key, flush); else editorFlush.current.delete(key); }} setEditing={value => { editing.current = value; }} saved={afterSave} remove={diary ? () => setConfirm({ title: '删除这篇日记？', text: '删除会同步到其他设备。当天的 Moments 会继续保留。', action: async () => { await store.remove(diary.id, state.items[diary.id].version); await afterSave(); } }) : undefined} /> : <div className="moments-pane"><div className="moments-heading"><p>不必等一天结束，<br />此刻也可以有自己的位置。</p><button className="primary" onClick={() => void go(() => setMoment({ id: '', key: draftKeyFor('', date) }))}><Icon name="plus" />记一刻</button></div>{moments.length ? <div className="moment-list">{moments.map(entry => <article className="moment-entry" key={entry.id}><div className="moment-time"><span>{new Date(entry.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span><span>{moods.find(mood => mood.value === entry.mood)?.label.replace('不标记', '')}</span></div><p>{entry.content}</p><div className="moment-actions"><button className="text-button" onClick={() => void go(() => setMoment({ id: entry.id, key: entry.id }))}>编辑</button><button className="text-button danger" onClick={() => setConfirm({ title: '删除这个 Moment？', text: '删除会同步到其他设备，不影响当天日记和其他片段。', action: async () => { await store.remove(entry.id, state.items[entry.id].version); await afterSave(); } })}>删除</button>{state.items[entry.id].conflict && <button className="text-button" onClick={() => setView('settings')}>核对版本</button>}</div></article>)}</div> : <div className="empty-state"><span className="empty-symbol">·</span><h2>此刻，有什么想留下？</h2><p>一个念头、一件小事，都可以。<br />今天不写日记，也能只记 Moments。</p></div>}</div>}
        </section></>}
      {view === 'calendar' && <Calendar entries={entries} drafts={Object.values(state.drafts)} select={select} />}
      {view === 'search' && <Search state={state} select={async (entry) => { await synchronize(); select(entry.date, entry.type); if (entry.type === 'moment') setMoment({ id: entry.id, key: entry.id }); }} />}
      {view === 'settings' && <div className="settings-content"><section className="settings-intro"><span className="seal">予己</span><div><h2>我的空间</h2><p>微信已连接 · 个人记录仅自己可见</p></div></section><section className="settings-section"><h3>本机留一份，云端同步一份</h3><p>正式记录同步到自有服务器 的 PostgreSQL 数据库。草稿只保存在此浏览器；小程序中「仅本地保存」的记录，需要在手机主动开启同步后才能取回。</p><dl className="storage-facts"><div><dt>日记</dt><dd>{entries.filter(entry => entry.type === 'diary').length} 篇</dd></div><div><dt>Moments</dt><dd>{entries.filter(entry => entry.type === 'moment').length} 则</dd></div><div><dt>写下的字</dt><dd>{entries.reduce((total, entry) => total + words(entry.content), 0).toLocaleString()}</dd></div></dl><p className="muted">{syncLabel} · {state.lastSyncedAt ? `上次同步 ${new Date(state.lastSyncedAt).toLocaleString('zh-CN')}` : '尚无成功同步记录'}</p><button className="secondary" onClick={() => void synchronize()} disabled={sync.running}><Icon name="sync" />立即同步</button></section>
        {conflicts.length > 0 && <section className="settings-section"><h3>先核对，再保留</h3><p>两台设备都有修改。两份文字都在这里，你来决定。</p>{conflicts.map(([id, item]) => <Conflict key={id} id={id} item={item} resolve={choice => run(async () => { await store.resolve(id, choice, item.conflict!.revision); if (choice === 'merge') { const draft = (await store.repository.read()).drafts[id]; if (draft) { select(draft.input.date, draft.input.type); if (draft.input.type === 'moment') setMoment({ id, key: id }); } } else await afterSave(); })} />)}</section>}
        {Object.keys(state.drafts).length > 0 && <section className="settings-section"><h3>留在此浏览器的草稿</h3><p>草稿没有上传。可以继续写、正式保存，或明确丢弃。</p>{Object.values(state.drafts).map(draft => <div className="draft-row" key={draft.key}><span>{draft.input.date} · {draft.input.type === 'diary' ? '日记' : 'Moment'} · {words(draft.input.content)} 字</span><div><button className="text-button" onClick={() => { select(draft.input.date, draft.input.type); if (draft.input.type === 'moment') setMoment({ id: draft.entryId, key: draft.key }); }}>继续写</button><button className="text-button danger" onClick={() => setConfirm({ title: '丢弃这份草稿？', text: '只删除此浏览器的草稿，正式保存的记录继续保留。', action: async () => { await store.discardDraft(draft.key); setNotice('草稿已丢弃。'); } })}>丢弃</button></div></div>)}</section>}
        <section className="settings-section"><h3>备份，留在自己手里</h3><p>备份包含此账号当前的正式记录、Web 草稿和待核对版本，文件是明文，请妥善保管。恢复只添加缺少的正式记录，会同步到当前账号；不覆盖已有记录，也不自动导入其他设备草稿。</p><div className="button-row"><button className="secondary" onClick={() => void run(async () => {
          const text = await store.exportBackup(); const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
          const anchor = document.createElement('a'); anchor.href = url; anchor.download = `一万字日记备份-${today()}.json`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setNotice('已生成明文备份，请妥善保管。');
        })}>导出备份</button><label className="secondary file-button">恢复正式记录<input type="file" accept=".json,application/json" aria-label="选择日记备份文件" onChange={event => {
          const file = event.target.files?.[0]; event.target.value = '';
          if (!file) return;
          if (file.size > 10 * 1024 * 1024) { setError('请选择小于 10 MB 的备份文件。'); return; }
          setConfirm({ title: '恢复到当前微信账号？', text: '仅添加本机缺少的正式记录，并上传到当前账号的云端空间。请只导入你自己的备份。', action: async () => { let text: string; try { text = await file.text(); } catch { throw new DiaryError('BACKUP_READ', '文件无法读取，请重新选择文件，并确认它仍在本机可用。'); } const result = await store.importBackup(text); setNotice(`恢复 ${result.imported} 条，跳过 ${result.skipped} 条。`); void synchronize(); } });
        }} /></label></div></section><section className="settings-section"><h3>关于隐私与退出</h3><p>没有公共动态或分享功能。当前云存储不提供端到端加密，服务器管理员具有读取正文的能力。同步会传播删除，无法代替独立备份。</p><p>清理浏览器、使用隐私模式或存储空间不足可能丢失本机副本；请定期导出。退出前会检查草稿和待同步文字。</p><button className="secondary danger" onClick={() => void run(logout)}>退出此浏览器</button></section><p className="version-label">一万字日记 Web · v0.3.0</p></div>}
    </main>
    {notice && <div className="toast" role="status">{notice}</div>}
    {moment && <Modal title={moment.id ? '编辑这一刻' : '记下这一刻'} close={() => void go(() => setMoment(null))}><p className="modal-caption">{dateTitle(date)} · 独立的日记片段</p><Editor key={moment.key} store={store} id={moment.id || state.drafts[moment.key]?.entryId || `moment-${crypto.randomUUID()}`} draftKey={moment.key} type="moment" date={date} item={state.items[moment.id]} draft={state.drafts[moment.key]} registerFlush={(flush, key) => { if (flush) editorFlush.current.set(key, flush); else editorFlush.current.delete(key); }} setEditing={value => { editing.current = value; }} saved={async () => { setMoment(null); editing.current = false; await refresh(); setNotice('Moment 已保存在本机。'); setTimeout(() => void synchronize(), 0); }} /></Modal>}
    {confirm && <Modal title={confirm.title} close={() => setConfirm(null)}><p className="confirm-text">{confirm.text}</p><div className="button-row modal-footer"><button className="secondary" onClick={() => setConfirm(null)}>取消</button><button className="primary" onClick={() => { const action = confirm.action; setConfirm(null); void run(action); }}>确认</button></div></Modal>}
    {authNeeded && <Modal title="重新验证微信账号" wide close={() => setAuthNeeded(false)}><p className="modal-caption">请使用原微信账号。不同账号的本机记录始终分开保存。</p><Login notice="" expectedUser={userId} onLogin={async session => { if (session.userId !== userId) { setError('登录账号与此空间不同，原账号文字仍保留。请使用原微信账号重新扫码。'); return; } setAuthNeeded(false); setError(''); void synchronize(); }} /></Modal>}
  </div>;
}

function Editor({ store, id, draftKey, type, date, item, draft, setEditing, saved, remove, registerFlush }: { store: DiaryStore; id: string; draftKey: string; type: Kind; date: string; item?: Item; draft?: Draft; setEditing: (value: boolean) => void; saved: () => Promise<void>; remove?: () => void; registerFlush?: (flush: (() => Promise<void>) | null, key: string) => void }) {
  const entryId = useRef(draft?.entryId || id).current;
  const [input, setInput] = useState<EntryInput>(() => draft?.input || item?.current || { type, date, title: '', content: '', mood: '' });
  const [version, setVersion] = useState(draft?.version ?? item?.version ?? 0);
  const [dirty, setDirty] = useState(Boolean(draft));
  const [draftState, setDraftState] = useState(draft ? '草稿已保存在此浏览器' : '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const writeCount = useRef(0);
  const dirtyRef = useRef(dirty);
  const versionRef = useRef(version);
  const composing = useRef(false);
  const labelId = useId();
  useEffect(() => { registerFlush?.(() => queue.current, entryId); return () => registerFlush?.(null, entryId); }, []);
  useEffect(() => { setEditing(dirty); return () => setEditing(false); }, [dirty]);
  useEffect(() => {
    if (!dirtyRef.current && !saving) {
      const next = item?.current || { type, date, title: '', content: '', mood: '' as const };
      setInput(next); setVersion(item?.version || 0); versionRef.current = item?.version || 0;
    }
  }, [item?.version, item?.current?.updatedAt]);
  function change(next: EntryInput, nextVersion = versionRef.current) {
    setInput(next); setDirty(true); dirtyRef.current = true; setEditing(true); setError(''); setDraftState('正在保存草稿…');
    const generation = ++writeCount.current;
    const snapshot: Draft = { key: draftKey, input: next, version: nextVersion, updatedAt: new Date().toISOString(), entryId };
    queue.current = queue.current.catch(() => {}).then(() => store.draft(snapshot)).then(() => { if (writeCount.current === generation) setDraftState('草稿已保存在此浏览器'); }).catch(failure => { setError(messageOf(failure)); setDraftState('草稿尚未保存，请保留此页'); throw failure; });
    void queue.current.catch(() => {});
  }
  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (saving || composing.current) return;
    setSaving(true); setError('');
    try {
      await queue.current;
      await store.save(input, entryId, versionRef.current, draftKey);
      dirtyRef.current = false; setDirty(false); setEditing(false); setDraftState('已保存到本机');
      const current = (await store.repository.read()).items[entryId];
      setVersion(current.version); versionRef.current = current.version;
      await saved();
    } catch (failure) { setError(messageOf(failure)); }
    finally { setSaving(false); }
  }
  const stale = dirty && version !== (item?.version || 0);
  const over = chars(input.content) > limits[type] || chars(input.title) > 40;
  return <form className={`editor editor-${type}`} onSubmit={save} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing && !composing.current) { event.preventDefault(); void save(); } }}>
    {item?.conflict && <p className="error" role="alert">另一台设备也有修改，请到「存储与账号」核对版本后继续保存。</p>}
    {stale && <div className="stale-draft"><p>正式记录已在其他页面更新。草稿文字仍保留，核对后再保存。</p><details><summary>查看现在的正式记录</summary><p className="preserve-text">{item?.current?.content || '此记录已删除'}</p></details><button className="secondary" type="button" onClick={() => { const currentVersion = item?.version || 0; versionRef.current = currentVersion; setVersion(currentVersion); change({ ...input, content: [input.content, item?.current?.content].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join('\n\n') }, currentVersion); }}>将两份文字合并到草稿</button></div>}
    {type === 'diary' && <input className="title-input" aria-label="日记标题（选填，最多40字）" placeholder="给今天起个标题（选填）" value={input.title} disabled={saving} onChange={event => change({ ...input, title: event.target.value })} autoComplete="off" />}
    <div className="mood-row"><span>此刻心情</span><select aria-label="此刻心情" value={input.mood} disabled={saving} onChange={event => change({ ...input, mood: event.target.value as EntryInput['mood'] })}>{moods.map(mood => <option key={mood.value} value={mood.value}>{mood.symbol} {mood.label}</option>)}</select></div>
    <label htmlFor={labelId} className="sr-only">{type === 'diary' ? '日记正文' : 'Moment 正文'}</label>
    <textarea id={labelId} className="writing-area" value={input.content} disabled={saving} placeholder={type === 'diary' ? '今天有什么想写给自己？\n\n不必写得完整，从一句话开始。' : '此时此刻，有什么想留下？'} onChange={event => change({ ...input, content: event.target.value })} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} spellCheck={false} />
    {error && <p className="error" role="alert">{error}</p>}
    <div className="editor-meta"><span aria-live="polite">{draftState || (item?.current ? '已正式保存' : '草稿只保存在此浏览器')}</span><span className={over ? 'danger' : ''}>{chars(input.content).toLocaleString()} / {limits[type].toLocaleString()} 字</span></div>
    <div className="editor-footer"><div>{remove && <button type="button" className="text-button danger" disabled={saving} onClick={remove}>删除日记</button>}{draft && <button type="button" className="text-button" disabled={saving} onClick={() => { if (window.confirm('丢弃本机草稿，恢复正式记录？')) void (async () => { try { await queue.current.catch(() => {}); await store.discardDraft(draftKey); dirtyRef.current = false; setDirty(false); setEditing(false); setInput(item?.current || { type, date, title: '', content: '', mood: '' }); setVersion(item?.version || 0); versionRef.current = item?.version || 0; setDraftState(''); setError(''); } catch (failure) { setError(messageOf(failure)); } })(); }}>丢弃草稿</button>}</div><div className="save-actions"><span className="shortcut">⌘ / Ctrl + Enter</span><button type="submit" className="primary" disabled={saving || over || Boolean(item?.conflict) || stale}>{saving ? '保存中…' : type === 'diary' ? item?.current ? '保存修改' : '保存日记' : '保存 Moment'}</button></div></div>
  </form>;
}

function Calendar({ entries, drafts, select }: { entries: Entry[]; drafts: Draft[]; select: (date: string, tab?: Kind) => void }) {
  const [month, setMonth] = useState(today().slice(0, 7));
  return <section className="calendar-content"><div className="calendar-heading"><button className="icon-button" aria-label="上个月" disabled={month <= '1000-01'} onClick={() => setMonth(shiftMonth(month, -1))}>‹</button><h2>{Number(month.slice(0, 4))} 年 {Number(month.slice(5))} 月</h2><button className="icon-button" aria-label="下个月" disabled={month >= today().slice(0, 7)} onClick={() => setMonth(shiftMonth(month, 1))}>›</button><button className="text-button" onClick={() => setMonth(today().slice(0, 7))}>本月</button></div><div className="calendar-week">{'一二三四五六日'.split('').map(value => <span key={value}>{value}</span>)}</div><div className="calendar-grid">{monthGrid(month).map((date, index) => {
    const diary = entries.some(entry => entry.date === date && entry.type === 'diary');
    const moments = entries.filter(entry => entry.date === date && entry.type === 'moment').length;
    const hasDraft = drafts.some(draft => draft.input.date === date);
    return date ? <button key={date} className={`calendar-day ${date === today() ? 'today' : ''}`} aria-label={`${date}，${diary ? '有日记，' : ''}${moments} 个 Moments${hasDraft ? '，有草稿' : ''}`} disabled={date > today()} onClick={() => select(date, !diary && moments ? 'moment' : 'diary')}><span>{Number(date.slice(8))}</span><div className="day-markers">{diary && <i className="diary-dot" />}{moments > 0 && <i className="moment-dot" />}{hasDraft && <small>草稿</small>}</div></button> : <span className="calendar-blank" key={`blank-${index}`} />;
  })}</div><p className="calendar-legend"><span><i className="diary-dot" /> 日记</span><span><i className="moment-dot" /> Moments</span><span>点选日期，回到那一天</span></p></section>;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0 || !query) return <>{text.slice(0, 180)}</>;
  const start = Math.max(0, index - 50);
  return <>{start > 0 && '…'}{text.slice(start, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length, index + query.length + 100)}{text.length > index + query.length + 100 && '…'}</>;
}

function Search({ state, select }: { state: Account; select: (entry: Entry) => Promise<void> }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Kind | 'all'>('all');
  const [results, setResults] = useState<Entry[] | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const [searched, setSearched] = useState('');
  const generation = useRef(0);
  async function search(event: FormEvent) {
    event.preventDefault();
    const value = query.trim(); if (!value) return;
    const current = ++generation.current;
    setWorking(true); setNotice(''); setSearched(value);
    let values = entriesOf(state);
    try {
      const response = await api.search(value, filter);
      if (current !== generation.current) return;
      const merged = new Map(response.entries.map(entry => [entry.id, entry]));
      Object.entries(state.items).forEach(([id, item]) => { if (item.current) merged.set(id, item.current); else merged.delete(id); });
      values = [...merged.values()];
      if (response.hasMore) setNotice('匹配较多，云端显示前 100 条；可以换更具体的词。');
    } catch (failure) { if (current === generation.current) setNotice(`${messageOf(failure)} 当前搜索范围：${state.complete ? '此浏览器已缓存的记录' : '已取回的部分记录'}。`); }
    if (current === generation.current) {
      const keyword = value.toLocaleLowerCase();
      setResults(values.filter(entry => (filter === 'all' || entry.type === filter) && `${entry.title}\n${entry.content}`.toLocaleLowerCase().includes(keyword)).sort((first, second) => second.date.localeCompare(first.date)));
      setWorking(false);
    }
  }
  return <section className="search-content"><p className="muted">记得一句话，就从那句话找起。</p><form onSubmit={search} className="search-form"><label className="search-input"><Icon name="search" /><input type="search" aria-label="搜索日记和 Moments" placeholder="搜索标题或正文中的文字" value={query} maxLength={100} onChange={event => setQuery(event.target.value)} /></label><button className="primary" disabled={working || !query.trim()}>{working ? '搜索中…' : '搜索'}</button><label className="search-filter">记录类型<select aria-label="搜索记录类型" value={filter} onChange={event => { setFilter(event.target.value as Kind | 'all'); setResults(null); }}><option value="all">全部记录</option><option value="diary">日记</option><option value="moment">Moments</option></select></label></form>{notice && <p className="notice" role="status">{notice}</p>}{results ? <><p className="search-count" role="status">找到 {results.length} 条记录</p><div className="search-results">{results.map(entry => <button key={entry.id} className="search-result" onClick={() => void select(entry)}><small>{entry.date} · {entry.type === 'diary' ? '日记' : 'Moment'}</small><h3><Highlight text={entry.title || (entry.type === 'diary' ? '没有标题的一天' : '那一刻的想法')} query={searched} /></h3><p><Highlight text={entry.content} query={searched} /></p></button>)}</div>{!results.length && <div className="empty-state"><h2>还没找到这句话</h2><p>试试更短的关键词，或换一种记录类型。</p></div>}</> : <div className="empty-state"><Icon name="search" /><h2>有些话，写过就不会走远</h2><p>输入关键词后开始搜索，内容只在你的空间中查找。</p></div>}</section>;
}

function Conflict({ id, item, resolve }: { id: string; item: Item; resolve: (choice: 'local' | 'cloud' | 'merge') => Promise<void> }) {
  const [working, setWorking] = useState(false);
  const choose = async (choice: 'local' | 'cloud' | 'merge') => { setWorking(true); try { await resolve(choice); } finally { setWorking(false); } };
  return <article className="conflict"><h4>{item.current?.date || item.conflict?.entry?.date || id} · {id.startsWith('diary:') ? '日记' : 'Moment'}</h4><div className="conflict-versions"><section><strong>此浏览器版本</strong><h5>{item.current?.title}</h5><p>{item.current?.content || '此浏览器已删除记录'}</p></section><section><strong>另一台设备的版本</strong><h5>{item.conflict?.entry?.title}</h5><p>{item.conflict?.entry?.content || '另一台设备已删除记录'}</p></section></div><div className="button-row"><button disabled={working} className="secondary" onClick={() => void choose('local')}>使用本机版本</button><button disabled={working} className="secondary" onClick={() => void choose('cloud')}>使用云端版本</button><button disabled={working} className="primary" onClick={() => void choose('merge')}>合并到草稿继续写</button></div></article>;
}

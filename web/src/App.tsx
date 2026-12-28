import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Api, apiBase } from './api';
import { exportArchive, importArchive } from './backup';
import { canCreateDate, chars, dateParts, dateTitle, DiaryError, limits, monthGrid, relativeDayLabel, ringVariant, seasonOfMonth, shiftDate, shiftMonth, today, words } from './domain';
import type { Attachment, Entry, EntryInput, Kind, LoginRequest, McpConnection, Session } from './domain';
import { MediaStore } from './media';
import { Assistant } from './Assistant';
import { IndexedRepository } from './repository';
import type { Account, Item } from './repository';
import { DiaryStore, entriesOf, pendingOf, SyncEngine } from './store';
import { GoalStore, goalPendingOf, goalsOf } from './goal-store';
import { goalCalendarEvents, presentActiveGoals, presentGoalEvent } from './goal-domain';
import type { Goal } from './goal-domain';
import { festivalsOnDate } from './festivals';
import { GoalList, GoalDetail, GoalEditor } from './Goals';
import { canonicalPath, editorPath, goalPath, parseRoute, routePath } from './routes';
import type { EditorReturn, EditorTarget, GoalRoute, SettingsTab, View } from './routes';

const api = new Api();
type ConfirmDialog = { title: string; text: string; action: () => Promise<void>; confirmLabel?: string; cancelLabel?: string; onCancel?: () => void };
type WorkspaceContext = { userId: string; store: DiaryStore; media: MediaStore; goalStore: GoalStore; offline: boolean };
const messageOf = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。';
const newMomentId = () => `moment-${crypto.randomUUID()}`;
const scopeFor = (userId: string) => `${location.origin}${apiBase}|${userId}`;
const RING_PATHS = [
  'M15.6 5.8C18.9 6 32 4.9 35 7.2C38.1 9.6 36.7 16.6 34.1 19.8C31.5 23 24.4 26.5 19.3 26.6C14.1 26.6 5.4 23.1 3.2 20.1C0.9 17.1 2.6 10.9 6 8.3C9.4 5.8 20.5 5.4 23.4 4.9',
  'M7 6.8C9.3 6.4 16.8 4.1 21 4.6C25.2 5.2 29.5 7.3 32.1 9.9C34.7 12.6 37.7 17.4 36.6 20.3C35.6 23.2 29.9 26.1 26 27.5C22.1 28.9 16.4 29.7 13 28.5C9.6 27.3 6.8 23.6 5.6 20.3C4.3 17 3.5 11.4 5.5 8.6C7.4 5.8 15.5 4.4 17.5 3.6',
  'M23.9 4.8C25.7 5.8 33.1 8.5 35 11.2C36.8 13.9 36.2 18 34.8 20.7C33.4 23.3 30.3 26.2 26.4 27.1C22.5 28.1 15.2 27.9 11.3 26.6C7.4 25.3 4 21.8 3.2 19.1C2.4 16.4 4 12.8 6.5 10.5C8.9 8.2 13.6 6 17.7 5.4C21.8 4.8 28.9 6.6 31.1 6.8',
  'M14.8 3.5C17.1 3.9 25.1 3.5 28.7 5.7C32.4 8 36.8 13.5 36.5 17.1C36.1 20.8 30.8 25.9 26.6 27.5C22.4 29.1 15.1 28.6 11.4 26.8C7.7 25 4.3 20.5 4.3 16.9C4.2 13.3 7.7 7.1 11.2 5.2C14.7 3.3 22.7 5.3 25 5.3',
  'M31 6.4C31.7 8.5 36.7 15.2 35.4 18.8C34.1 22.4 28.2 27.5 23.4 28.1C18.6 28.6 9.5 25.2 6.5 22.1C3.5 19 2.8 12.7 5.3 9.5C7.7 6.3 16.3 2.5 21.2 2.9C26.2 3.3 32.6 10.3 34.8 11.8',
  'M21.8 4.7C24.2 6.1 35 9.6 36 12.7C37.1 15.9 31.9 21.7 27.9 23.7C23.9 25.8 16.3 26.8 12.2 25.1C8.2 23.4 2.9 16.9 3.6 13.5C4.3 10.2 11.5 6.1 16.4 5.2C21.3 4.3 30.3 7.6 33.1 8.1',
  'M13 4.6C15.3 4.6 23.4 3.1 26.8 4.7C30.2 6.2 32.4 10.5 33.6 13.8C34.9 17.1 36.1 22 34.3 24.5C32.6 27.1 27.2 29 23.2 29.2C19.3 29.5 13.6 28 10.5 26C7.4 24 4.8 20.3 4.5 17.2C4.2 14.1 5.8 9.6 8.7 7.3C11.6 4.9 19.7 3.7 21.9 2.9',
  'M31 6.6C32 7.9 36.9 11.9 37.1 14.8C37.2 17.6 34.9 21.4 32.2 23.7C29.4 25.9 24.6 28.2 20.6 28.3C16.7 28.5 11.6 26.6 8.6 24.5C5.5 22.5 2.2 18.7 2.4 16C2.6 13.3 6.3 10.2 9.6 8.4C12.8 6.6 17.4 5 21.8 5C26.1 5 33.3 7.8 35.6 8.3'
];
const RING_TILTS = [-4, 3, -6, 5, -2, 7, -5, 2];

function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    book: <><path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-3H4z" /><path d="M20 4h-4a3 3 0 0 0-3 3v14a4 4 0 0 1 4-3h3z" /></>,
    calendar: <><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M8 3v4m8-4v4M4 11h16m-12 4h2m4 0h2m-8 3h2" /></>,
    target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2" /></>,
    search: <><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></>,
    assistant: <><path d="M5 4h14v12H9l-4 4z" /><path d="M9 8h6m-6 4h4" /></>,
    settings: <><circle cx="12" cy="8" r="4" /><path d="M4 21v-2a8 8 0 0 1 16 0v2" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    expand: <path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6" />,
    sync: <><path d="M20 10a8 8 0 0 0-14-5L3 8m0-5v5h5m-4 6a8 8 0 0 0 14 5l3-3m0 5v-5h-5" /></>,
    chevronUp: <path d="m6 15 6-6 6 6" />,
    chevronDown: <path d="m6 9 6 6 6-6" />,
  };
  return <svg className="icon" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.book}</svg>;
}

async function copyToClipboard(value: string) {
  if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(value); return; }
  const area = document.createElement('textarea');
  area.value = value; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
  document.body.appendChild(area); area.select();
  try { if (!document.execCommand('copy')) throw new Error('copy failed'); }
  finally { area.remove(); }
}

function McpPanel({ api, openConfirm, notify }: { api: Api; openConfirm: (options: ConfirmDialog) => void; notify: (message: string) => void }) {
  const [configured, setConfigured] = useState(false);
  const [url, setUrl] = useState('');
  const [connections, setConnections] = useState<McpConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [name, setName] = useState('');
  const [pending, setPending] = useState<{ id: string; token: string; url: string } | null>(null);
  const [error, setError] = useState('');
  const inputId = useId();
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const result = await api.listMcpConnections();
        if (!active) return;
        setConfigured(result.configured); setUrl(result.url); setConnections(result.connections); setError('');
      } catch (failure) { if (active) setError(messageOf(failure)); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, []);
  async function copy(value: string, message: string) {
    try { await copyToClipboard(value); notify(message); }
    catch { setError('复制没有完成，请重试或手动选择复制。'); }
  }
  function requestCreate() {
    const value = name.trim();
    if (!value || working || loading || !configured) return;
    openConfirm({ title: '创建智能体连接？', text: '持有连接配置的智能体可只读查询你存入云端的全部日记和此刻动态，不能修改或删除。密钥只展示一次，请妥善保管，可随时撤销。', confirmLabel: '创建连接', action: async () => {
      setWorking(true); setError('');
      try {
        const created = await api.createMcpConnection(value);
        setPending({ id: created.connection.id, token: created.token, url: created.url });
        setConnections(previous => [created.connection, ...previous.filter(connection => connection.id !== created.connection.id)]);
        setName('');
        notify('连接已创建，请复制保存配置。');
      } catch (failure) { setError(messageOf(failure)); }
      finally { setWorking(false); }
    } });
  }
  function requestRevoke(connection: McpConnection) {
    if (working) return;
    openConfirm({ title: '撤销这个连接？', text: '对应智能体将不能继续读取云端记录。已经由外部智能体获取的内容不会随之删除，你的日记和此刻动态也不会删除。', confirmLabel: '撤销连接', action: async () => {
      setWorking(true); setError('');
      try {
        await api.revokeMcpConnection(connection.id);
        setConnections(previous => previous.filter(item => item.id !== connection.id));
        setPending(previous => previous && previous.id === connection.id ? null : previous);
        notify('连接已撤销。');
      } catch (failure) { setError(messageOf(failure)); }
      finally { setWorking(false); }
    } });
  }
  const expiry = (value: string | null) => { if (!value) return '永久有效'; const date = new Date(value); return Number.isNaN(date.getTime()) ? value : `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} 到期`; };
  const lastUsed = (value: string | null) => { if (!value) return ''; const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : ` · 最近使用 ${date.toLocaleString('zh-CN')}`; };
  const configText = pending ? JSON.stringify({ mcpServers: { 'wanzi-diary': { url: pending.url, headers: { Authorization: `Bearer ${pending.token}` } } } }, null, 2) : '';
  return <section className="settings-section mcp-section" aria-labelledby="mcp-heading">
    <h3 id="mcp-heading">MCP 连接</h3>
    {loading && <p className="muted" role="status">正在读取连接信息…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!loading && !error && !configured && <p className="muted">当前服务器尚未开通 MCP，请联系维护者。</p>}
    {!loading && configured && <>
      <div className="mcp-endpoint"><span className="mcp-label">服务地址</span><code>{url}</code><button type="button" className="secondary" onClick={() => void copy(url, '服务地址已复制')}>复制地址</button></div>
      {pending && <div className="mcp-ready"><strong>连接已创建，请复制保存</strong><p className="muted">密钥仅本次可复制，离开页面后不再提供。</p><div className="button-row"><button type="button" className="primary" onClick={() => void copy(configText, '连接配置已复制')}>复制连接配置</button><button type="button" className="secondary" onClick={() => void copy(pending.token, '密钥已复制')}>仅复制密钥</button></div></div>}
      <form className="mcp-create" onSubmit={event => { event.preventDefault(); requestCreate(); }}>
        <div className="mcp-create-row"><input id={inputId} aria-label="连接名称" value={name} maxLength={64} placeholder="起个名字，例如：我的电脑助手" onChange={event => { setName(event.target.value); setError(''); }} disabled={working} /><button type="submit" className="primary" disabled={working || loading || !name.trim()}>{working ? '创建中…' : '创建连接'}</button></div>
      </form>
      <div className="mcp-list-heading"><strong>有效连接</strong><span>{connections.length} / 10</span></div>
      {connections.length ? connections.map(connection => <div className="mcp-connection" key={connection.id}><div><div className="mcp-connection-name">{connection.name}</div><div className="mcp-connection-meta">{expiry(connection.expiresAt)}{lastUsed(connection.lastUsedAt)}</div></div><button type="button" className="text-button danger" disabled={working} onClick={() => requestRevoke(connection)}>撤销</button></div>) : <p className="muted">暂无连接</p>}
    </>}
  </section>;
}

function BrandMark() {
  return <span className="seal"><svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="13" fill="#214f43" /><path d="M18 14h27v38H18z" fill="#fffcf6" /><path d="M20 14v38" stroke="#c79a4d" strokeWidth="3" /><path d="M27 26h12m-12 7h12m-12 7h8" stroke="#214f43" strokeWidth="2" strokeLinecap="round" /></svg></span>;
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

function useMediaUrl(media: MediaStore, attachment: Attachment, variant: 'main' | 'thumb') {
  const [url, setUrl] = useState(() => media.urlFor([attachment], variant)[0] || '');
  useEffect(() => {
    let active = true;
    const update = () => { if (active) setUrl(media.urlFor([attachment], variant)[0] || ''); };
    update();
    media.ensureDisplay([attachment], variant).then(update).catch(() => {});
    return () => { active = false; };
  }, [media, attachment.id, variant]);
  return url;
}

function PhotoTile({ media, attachment, variant = 'thumb', className = '', onPreview, children }: { media: MediaStore; attachment: Attachment; variant?: 'main' | 'thumb'; className?: string; onPreview?: () => void; children?: ReactNode }) {
  const url = useMediaUrl(media, attachment, variant);
  return <span className={`photo-tile ${className}`}>
    <button type="button" className="photo-tile-button" aria-label="查看图片" onClick={event => { event.stopPropagation(); onPreview?.(); }} disabled={!onPreview}>{url ? <img src={url} alt="" /> : <span className="photo-placeholder" />}</button>
    {children}
  </span>;
}

function EntryImages({ media, attachments, onPreview }: { media: MediaStore; attachments: Attachment[]; onPreview: (index: number) => void }) {
  if (!attachments?.length) return null;
  return <div className="entry-images">{attachments.map((attachment, index) => <PhotoTile key={attachment.id} media={media} attachment={attachment} onPreview={() => onPreview(index)} />)}</div>;
}

function PhotoViewer({ media, attachments, index, setIndex, close }: { media: MediaStore; attachments: Attachment[]; index: number; setIndex: (index: number) => void; close: () => void }) {
  const current = attachments[index];
  if (!current) return null;
  return <Modal title={`查看图片 ${index + 1} / ${attachments.length}`} wide close={close}>
    <div className="photo-viewer">
      <EntryImageLarge media={media} attachment={current} />
      {attachments.length > 1 && <div className="photo-viewer-actions"><button type="button" className="secondary" disabled={index <= 0} onClick={() => setIndex(index - 1)}>上一张</button><button type="button" className="secondary" disabled={index >= attachments.length - 1} onClick={() => setIndex(index + 1)}>下一张</button></div>}
    </div>
  </Modal>;
}

function EntryImageLarge({ media, attachment }: { media: MediaStore; attachment: Attachment }) {
  const url = useMediaUrl(media, attachment, 'main');
  return <div className="photo-viewer-frame">{url ? <img src={url} alt="日记图片" /> : <span className="photo-placeholder">正在读取图片…</span>}</div>;
}

export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  async function open(session: Pick<Session, 'userId'>, offline = false) {
    const repository = new IndexedRepository(scopeFor(session.userId));
    if (!offline) await repository.activate();
    const store = new DiaryStore(repository);
    const goalStore = new GoalStore(repository);
    const media = new MediaStore(repository, api);
    await store.repository.read();
    try { localStorage.setItem('wanzi:last-account', session.userId); } catch {}
    api.userId = session.userId;
    setWorkspace({ userId: session.userId, store, media, goalStore, offline });
  }
  useEffect(() => {
    if (!workspace) return;
    const route = parseRoute(location.pathname, location.search);
    const canonical = canonicalPath(route);
    if (location.pathname + location.search !== canonical) history.replaceState(null, '', canonical);
  }, [workspace]);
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
  if (loading) return <main className="boot" role="status"><BrandMark /><p>正在打开你的日记本…</p></main>;
  if (!workspace) return <Login notice={notice} onLogin={open} />;
  return <Workspace key={workspace.userId} context={workspace} onExit={() => { workspace.media.dispose(); history.replaceState(null, '', '/login'); setWorkspace(null); setNotice('已退出登录，云端记录仍为你保留。'); }} />;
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
      <div className="brand"><BrandMark /><span>一万字日记<small>把日子，写给自己。</small></span></div>
      <div className="story-copy"><p className="eyebrow">留一页，给今天的自己</p><h1>那些微小的时刻，<br />也值得被记住。</h1><p>一天一篇日记，或是此时此刻的一点感想。<br />在电脑上慢慢写，在手机上随手记。</p></div>
      <div className="paper-preview" aria-hidden="true"><span>写给自己的一页</span><div>不必每一天都精彩。<br />有些平常的日子，<br />因为写下来，也有了形状。</div><small>日记 / 此刻 / 只属于你</small></div>
      <p className="story-footer">一万字，是一页的容量；想写多少，由你决定。</p>
    </section>
    <section className="login-panel" aria-labelledby="login-title">
      <p className="eyebrow">我的私人日记本</p><h2 id="login-title">从这里，继续写自己</h2><p className="muted">打开「一万字日记」小程序，在「我的 → 电脑登录」中扫描。</p>
      <div className="qr-frame">
        {request && !['expired', 'cancelled', 'consumed'].includes(status) ? <QRCodeSVG key={request.id} value={request.scanUrl} size={224} level="M" marginSize={4} bgColor="#ffffff" fgColor="#214f43" title="在一万字日记小程序内扫描此登录二维码" aria-label="在一万字日记小程序内扫描此登录二维码" /> : <div className="qr-empty"><Icon name="book" /><span>{status === 'expired' ? '登录二维码已过期' : status === 'cancelled' ? '已在手机取消登录' : '打开只属于你的空间'}</span></div>}
      </div>
      <p className="login-state" aria-live="polite">{status === 'scanned' ? '已扫码，请在手机点击「确认登录电脑端」' : status === 'waiting' ? `等待小程序扫码 · ${seconds} 秒后过期` : status === 'confirmed' ? '已确认，正在打开日记本…' : '手机仅本地保存的记录不会自动上传。'}</p>
      <label className="remember"><input type="checkbox" checked={remember} disabled={working || Boolean(request && !['expired', 'cancelled'].includes(status))} onChange={event => setRemember(event.target.checked)} />在这台电脑保持登录 7 天</label>
      <button className="primary login-start" onClick={start} disabled={working || status === 'confirmed'}>{working ? '正在准备…' : request ? '刷新登录二维码' : '生成登录二维码'}</button>
      {(error || notice) && <p className={error ? 'error' : 'notice'} role={error ? 'alert' : 'status'}>{error || notice}</p>}
      <p className="login-privacy">只读取你的云端个人空间。无需昵称、头像或手机号。公用电脑使用完毕后，请退出登录。</p>
    </section>
  </main>;
}

function useEntryOverflow(key: string) {
  const [overflowing, setOverflowing] = useState<Record<string, boolean>>({});
  useLayoutEffect(() => {
    const measure = () => {
      const next: Record<string, boolean> = {};
      document.querySelectorAll<HTMLElement>('[data-entry-body]').forEach(element => {
        const id = element.dataset.entryBody;
        if (!id) return;
        const lines = Number(element.dataset.collapseLines) || 5;
        const lineHeight = parseFloat(window.getComputedStyle(element).lineHeight);
        next[id] = Number.isFinite(lineHeight) && lineHeight > 0 ? element.scrollHeight > lineHeight * lines + 1 : false;
      });
      setOverflowing(previous => {
        const ids = Object.keys(next);
        return ids.length === Object.keys(previous).length && ids.every(id => previous[id] === next[id]) ? previous : next;
      });
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    document.querySelectorAll<HTMLElement>('[data-entry-body]').forEach(element => observer?.observe(element));
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [key]);
  return overflowing;
}

function CollapseToggle({ collapsed, onClick, entryId }: { collapsed: boolean; onClick: () => void; entryId: string }) {
  return <button type="button" className="entry-toggle" aria-label={`${collapsed ? '展开' : '折叠'}${entryId.startsWith('diary:') ? '日记' : '此刻动态'}`} aria-expanded={!collapsed} onClick={event => { event.stopPropagation(); onClick(); }}>
    <Icon name={collapsed ? 'chevronDown' : 'chevronUp'} />
  </button>;
}

function Workspace({ context, onExit }: { context: WorkspaceContext; onExit: () => void }) {
  const { store, media, goalStore, userId } = context;
  const initialRoute = useRef<ReturnType<typeof parseRoute> | null>(null);
  if (!initialRoute.current) initialRoute.current = parseRoute(location.pathname, location.search);
  const initialEditor = initialRoute.current.editor;
  const initialGoal = initialRoute.current.goal || { goalId: null, editing: false };
  const [state, setState] = useState<Account | null>(null);
  const [view, setView] = useState<View>(initialRoute.current.view);
  const [goalRoute, setGoalRoute] = useState<GoalRoute>(initialGoal);
  const goalRouteRef = useRef(goalRoute);
  goalRouteRef.current = goalRoute;
  const goalDraft = useRef(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(initialRoute.current.settingsTab);
  const [autoLocation, setAutoLocation] = useState(() => { try { return localStorage.getItem('wanzi:auto-location') === '1'; } catch { return false; } });
  const [locationWorking, setLocationWorking] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [date, setDate] = useState(initialEditor?.date || today());
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [calendarInitialDate, setCalendarInitialDate] = useState(initialEditor?.returnTo === 'calendar' ? initialEditor.date : today());
  const [focus, setFocus] = useState(false);
  const [editorTarget, setEditorTarget] = useState<EditorTarget | null>(initialEditor);
  const [photoView, setPhotoView] = useState<{ attachments: Attachment[]; index: number } | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<ConfirmDialog | null>(null);
  const [authNeeded, setAuthNeeded] = useState(false);
  const [syncIssue, setSyncIssue] = useState('');
  const editing = useRef(false);
  const assistantDraft = useRef(false);
  const assistantPath = useRef('/assistant');
  const editorSave = useRef<(() => Promise<boolean>) | null>(null);
  const editorTargetRef = useRef(editorTarget);
  editorTargetRef.current = editorTarget;
  const engine = useRef<SyncEngine | null>(null);
  const refreshVersion = useRef(0);
  if (!engine.current) engine.current = new SyncEngine(store, api, () => editing.current || Boolean(editorTargetRef.current) || goalRouteRef.current.editing, media, goalStore);
  const sync = engine.current;
  const [online, setOnline] = useState(navigator.onLine);
  async function refresh() {
    const version = ++refreshVersion.current;
    try { const next = await store.repository.read(); if (version === refreshVersion.current) setState(next); }
    catch (failure) { setError(messageOf(failure)); }
  }
  async function synchronize() {
    if (editing.current || editorTargetRef.current || goalRouteRef.current.editing) return;
    try { await api.session(userId); setAuthNeeded(false); setSyncIssue(''); await sync.sync(); if (sync.notice) setNotice(sync.notice); }
    catch (failure) { setSyncIssue(messageOf(failure)); if (failure instanceof DiaryError && ['UNAUTHORIZED', 'ACCOUNT_CHANGED'].includes(failure.code)) setAuthNeeded(true); }
    if (['UNAUTHORIZED', 'ACCOUNT_CHANGED'].includes(sync.code)) setAuthNeeded(true);
    await refresh();
  }
  useEffect(() => {
    void refresh();
    const unsubscribe = store.subscribe(() => { void refresh(); });
    const unsubscribeGoals = goalStore.subscribe(() => { void refresh(); });
    const connected = () => { setOnline(navigator.onLine); if (navigator.onLine) void synchronize(); };
    const visible = () => { if (document.visibilityState === 'visible') void synchronize(); };
    const interval = setInterval(() => { if (!document.hidden && navigator.onLine) void synchronize(); }, 30000);
    window.addEventListener('online', connected); window.addEventListener('offline', connected);
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    if (!context.offline) void synchronize();
    return () => { unsubscribe(); unsubscribeGoals(); clearInterval(interval); window.removeEventListener('online', connected); window.removeEventListener('offline', connected); window.removeEventListener('focus', visible); document.removeEventListener('visibilitychange', visible); };
  }, [store, goalStore]);
  useEffect(() => {
    const onPopState = () => {
      const route = parseRoute(location.pathname, location.search);
      const currentGoal = goalRouteRef.current;
      const nextGoal = route.view === 'goals' && route.goal ? route.goal : { goalId: null, editing: false };
      if (currentGoal.editing && (route.view !== 'goals' || !nextGoal.editing || nextGoal.goalId !== currentGoal.goalId)) {
        if (!window.confirm('有尚未保存的目标修改，确定丢弃并离开吗？')) {
          history.pushState(null, '', goalPath(currentGoal));
          return;
        }
        goalDraft.current = false;
      }
      if (assistantDraft.current && location.pathname !== assistantPath.current) {
        if (!window.confirm('有尚未发送的问题，确定丢弃并离开当前对话吗？')) {
          history.pushState(null, '', assistantPath.current);
          return;
        }
        assistantDraft.current = false;
      }
      const currentEditor = editorTargetRef.current;
      if (currentEditor && route.view !== 'edit' && editing.current) {
        if (!window.confirm('有未保存的修改，确定丢弃并离开编辑吗？')) {
          history.pushState({ wanziEditor: true }, '', editorPath(currentEditor));
          return;
        }
      }
      if (currentEditor && route.view !== 'edit') {
        editing.current = false;
        if (route.view === 'calendar') setCalendarInitialDate(currentEditor.date);
        setDate(currentEditor.date);
      }
      editorTargetRef.current = route.editor;
      setEditorTarget(route.editor);
      if (route.editor) setDate(route.editor.date);
      setGoalRoute(nextGoal);
      goalRouteRef.current = nextGoal;
      setView(route.view); setSettingsTab(route.settingsTab); setFocus(false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (editing.current || goalDraft.current || (state && (pendingOf(state) || goalPendingOf(state)))) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard);
  }, [state]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(timer); }, [notice]);
  async function run(action: () => Promise<void>) { try { setError(''); await action(); } catch (failure) { setError(messageOf(failure)); } }
  async function go(action: () => void) { try { action(); return true; } catch (failure) { setError(messageOf(failure)); return false; } }
  function writeRoute(nextView: View, nextTab: SettingsTab = settingsTab, replace = false) {
    const path = routePath(nextView, nextTab);
    if (location.pathname + location.search === path) return;
    if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path);
  }
  function writeGoalRoute(next: GoalRoute, replace = false) {
    goalRouteRef.current = next;
    setGoalRoute(next); setView('goals'); setFocus(false);
    const path = goalPath(next);
    if (location.pathname !== path) { if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path); }
  }
  function openGoalsList() {
    if (goalDraft.current) {
      if (!window.confirm('有尚未保存的目标修改，确定丢弃并离开吗？')) return false;
      goalDraft.current = false;
    }
    writeGoalRoute({ goalId: null, editing: false });
    return true;
  }
  function navigateTo(nextView: View, nextTab: SettingsTab = settingsTab) {
    if (editorTargetRef.current) return;
    if (nextView !== 'goals' && goalDraft.current) {
      if (!window.confirm('有尚未保存的目标修改，确定丢弃并离开吗？')) return;
      goalDraft.current = false;
    }
    if (nextView !== 'assistant' && assistantDraft.current) {
      if (!window.confirm('有尚未发送的问题，确定丢弃并离开当前对话吗？')) return;
      assistantDraft.current = false;
    }
    if (nextView === 'settings') setSettingsTab(nextTab);
    if (nextView === 'goals') { goalRouteRef.current = { goalId: null, editing: false }; setGoalRoute(goalRouteRef.current); }
    setView(nextView); setFocus(false);
    writeRoute(nextView, nextView === 'settings' ? nextTab : settingsTab);
  }
  const select = (nextDate: string) => go(() => { setDate(nextDate); navigateTo('journal'); });
  function changeSettingsTab(tab: SettingsTab) {
    setSettingsTab(tab);
    writeRoute('settings', tab);
    document.querySelector<HTMLElement>('.main-pane')?.scrollTo({ top: 0 });
  }
  function toggleAutoLocation(checked: boolean) {
    setLocationError('');
    if (!checked) {
      try { localStorage.removeItem('wanzi:auto-location'); } catch {}
      setAutoLocation(false);
      notifyLocation('已关闭自动记录位置与天气。');
      return;
    }
    if (!navigator.geolocation) { setLocationError('当前浏览器不支持定位。'); return; }
    setLocationWorking(true);
    navigator.geolocation.getCurrentPosition(() => {
      try { localStorage.setItem('wanzi:auto-location', '1'); } catch {}
      setAutoLocation(true); setLocationWorking(false);
      notifyLocation('已开启自动记录位置与天气。');
    }, () => {
      setLocationError('未获得定位权限，无法开启。'); setLocationWorking(false);
    }, { timeout: 8000, maximumAge: 300000 });
  }
  function notifyLocation(message: string) { setNotice(message); }
  function openEditor(target: { type: 'diary'; date: string } | { type: 'moment'; date: string; id: string }, returnTo: EditorReturn) {
    const next: EditorTarget = { ...target, returnTo };
    editorTargetRef.current = next;
    setEditorTarget(next);
    setDate(next.date);
    if (returnTo === 'calendar') setCalendarInitialDate(next.date);
    setView('edit'); setFocus(false);
    history.pushState({ wanziEditor: true }, '', editorPath(next));
  }
  function closeEditor(message = '') {
    const target = editorTargetRef.current;
    editorTargetRef.current = null;
    editing.current = false;
    setEditorTarget(null);
    if (target) {
      setDate(target.date);
      if (target.returnTo === 'calendar') setCalendarInitialDate(target.date);
    }
    const nextView: View = target?.returnTo === 'calendar' ? 'calendar' : 'journal';
    setView(nextView); setFocus(false);
    if ((history.state as { wanziEditor?: boolean } | null)?.wanziEditor) history.back();
    else history.replaceState(null, '', routePath(nextView));
    if (message) setNotice(message);
    void refresh();
    setTimeout(() => void synchronize(), 0);
  }
  function requestCloseEditor() {
    if (!editing.current) { closeEditor(); return; }
    setConfirm({ title: '有未保存的修改', text: '保存后关闭，或丢弃这次修改。', confirmLabel: '保存', cancelLabel: '丢弃', action: async () => { await editorSave.current?.(); }, onCancel: () => closeEditor() });
  }
  const overflowing = useEntryOverflow(`${view}:${date}:${state ? Object.values(state.items).map(item => `${item.current?.id || ''}:${item.current?.content.length || 0}`).join('|') : ''}`);
  if (!state) return <main className="boot" role="status">正在读取日记…{error && <p className="error">{error}</p>}</main>;
  const entries = entriesOf(state);
  const todayDate = today();
  const parts = dateParts(date);
  const isToday = date === todayDate;
  const canCreate = canCreateDate(date, todayDate);
  const day = entries.filter(entry => entry.date === date);
  const activeGoals = isToday ? presentActiveGoals(goalsOf(state), todayDate) : [];
  const diary = day.find(entry => entry.type === 'diary');
  const moments = day.filter(entry => entry.type === 'moment').sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id));
  const openPhoto = (attachments: Attachment[], index: number) => setPhotoView({ attachments, index });
  const toggleCollapsed = (id: string) => setCollapsed(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  async function afterSave() { editing.current = false; await refresh(); setNotice(navigator.onLine ? '已保存，正在同步。' : '已保存，联网后自动同步。'); void synchronize(); }
  async function finishEditing(message: string) { closeEditor(message); }
  async function logout() {
    const latest = await store.repository.read();
    if (sync.running || pendingOf(latest) + goalPendingOf(latest) || editing.current || goalDraft.current) {
      setError('请先等待同步完成或保存未完成的编辑，再退出。可先导出备份，避免丢失内容。'); navigateTo('settings', 'storage'); return;
    }
    setConfirm({ title: '退出登录？', text: '将退出当前登录并清除此账号在本浏览器的副本。云端记录继续保留。', action: async () => {
      await sync.pause();
      try {
        const current = await store.repository.read();
        if (pendingOf(current) + goalPendingOf(current)) throw new DiaryError('LOGOUT_BUSY', '其他页面产生了待同步内容，请同步后再退出。');
        await api.logout(); await store.repository.clear();
      } catch (failure) { sync.resume(); throw failure; }
      try { localStorage.removeItem('wanzi:last-account'); } catch {}
      api.csrfToken = ''; api.userId = ''; onExit();
    } });
  }
  return <div className={`workspace ${focus ? 'is-focused' : ''} ${view === 'edit' ? 'is-editing' : ''}`}>
    <aside className="sidebar" aria-label="主要导航">
      <button className="brand brand-button" aria-label="万字日记，回到今天" disabled={view === 'edit'} onClick={() => select(today())}><BrandMark /><span>万字日记<span className="brand-version">v{__APP_VERSION__}</span></span></button>
      <nav>{([{ id: 'journal', label: '今天', icon: 'book' }, { id: 'calendar', label: '日历', icon: 'calendar' }, { id: 'goals', label: '目标', icon: 'target' }, { id: 'search', label: '搜索', icon: 'search' }, { id: 'assistant', label: 'AI 助手', icon: 'assistant' }] as const).map(item => <button key={item.id} className={`nav-item ${view === item.id ? 'selected' : ''}`} aria-label={item.label} aria-current={view === item.id ? 'page' : undefined} disabled={view === 'edit'} onClick={() => void go(() => item.id === 'goals' ? openGoalsList() : navigateTo(item.id))}><Icon name={item.icon} /><span>{item.label}</span></button>)}</nav>
      <div className="sidebar-bottom"><button className={`nav-item ${view === 'settings' ? 'selected' : ''}`} aria-label="我的" disabled={view === 'edit'} onClick={() => void go(() => navigateTo('settings', settingsTab))}><Icon name="settings" /><span>我的</span></button></div>
    </aside>
    <main className={`main-pane ${view !== 'journal' ? 'full-pane' : ''} ${view === 'edit' ? 'editor-pane' : ''}`}>
      {view === 'journal' ? <header className="workspace-header day-header">
        <div className="day-heading">
          <label className="day-date-picker">
            <span className="date-lockup"><span className="day-number">{parts.dayText}</span><span className="date-caption"><span>{parts.year}年{parts.month}月</span><span className="weekday">{parts.weekday}</span></span><span className="date-chevron">⌄</span></span>
            <input type="date" aria-label="选择记录日期" min="1000-01-01" max={todayDate} value={date} onChange={event => { if (event.target.value && event.target.value <= todayDate) select(event.target.value); }} />
          </label>
          <div className="header-actions">
            <div className="day-switch"><button className="round-button" aria-label="前一天" onClick={() => select(shiftDate(date, -1))}>‹</button><button className="round-button" aria-label="后一天" disabled={date >= todayDate} onClick={() => select(shiftDate(date, 1))}>›</button></div>
          </div>
        </div>
      </header> : null}
      {(!online || authNeeded || sync.error || syncIssue || error) && <div className="status-banner" role="status">{authNeeded ? '登录需要重新验证。原账号的本机记录仍保留。' : error || syncIssue || sync.error || '当前离线。正式保存的内容会在联网后补传。'}{authNeeded && <button className="text-button" onClick={() => setAuthNeeded(true)}>重新扫码</button>}{(error || syncIssue || sync.error) && !authNeeded && <button className="text-button" onClick={() => { setError(''); void synchronize(); }}>重试</button>}</div>}
      {view === 'journal' && <div className="day-body">
        {activeGoals.length > 0 && <section className="today-goals" aria-label="进行中的目标">
          <div className="section-heading"><h2 className="section-title">进行中的目标 <span className="section-meta">{activeGoals.length}</span></h2></div>
          <div className="today-goal-list">{activeGoals.map(goal => <button key={goal.id} type="button" className={`today-goal-row paper-card ${goal.overdue ? 'overdue' : ''}`} aria-label={`${goal.title}，${goal.countdown}`} onClick={() => writeGoalRoute({ goalId: goal.id, editing: false })}>
            <span className="today-goal-title">{goal.title}</span>
            <span className={`today-goal-countdown ${goal.overdue ? 'overdue' : ''}`}>{goal.countdown}</span>
            <span className="today-goal-arrow" aria-hidden="true">›</span>
          </button>)}</div>
        </section>}
        <div className="section-heading diary-heading"><h2 className="section-title">日记</h2></div>
        {diary ? <article className="paper-card diary-card">
          <div className="entry-head"><span>{words(diary.content).toLocaleString()} 字</span>{diary.content && overflowing[diary.id] && <CollapseToggle collapsed={collapsed.has(diary.id)} onClick={() => toggleCollapsed(diary.id)} entryId={diary.id} />}</div>
          {(diary.place || diary.weather) && <div className="diary-place-weather">{[diary.place, diary.weather].filter(Boolean).join(' · ')}</div>}
          {diary.content && <p className={`entry-body ${collapsed.has(diary.id) ? 'collapsed' : ''}`} data-entry-body={diary.id} data-collapse-lines="5">{diary.content}</p>}
          <EntryImages media={media} attachments={diary.attachments} onPreview={index => openPhoto(diary.attachments, index)} />
          <div className="entry-foot"><button type="button" className="entry-action foot-action diary-edit" onClick={() => openEditor({ type: 'diary', date }, 'journal')}>编辑</button></div>
        </article> : isToday ? <div className="paper-card empty-diary">
          <div className="entry-kind eyebrow">给自己留一页</div>
          <div className="empty-diary-title">今天，过得怎么样？</div>
          <div className="empty-diary-copy">一件小事，一点感受，都值得写下来。</div>
          <button className="primary write-diary" onClick={() => openEditor({ type: 'diary', date }, 'journal')}>写今天的日记 <span>＋</span></button>
        </div> : canCreate ? <div className="paper-card empty-diary">
          <div className="entry-kind eyebrow">给昨天补一页</div>
          <div className="empty-diary-title">昨天，过得怎么样？</div>
          <div className="empty-diary-copy">昨天忘了写？现在还来得及补上。</div>
          <button className="primary write-diary" onClick={() => openEditor({ type: 'diary', date }, 'journal')}>补写昨天的日记 <span>＋</span></button>
        </div> : <div className="paper-card empty-diary"><div className="empty-diary-title">这一天没有日记</div></div>}
        <section className="moments-pane" aria-label="当天的此刻动态">
          <div className="section-heading"><h2 className="section-title">此刻动态 <span className="section-meta">{moments.length} 则</span></h2>{canCreate && <button className="text-button write-moment" onClick={() => openEditor({ type: 'moment', date, id: newMomentId() }, 'journal')}><Icon name="plus" />记一刻</button>}</div>
          {moments.length ? <div className="moment-list">{moments.map(entry => <article className="moment-entry" key={entry.id}>
            <div className="moment-time"><span>{new Date(entry.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>{entry.content && overflowing[entry.id] && <CollapseToggle collapsed={collapsed.has(entry.id)} onClick={() => toggleCollapsed(entry.id)} entryId={entry.id} />}</div>
            {entry.content && <p className={`entry-body ${collapsed.has(entry.id) ? 'collapsed' : ''}`} data-entry-body={entry.id} data-collapse-lines="6">{entry.content}</p>}
            <div className="entry-foot moment-footer"><span className="moment-actions"><button className="entry-action" onClick={() => openEditor({ type: 'moment', date: entry.date, id: entry.id }, 'journal')}>编辑</button><button className="entry-action danger" onClick={() => setConfirm({ title: '删除这条动态？', text: '删除会同步到其他设备，不影响当天日记和其他动态。', action: async () => { await store.remove(entry.id, state.items[entry.id].version); await afterSave(); } })}>删除</button></span></div>
          </article>)}</div> : <div className="empty-moments">{isToday ? <>不用等到一天结束。<div>有感而发的时候，就记一刻。</div></> : canCreate ? <>昨天没有动态。<div>想起来了，也可以补记一刻。</div></> : '这一天没有动态。'}</div>}
        </section>
      </div>}
      {view === 'calendar' && <Calendar entries={entries} goals={goalsOf(state)} media={media} onPreview={openPhoto} initialDate={calendarInitialDate} onEditDiary={nextDate => openEditor({ type: 'diary', date: nextDate }, 'calendar')} onEditMoment={entry => openEditor({ type: 'moment', date: entry.date, id: entry.id }, 'calendar')} onOpenGoal={goalId => writeGoalRoute({ goalId, editing: false })} />}
      {view === 'search' && <Search state={state} select={async (entry) => { await synchronize(); select(entry.date); }} />}
      {view === 'goals' && (goalRoute.editing
        ? <GoalEditor key={goalRoute.goalId || 'new'} state={state} goalStore={goalStore} goalId={goalRoute.goalId} notify={message => setNotice(message)} changed={() => { void synchronize(); }} draftChanged={dirty => { goalDraft.current = dirty; }} onDone={() => {
          const currentId = goalRouteRef.current.goalId;
          const exists = currentId && state.goalItems[currentId]?.current;
          writeGoalRoute({ goalId: exists ? currentId : null, editing: false }, true);
          setTimeout(() => void synchronize(), 0);
        }} />
        : goalRoute.goalId
          ? <GoalDetail key={goalRoute.goalId} state={state} goalStore={goalStore} goalId={goalRoute.goalId} onEdit={() => writeGoalRoute({ goalId: goalRoute.goalId, editing: true })} onBack={() => writeGoalRoute({ goalId: null, editing: false })} confirm={options => setConfirm(options)} notify={message => setNotice(message)} changed={() => { void synchronize(); }} />
          : <GoalList state={state} onOpen={goalId => writeGoalRoute({ goalId, editing: false })} onCreate={() => writeGoalRoute({ goalId: null, editing: true })} />)}
      {view === 'assistant' && <Assistant api={api} userId={userId} confirm={options => setConfirm(options)} draftChanged={(dirty, path) => { assistantDraft.current = dirty; assistantPath.current = path; }} />}
      {view === 'edit' && editorTarget && (() => {
        const entryId = editorTarget.type === 'diary' ? `diary:${editorTarget.date}` : editorTarget.id;
        const entry = state.items[entryId];
        const editingDiary = editorTarget.type === 'diary';
        const pastCreate = !entry?.current && !canCreateDate(editorTarget.date, today());
        if (pastCreate) return <section className="editor-page" aria-label="不可新增">
          <header className="editor-page-header">
            <button type="button" className="text-button editor-back" onClick={requestCloseEditor}>← 返回</button>
            <h1 className="editor-page-date">{dateTitle(editorTarget.date)}</h1>
          </header>
          <p className="muted">只能记录今天或昨天的日记或动态，更早的日期不能新增。</p>
        </section>;
        return <section className="editor-page" aria-label={editingDiary ? '编辑日记' : '编辑此刻动态'}>
          <header className="editor-page-header">
            <button type="button" className="text-button editor-back" onClick={requestCloseEditor}>← 返回</button>
            <h1 className="editor-page-date">{dateTitle(editorTarget.date)}</h1>
          </header>
          <Editor
            key={`${entryId}:${editorTarget.date}`}
            store={store}
            media={media}
            id={entryId}
            type={editingDiary ? 'diary' : 'moment'}
            date={editorTarget.date}
            autoLocation={editingDiary && editorTarget.date === today() ? autoLocation : false}
            item={entry}
            setEditing={value => { editing.current = value; }}
            registerSave={save => { editorSave.current = save; }}
            onPreviewPhoto={openPhoto}
            saved={() => finishEditing(editingDiary ? '日记已保存。' : '此刻动态已保存。')}
            remove={editingDiary && entry?.current ? () => setConfirm({
              title: '删除这篇日记？',
              text: '删除会同步到其他设备。当天的动态会继续保留。',
              action: async () => { await store.remove(entryId, entry.version); await finishEditing('日记已删除。'); }
            }) : undefined}
          />
        </section>;
      })()}
      {view === 'settings' && <div className="settings-content">
        <div className="settings-tabs" role="tablist" aria-label="我的设置分类">
          {([{ id: 'storage', label: '数据存储' }, { id: 'mcp', label: 'MCP 连接' }, { id: 'logout', label: '退出登录' }] as const).map((item, index) => <button key={item.id} id={`settings-tab-${item.id}`} type="button" role="tab" aria-selected={settingsTab === item.id} aria-controls={`settings-panel-${item.id}`} tabIndex={settingsTab === item.id ? 0 : -1} className={settingsTab === item.id ? 'active' : ''} onClick={() => changeSettingsTab(item.id)} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); const tabs: SettingsTab[] = ['storage', 'mcp', 'logout']; const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]; changeSettingsTab(next); requestAnimationFrame(() => document.getElementById(`settings-tab-${next}`)?.focus()); } }}>
            {item.label}
          </button>)}
        </div>
        {settingsTab === 'storage' && <div className="settings-panel" id="settings-panel-storage" role="tabpanel" aria-labelledby="settings-tab-storage">
          <section className="settings-section"><h3>云端存储</h3><dl className="storage-facts"><div><dt>日记</dt><dd>{entries.filter(entry => entry.type === 'diary').length} 篇</dd></div><div><dt>此刻动态</dt><dd>{entries.filter(entry => entry.type === 'moment').length} 则</dd></div><div><dt>写下的字</dt><dd>{entries.reduce((total, entry) => total + words(entry.content), 0).toLocaleString()}</dd></div></dl></section>
          <section className="settings-section"><h3>写作设置</h3>
            <label className="setting-toggle"><input type="checkbox" checked={autoLocation} disabled={locationWorking} onChange={event => toggleAutoLocation(event.target.checked)} /><span><strong>自动记录位置与天气</strong><small>开启后，写今天的日记时会自动获取地点和天气，可在日记里手动修改。默认关闭。</small></span></label>
            {locationError && <p className="error" role="alert">{locationError}</p>}
          </section>
          <section className="settings-section"><h3>本地备份</h3><div className="button-row"><button className="secondary" onClick={() => void run(async () => {
            const archive = await exportArchive(store, media, goalStore); const url = URL.createObjectURL(archive);
            const anchor = document.createElement('a'); anchor.href = url; anchor.download = `一万字日记备份-${today()}.zip`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setNotice('已生成含图片的明文备份，请妥善保管。');
          })}>导出文件</button><label className="secondary file-button">导入文件<input type="file" accept=".zip,.json,application/zip,application/json" aria-label="选择日记备份文件" onChange={event => {
            const file = event.target.files?.[0]; event.target.value = '';
            if (!file) return;
            if (file.size > 300 * 1024 * 1024) { setError('请选择小于 300 MB 的备份文件。'); return; }
            setConfirm({ title: '恢复到当前微信账号？', text: '仅添加本机缺少的正式记录、目标、复盘和图片，并上传到当前账号的云端空间。请只导入你自己的备份。', action: async () => { try { const result = await importArchive(file, store, media, goalStore); setNotice(`恢复 ${result.imported} 条，跳过 ${result.skipped} 条。`); void synchronize(); } catch (failure) { if (failure instanceof DiaryError) throw failure; throw new DiaryError('BACKUP_READ', '文件无法读取，请重新选择文件，并确认它仍在本机可用。'); } } });
          }} /></label></div></section>
        </div>}
        {settingsTab === 'mcp' && <div className="settings-panel" id="settings-panel-mcp" role="tabpanel" aria-labelledby="settings-tab-mcp">
          <McpPanel api={api} openConfirm={options => setConfirm(options)} notify={message => setNotice(message)} />
        </div>}
        {settingsTab === 'logout' && <div className="settings-panel" id="settings-panel-logout" role="tabpanel" aria-labelledby="settings-tab-logout">
          <section className="settings-section"><button className="secondary danger" onClick={() => void run(logout)}>退出登录</button></section>
        </div>}
      </div>}
    </main>
    {notice && <div className="toast" role="status">{notice}</div>}
    {photoView && <PhotoViewer media={media} attachments={photoView.attachments} index={photoView.index} setIndex={index => setPhotoView({ ...photoView, index })} close={() => setPhotoView(null)} />}
    {confirm && <Modal title={confirm.title} close={() => setConfirm(null)}><p className="confirm-text">{confirm.text}</p><div className="button-row modal-footer"><button className="secondary" onClick={() => { const cancel = confirm.onCancel; setConfirm(null); cancel?.(); }}>{confirm.cancelLabel || '取消'}</button><button className="primary" onClick={() => { const action = confirm.action; setConfirm(null); void run(action); }}>{confirm.confirmLabel || '确认'}</button></div></Modal>}
    {authNeeded && <Modal title="重新验证微信账号" wide close={() => setAuthNeeded(false)}><p className="modal-caption">请使用原微信账号。不同账号的本机记录始终分开保存。</p><Login notice="" expectedUser={userId} onLogin={async session => { if (session.userId !== userId) { setError('登录账号与此空间不同，原账号文字仍保留。请使用原微信账号重新扫码。'); return; } setAuthNeeded(false); setError(''); void synchronize(); }} /></Modal>}
  </div>;
}

function Editor({ store, media, id, type, date, item, autoLocation = false, setEditing, saved, remove, registerSave, onPreviewPhoto }: { store: DiaryStore; media: MediaStore; id: string; type: Kind; date: string; item?: Item; autoLocation?: boolean; setEditing: (value: boolean) => void; saved: () => Promise<void>; remove?: () => void; registerSave?: (save: (() => Promise<boolean>) | null) => void; onPreviewPhoto?: (attachments: Attachment[], index: number) => void }) {
  const entryId = useRef(id).current;
  const [input, setInput] = useState<EntryInput>(() => item?.current ? { ...item.current, title: '', attachments: [...(item.current.attachments || [])] } : { type, date, title: '', content: '', place: '', weather: '', attachments: [] });
  const [version, setVersion] = useState(item?.version ?? 0);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [photoWorking, setPhotoWorking] = useState(false);
  const versionRef = useRef(version);
  const composing = useRef(false);
  const inputRef = useRef(input);
  inputRef.current = input;
  const labelId = useId();
  const isTodayDiary = type === 'diary' && date === today();
  const writingDay = date === today() ? '今天' : date === shiftDate(today(), -1) ? '昨天' : '那一天';
  const placeholder = type === 'diary' ? `${writingDay}有什么想写给自己？\n\n不必写得完整，从一句话开始。` : date === today() ? '此时此刻，有什么想留下？' : '那时有什么想留下的？';
  const showLocationFields = type === 'diary' && Boolean(input.place || input.weather || item?.current?.place || item?.current?.weather);
  const attachments = input.attachments || [];
  useEffect(() => { setEditing(dirty); return () => setEditing(false); }, [dirty]);
  useEffect(() => {
    if (!autoLocation || !isTodayDiary || item?.current?.place || item?.current?.weather || !navigator.geolocation) return;
    let active = true;
    navigator.geolocation.getCurrentPosition(async position => {
      try {
        const result = await api.weather(position.coords.latitude, position.coords.longitude);
        if (!active) return;
        const previous = inputRef.current;
        const place = previous.place || result.place || '';
        const weather = previous.weather || result.weather || '';
        if (!place && !weather) return;
        if (place !== previous.place || weather !== previous.weather) {
          setInput({ ...previous, place, weather }); setDirty(true); setEditing(true);
        }
      } catch {}
    }, () => {}, { timeout: 8000, maximumAge: 300000 });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!dirty && !saving) {
      const next = item?.current ? { ...item.current, title: '', attachments: [...(item.current.attachments || [])] } : { type, date, title: '', content: '', place: '', weather: '', attachments: [] };
      setInput(next); setVersion(item?.version || 0); versionRef.current = item?.version || 0;
    }
  }, [item?.version, item?.current?.updatedAt]);
  function change(next: EntryInput) {
    setInput(next); setDirty(true); setEditing(true); setError('');
  }
  async function addPhotos(files: File[]) {
    if (!files.length || photoWorking || saving) return;
    const remaining = 9 - (inputRef.current.attachments?.length || 0);
    if (files.length > remaining) { setError(`每篇记录最多添加 9 张图片，还可以添加 ${Math.max(0, remaining)} 张。`); return; }
    setPhotoWorking(true); setError('');
    try {
      const added = await media.addFiles(files, remaining);
      change({ ...inputRef.current, attachments: [...(inputRef.current.attachments || []), ...added] });
    } catch (failure) { setError(messageOf(failure)); }
    finally { setPhotoWorking(false); }
  }
  function removePhoto(index: number) {
    if (saving || photoWorking) return;
    change({ ...input, attachments: attachments.filter((_, position) => position !== index) });
  }
  async function save(event?: FormEvent): Promise<boolean> {
    event?.preventDefault();
    if (saving || composing.current) return false;
    setSaving(true); setError('');
    try {
      await store.save(input, entryId, versionRef.current);
      const current = (await store.repository.read()).items[entryId];
      setDirty(false); setEditing(false);
      setVersion(current.version); versionRef.current = current.version;
      await saved();
      return true;
    } catch (failure) { setError(messageOf(failure)); return false; }
    finally { setSaving(false); }
  }
  useEffect(() => { registerSave?.(save); return () => registerSave?.(null); });
  const stale = dirty && version !== (item?.version || 0);
  const over = chars(input.content) > limits[type];
  const empty = !input.content.trim() && !attachments.length;
  return <form className={`editor editor-${type}`} onSubmit={event => { void save(event); }} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing && !composing.current) { event.preventDefault(); void save(); } }}>
    {stale && <div className="stale-draft"><p>正式记录已在其他页面更新。当前输入仍保留，核对后再保存。</p><details><summary>查看现在的正式记录</summary><p className="preserve-text">{item?.current?.content || '此记录已删除'}</p></details><button className="secondary" type="button" onClick={() => { const currentVersion = item?.version || 0; versionRef.current = currentVersion; setVersion(currentVersion); change({ ...input, content: [input.content, item?.current?.content].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join('\n\n'), attachments: [...(item?.current?.attachments || [])] }); }}>采用最新版本</button></div>}
    {showLocationFields && <div className="place-weather-row">
      <input aria-label="地点（选填）" placeholder="地点（选填）" value={input.place} maxLength={80} disabled={saving} onChange={event => change({ ...input, place: event.target.value })} autoComplete="off" />
      <input aria-label="天气（选填）" placeholder="天气（选填）" value={input.weather} maxLength={60} disabled={saving} onChange={event => change({ ...input, weather: event.target.value })} autoComplete="off" />
    </div>}
    <label htmlFor={labelId} className="sr-only">{type === 'diary' ? '日记正文' : '此刻动态正文'}</label>
    <textarea id={labelId} className="writing-area" value={input.content} disabled={saving} placeholder={placeholder} onChange={event => change({ ...input, content: event.target.value })} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} spellCheck={false} />
    <div className="editor-photos">
      {attachments.map((attachment, index) => <PhotoTile key={attachment.id} media={media} attachment={attachment} onPreview={onPreviewPhoto ? () => onPreviewPhoto(attachments, index) : undefined}>
        <button type="button" className="photo-remove" aria-label="移除图片" disabled={saving || photoWorking} onClick={event => { event.stopPropagation(); removePhoto(index); }}>×</button>
      </PhotoTile>)}
      <label className={`photo-add ${photoWorking || saving || attachments.length >= 9 ? 'disabled' : ''}`} aria-label="添加图片">
        <span className="photo-add-plus">＋</span><span>图片</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={photoWorking || saving || attachments.length >= 9} onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; void addPhotos(files); }} />
      </label>
      <label className={`photo-add ${photoWorking || saving || attachments.length >= 9 ? 'disabled' : ''}`} aria-label="拍照">
        <span className="photo-add-plus">◎</span><span>拍照</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={photoWorking || saving || attachments.length >= 9} onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; void addPhotos(files); }} />
      </label>
    </div>
    <div className="editor-photo-meta" aria-live="polite">{photoWorking ? '正在处理图片…' : attachments.length ? `已添加 ${attachments.length} / 9 张图片` : '可添加图片或拍照，最多 9 张'}</div>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="editor-meta"><span aria-live="polite">{dirty ? '有未保存的修改' : item?.current ? '已正式保存' : '尚未保存'}</span><span className={over ? 'danger' : ''}>{chars(input.content).toLocaleString()} / {limits[type].toLocaleString()} 字</span></div>
    <div className="editor-footer"><div>{remove && <button type="button" className="text-button danger" disabled={saving} onClick={remove}>删除日记</button>}</div><div className="save-actions"><button type="submit" className="primary" disabled={saving || photoWorking || over || empty || stale}>{saving ? '保存中…' : type === 'diary' ? item?.current ? '保存修改' : '保存日记' : '保存此刻动态'}</button></div></div>
  </form>;
}
function Calendar({ entries, goals, media, onPreview, initialDate, onEditDiary, onEditMoment, onOpenGoal }: { entries: Entry[]; goals: Goal[]; media: MediaStore; onPreview: (attachments: Attachment[], index: number) => void; initialDate: string; onEditDiary: (date: string) => void; onEditMoment: (entry: Entry) => void; onOpenGoal: (goalId: string) => void }) {
  const [month, setMonth] = useState(initialDate.slice(0, 7));
  const [selected, setSelected] = useState(initialDate);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const overflowing = useEntryOverflow(`${selected}:${entries.map(entry => `${entry.id}:${entry.content.length}`).join('|')}`);
  const toggleCollapsed = (id: string) => setCollapsed(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  useEffect(() => { setSelected(initialDate); setMonth(initialDate.slice(0, 7)); }, [initialDate]);
  const current = today();
  const monthNumber = Number(month.slice(5, 7));
  const season = seasonOfMonth(monthNumber);
  const events = goalCalendarEvents(goals);
  const eventsByDate = new Map<string, typeof events>();
  events.forEach(event => { const list = eventsByDate.get(event.date) || []; list.push(event); eventsByDate.set(event.date, list); });
  const dayEvents = eventsByDate.get(selected) || [];
  const selectedFestivals = festivalsOnDate(selected);
  const dayEntries = entries.filter(entry => entry.date === selected);
  const diary = dayEntries.find(entry => entry.type === 'diary');
  const moments = dayEntries.filter(entry => entry.type === 'moment').sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id));
  return <section className="calendar-content">
    <div className={`calendar-panel season-${season} month-${monthNumber}`}>
      <div className="season-decor" aria-hidden="true"><i className="decor d1" /><i className="decor d2" /><i className="decor d3" /><i className="decor d4" /><i className="decor d5" /><i className="decor d6" /></div>
      <div className="calendar-heading"><button className="icon-button" aria-label="上个月" disabled={month <= '1000-01'} onClick={() => setMonth(shiftMonth(month, -1))}>‹</button><h2>{Number(month.slice(0, 4))} 年 {Number(month.slice(5))} 月</h2><button className="icon-button" aria-label="下个月" disabled={month >= '9999-12'} onClick={() => setMonth(shiftMonth(month, 1))}>›</button><button className="text-button" onClick={() => { setMonth(current.slice(0, 7)); setSelected(current); }}>今天</button></div>
      <div className="calendar-week">{'一二三四五六日'.split('').map((value, index) => <span key={value} className={index >= 5 ? 'weekend' : ''}>{value}</span>)}</div>
      <div className="calendar-grid">{monthGrid(month).map((date, index) => {
        const weekend = index % 7 >= 5;
        const hasDiary = entries.some(entry => entry.date === date && entry.type === 'diary');
        const count = entries.filter(entry => entry.date === date && entry.type === 'moment').length;
        const hasRecord = hasDiary || count > 0;
        const ring = date && hasRecord ? ringVariant(date, RING_PATHS.length) : 0;
        const goalEvents = date ? eventsByDate.get(date) || [] : [];
        const goalKinds = new Set(goalEvents.map(event => event.kind));
        const festivals = date ? festivalsOnDate(date) : [];
        const festivalNames = festivals.map(item => item.name).join('·');
        const festivalText = festivals.length ? festivals[0].name : '';
        const festivalKind = festivals.length ? festivals[0].kind : '';
        const ariaParts = [date];
        if (hasRecord) ariaParts.push('有记录');
        if (goalEvents.length) ariaParts.push(`目标${goalEvents.map(event => presentGoalEvent(event, current).tag).join('、')}`);
        if (festivalNames) ariaParts.push(festivalNames);
        return date ? <button key={date} className={`calendar-day ${weekend ? 'weekend' : ''} ${date === current ? 'today' : ''} ${date === selected ? 'selected' : ''}`} aria-label={ariaParts.join('，')} aria-pressed={date === selected} onClick={() => setSelected(date)}><span className={`calendar-day-number ${hasRecord ? 'has-record' : ''}`}>{Number(date.slice(8))}{hasRecord && <svg className="record-ring" viewBox="0 0 40 32" style={{ transform: `translate(-50%, -50%) rotate(${RING_TILTS[ring]}deg)` }} aria-hidden="true"><path d={RING_PATHS[ring]} /></svg>}</span>{festivalText && <small className={`calendar-festival ${festivalKind}`}>{festivalText}</small>}<div className="day-markers">{goalKinds.has('created') && <i className="goal-dot created" />}{goalKinds.has('deadline') && <i className="goal-dot deadline" />}{goalKinds.has('ended') && <i className="goal-dot ended" />}</div></button> : <span className={`calendar-blank ${weekend ? 'weekend' : ''}`} key={`blank-${index}`} />;
      })}</div>
      <p className="calendar-legend"><span><i className="legend-ring" /> 有记录</span><span><i className="goal-dot created" /> 开始</span><span><i className="goal-dot deadline" /> 截止</span><span><i className="goal-dot ended" /> 结束</span><span>点选日期，查看当天记录</span></p>
      <p className="calendar-relative" aria-live="polite">{relativeDayLabel(selected, current)}</p>
    </div>
    <section className="calendar-day-detail" aria-live="polite" aria-label={`${selected} 的记录`}>
      <div className="section-heading calendar-detail-heading"><h2 className="section-title">{dateTitle(selected)}</h2>{selectedFestivals.length > 0 && <span className="calendar-detail-festivals">{selectedFestivals.map(item => <span key={item.name} className={`festival-tag ${item.kind}`}>{item.name}</span>)}</span>}</div>
      {dayEvents.length > 0 && <section className="calendar-goals" aria-label="当天的目标">
        <div className="section-heading calendar-goals-heading"><h2 className="section-title">目标 <span className="section-meta">{dayEvents.length}</span></h2></div>
        <div className="calendar-goal-list">{dayEvents.map(event => { const view = presentGoalEvent(event, current); return <button key={event.key} type="button" className="calendar-goal-item" onClick={() => onOpenGoal(event.goalId)} aria-label={`${view.tag}，${view.title}${view.meta ? `，${view.meta}` : ''}`}>
          <span className={`goal-event-tag ${view.kind} ${view.status}`}>{view.tag}</span>
          <span className="calendar-goal-main"><span className="calendar-goal-title">{view.title}</span>{view.meta && <span className="calendar-goal-meta">{view.meta}</span>}</span>
          <span className="calendar-goal-arrow" aria-hidden="true">›</span>
        </button>; })}</div>
      </section>}
      <div className="section-heading calendar-diary-heading"><h2 className="section-title">日记</h2></div>
      {diary ? <article className="paper-card diary-card calendar-detail-card">
        <div className="entry-head"><span>{words(diary.content).toLocaleString()} 字</span>{diary.content && overflowing[diary.id] && <CollapseToggle collapsed={collapsed.has(diary.id)} onClick={() => toggleCollapsed(diary.id)} entryId={diary.id} />}</div>
        {(diary.place || diary.weather) && <div className="diary-place-weather">{[diary.place, diary.weather].filter(Boolean).join(' · ')}</div>}
        {diary.content && <p className={`entry-body ${collapsed.has(diary.id) ? 'collapsed' : ''}`} data-entry-body={diary.id} data-collapse-lines="5">{diary.content}</p>}
        <EntryImages media={media} attachments={diary.attachments} onPreview={index => onPreview(diary.attachments, index)} />
        <div className="entry-foot"><button type="button" className="entry-action foot-action" onClick={() => onEditDiary(diary.date)}>编辑</button></div>
      </article> : <p className="muted calendar-empty">这一天没有日记</p>}
      <div className="section-heading calendar-moments-heading"><h2 className="section-title">此刻动态 <span className="section-meta">{moments.length} 则</span></h2></div>
      {moments.length ? <div className="moment-list">{moments.map(entry => <article className="moment-entry" key={entry.id}>
        <div className="moment-time"><span>{new Date(entry.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>{entry.content && overflowing[entry.id] && <CollapseToggle collapsed={collapsed.has(entry.id)} onClick={() => toggleCollapsed(entry.id)} entryId={entry.id} />}</div>
        {entry.content && <p className={`entry-body ${collapsed.has(entry.id) ? 'collapsed' : ''}`} data-entry-body={entry.id} data-collapse-lines="6">{entry.content}</p>}
        <EntryImages media={media} attachments={entry.attachments} onPreview={index => onPreview(entry.attachments, index)} />
        <div className="entry-foot"><button type="button" className="entry-action foot-action" onClick={() => onEditMoment(entry)}>编辑</button></div>
      </article>)}</div> : <p className="muted calendar-empty">这一天没有动态</p>}
    </section>
  </section>;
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
  return <section className="search-content"><form onSubmit={search} className="search-form"><label className="search-input"><Icon name="search" /><input type="search" aria-label="搜索日记和此刻动态" placeholder="搜索正文中的文字" value={query} maxLength={100} onChange={event => setQuery(event.target.value)} /></label><button className="primary" disabled={working || !query.trim()}>{working ? '搜索中…' : '搜索'}</button><label className="search-filter">记录类型<select aria-label="搜索记录类型" value={filter} onChange={event => { setFilter(event.target.value as Kind | 'all'); setResults(null); }}><option value="all">全部记录</option><option value="diary">日记</option><option value="moment">此刻动态</option></select></label></form>{notice && <p className="notice" role="status">{notice}</p>}{results ? <><p className="search-count" role="status">找到 {results.length} 条记录</p><div className="search-results">{results.map(entry => <button key={entry.id} className="search-result" onClick={() => void select(entry)}><small>{entry.date} · {entry.type === 'diary' ? '日记' : '此刻动态'}</small><h3><Highlight text={entry.type === 'diary' ? (entry.title || entry.content.split('\n')[0].slice(0, 30) || '日记') : (entry.title || '那一刻的想法')} query={searched} /></h3><p><Highlight text={entry.content} query={searched} /></p></button>)}</div>{!results.length && <div className="empty-state"><h2>还没找到这句话</h2><p>试试更短的关键词，或换一种记录类型。</p></div>}</> : null}</section>;
}

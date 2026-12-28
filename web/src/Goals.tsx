import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { chars, shiftDate, today } from './domain';
import { activeGoalsOf, allReviewsOf, endedGoalsOf, reviewsOf } from './goal-store';
import type { GoalStore } from './goal-store';
import { countdownLabel, deadlineFromDays, endedLabel, formatEndedTime, goalDayCountLimit, goalTitleLimit, parseDayCount, remainingDays, reviewLimit, statusLabel } from './goal-domain';
import type { Goal, GoalStatus, GoalReview } from './goal-domain';
import type { Account } from './repository';
import './goals.css';

const messageOf = (failure: unknown) => failure instanceof Error ? failure.message : '操作未完成，请重试。';
type Confirm = (options: { title: string; text: string; action: () => Promise<void>; confirmLabel?: string; cancelLabel?: string; onCancel?: () => void }) => void;

export function GoalList({ state, onOpen, onCreate }: { state: Account; onOpen: (goalId: string) => void; onCreate: () => void }) {
  const current = today();
  const active = activeGoalsOf(state);
  const ended = endedGoalsOf(state);
  const counts = new Map<string, number>();
  allReviewsOf(state).forEach(review => counts.set(review.goalId, (counts.get(review.goalId) || 0) + 1));
  const meta = (goal: Goal) => {
    const count = counts.get(goal.id) || 0;
    return <span className="goal-card-meta"><span>截止 {goal.deadline}</span><span>{count ? `${count} 条复盘` : '还没有复盘'}</span></span>;
  };
  return <section className="goals-content" aria-labelledby="goals-title">
    <header className="goals-header">
      <div><p className="eyebrow">阶段目标</p><h1 id="goals-title">目标</h1><p className="muted">给阶段一个期限，定期记下进展。</p></div>
      <button type="button" className="primary new-goal" onClick={onCreate}>新建目标</button>
    </header>
    {active.length > 0 && <section className="goal-section" aria-label="进行中的目标">
      <h2 className="goal-section-title">进行中 <span>{active.length}</span></h2>
      <div className="goal-list">{active.map(goal => {
        const overdue = goal.deadline < current;
        const label = countdownLabel(goal, current);
        return <button key={goal.id} type="button" className={`goal-card paper-card ${overdue ? 'overdue' : ''}`} aria-label={`${goal.title}，${label}`} onClick={() => onOpen(goal.id)}>
          <span className="goal-card-top"><span className="goal-card-title">{goal.title}</span><span className={`goal-countdown ${overdue ? 'overdue' : ''}`}>{label}</span></span>
          {meta(goal)}
        </button>;
      })}</div>
    </section>}
    {!active.length && !ended.length && <div className="paper-card empty-goal">
      <h2>还没有目标</h2>
      <p className="muted">定一个带截止日期的阶段目标，定期记下进展。</p>
      <button type="button" className="primary" onClick={onCreate}>新建目标</button>
    </div>}
    {ended.length > 0 && <section className="goal-section" aria-label="已结束的目标">
      <h2 className="goal-section-title">已结束 <span>{ended.length}</span></h2>
      <div className="goal-list">{ended.map(goal => <button key={goal.id} type="button" className="goal-card paper-card ended" aria-label={`${goal.title}，${statusLabel(goal.status)}，${endedLabel(goal)}`} onClick={() => onOpen(goal.id)}>
        <span className="goal-card-top"><span className="goal-card-title">{goal.title}</span><span className="goal-status">{statusLabel(goal.status)}</span></span>
        {meta(goal)}
        <span className="goal-card-ended">{endedLabel(goal)}</span>
      </button>)}</div>
    </section>}
  </section>;
}

export function GoalDetail({ state, goalStore, goalId, onEdit, onBack, confirm, notify, changed }: {
  state: Account; goalStore: GoalStore; goalId: string; onEdit: () => void; onBack: () => void; confirm: Confirm; notify: (message: string) => void; changed: () => void;
}) {
  const item = state.goalItems[goalId];
  const goal = item && item.kind === 'goal' && item.current ? item.current as Goal : null;
  const reviews = reviewsOf(state, goalId);
  const current = today();
  const [draft, setDraft] = useState('');
  const [editId, setEditId] = useState('');
  const [editDraft, setEditDraft] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (editId && !reviews.some(review => review.id === editId)) { setEditId(''); setEditDraft(''); } }, [reviews, editId]);
  async function run(action: () => Promise<void>) {
    if (working) return;
    setWorking(true); setError('');
    try { await action(); if (alive.current) notify('已保存，正在同步。'); changed(); }
    catch (failure) { if (alive.current) setError(messageOf(failure)); }
    finally { if (alive.current) setWorking(false); }
  }
  if (!goal || !item) return <section className="goals-content" aria-labelledby="goal-missing">
    <div className="paper-card empty-goal"><h2 id="goal-missing">这个目标已不存在</h2><p className="muted">它可能已被删除。</p><button type="button" className="secondary" onClick={onBack}>返回目标列表</button></div>
  </section>;
  const overdue = goal.status === 'active' && goal.deadline < current;
  const label = countdownLabel(goal, current);
  const endedText = goal.status !== 'active' ? endedLabel(goal) : '';
  async function saveReview() {
    if (!goal) return;
    const text = draft;
    await run(async () => { await goalStore.createReview(goal.id, text); if (alive.current) setDraft(''); });
  }
  async function saveEdit(review: GoalReview) {
    const reviewItem = state.goalItems[review.id];
    if (!reviewItem) return;
    await run(async () => { await goalStore.updateReview(review.id, editDraft, reviewItem.version); if (alive.current) { setEditId(''); setEditDraft(''); } });
  }
  function removeReview(review: GoalReview) {
    const reviewItem = state.goalItems[review.id];
    if (!reviewItem) return;
    confirm({ title: '删除这条复盘？', text: '删除会同步到其他设备，且不能恢复。', confirmLabel: '删除', action: async () => { await goalStore.removeReview(review.id, reviewItem.version); notify('复盘已删除，正在同步。'); changed(); } });
  }
  function changeStatus(status: GoalStatus) {
    if (!item) return;
    void run(async () => { await goalStore.setGoalStatus(goal!.id, status, item.version); });
  }
  function removeGoal() {
    if (!item) return;
    confirm({ title: '删除这个目标？', text: '目标和它下面的全部复盘记录都会被删除，并同步到其他设备，不能恢复。', confirmLabel: '删除', action: async () => { await goalStore.removeGoal(goal!.id, item.version); notify('目标已删除，正在同步。'); changed(); onBack(); } });
  }
  return <section className="goals-content" aria-labelledby="goal-title">
    <header className="goal-detail-header"><button type="button" className="text-button" onClick={onBack}>← 目标列表</button></header>
    {error && <p className="error" role="alert">{error}</p>}
    <article className={`paper-card goal-summary ${overdue ? 'overdue' : ''}`}>
      <div className="goal-summary-top"><h1 id="goal-title">{goal.title}</h1>{goal.status === 'active' && <span className={`goal-countdown ${overdue ? 'overdue' : ''}`}>{label}</span>}</div>
      <p className="goal-summary-meta"><span>截止 {goal.deadline}</span><span>{statusLabel(goal.status)}</span></p>
      {goal.status === 'active' && <div className="goal-actions">
        <button type="button" className="secondary" onClick={onEdit}>编辑</button>
        <button type="button" className="secondary" disabled={working} onClick={() => changeStatus('completed')}>标记完成</button>
        <button type="button" className="secondary" disabled={working} onClick={() => changeStatus('abandoned')}>放弃</button>
        <button type="button" className="text-button danger goal-delete" onClick={removeGoal}>删除目标</button>
      </div>}
    </article>
    {goal.status === 'active' && <form className="paper-card review-composer" onSubmit={event => { event.preventDefault(); void saveReview(); }}>
      <label htmlFor="goal-review-draft">记一条复盘</label>
      <textarea id="goal-review-draft" value={draft} placeholder="写下这段时间的进展、卡点和下一步…" rows={4} onChange={event => { setDraft(event.target.value); setError(''); }} disabled={working} />
      <div className="review-composer-foot"><small className={chars(draft) > reviewLimit ? 'danger' : ''}>{chars(draft)} / {reviewLimit}</small><button type="submit" className="primary" disabled={working || !draft.trim() || chars(draft) > reviewLimit}>{working ? '保存中…' : '记下复盘'}</button></div>
    </form>}
    <section className="goal-reviews" aria-label="复盘记录">
      <h2 className="goal-section-title">复盘记录 <span>{reviews.length + 1 + (endedText ? 1 : 0)}</span></h2>
      <div className="review-list">
        <article className="review-entry review-created"><p className="review-created-text">创建于 {formatEndedTime(goal.createdAt)}</p></article>
        {reviews.map(review => <article key={review.id} className="review-entry">
          <header className="review-head"><time dateTime={review.date}>{review.date}</time>{editId !== review.id && <span className="review-actions"><button type="button" className="text-button" onClick={() => { setEditId(review.id); setEditDraft(review.content); setError(''); }}>编辑</button><button type="button" className="text-button danger" onClick={() => removeReview(review)}>删除</button></span>}</header>
          {editId === review.id ? <form onSubmit={event => { event.preventDefault(); void saveEdit(review); }}>
            <label className="sr-only" htmlFor={`edit-${review.id}`}>编辑复盘内容</label>
            <textarea id={`edit-${review.id}`} value={editDraft} rows={4} onChange={event => setEditDraft(event.target.value)} disabled={working} />
            <div className="review-composer-foot"><small className={chars(editDraft) > reviewLimit ? 'danger' : ''}>{chars(editDraft)} / {reviewLimit}</small><span className="button-row"><button type="button" className="secondary" onClick={() => { setEditId(''); setEditDraft(''); setError(''); }} disabled={working}>取消</button><button type="submit" className="primary" disabled={working || !editDraft.trim() || chars(editDraft) > reviewLimit}>保存</button></span></div>
          </form> : <p className="review-content">{review.content}</p>}
        </article>)}
        {endedText && <article className="review-entry review-ended"><p className="review-ended-text"><span className={`goal-ended-tag ${goal.status}`}>{statusLabel(goal.status)}</span>{endedText}</p></article>}
        {!reviews.length && !endedText && <article className="review-entry review-empty"><p className="review-empty-text">还没有复盘记录。偶尔写下进展，回看时会更有头绪。</p></article>}
      </div>
    </section>
  </section>;
}

export function GoalEditor({ state, goalStore, goalId, onDone, notify, changed, draftChanged }: {
  state: Account; goalStore: GoalStore; goalId: string | null; onDone: () => void; notify: (message: string) => void; changed: () => void; draftChanged: (dirty: boolean) => void;
}) {
  const current = today();
  const item = goalId ? state.goalItems[goalId] : undefined;
  const goal = item && item.kind === 'goal' && item.current ? item.current as Goal : null;
  const defaultDeadline = goal ? goal.deadline : shiftDate(current, 30);
  const dayCountFor = (deadline: string) => {
    const difference = remainingDays(deadline, current);
    return String(difference >= 1 && difference <= goalDayCountLimit ? difference : 1);
  };
  const [title, setTitle] = useState(goal ? goal.title : '');
  const [mode, setMode] = useState<'date' | 'days'>(goal ? 'date' : 'days');
  const [dateValue, setDateValue] = useState(defaultDeadline);
  const [daysValue, setDaysValue] = useState(goal ? dayCountFor(defaultDeadline) : '30');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const initial = useRef({ title: goal ? goal.title : '', deadline: defaultDeadline });
  const parsedDays = parseDayCount(daysValue);
  const deadline = mode === 'days' ? (parsedDays !== null ? deadlineFromDays(parsedDays, current) : '') : dateValue;
  const deadlineOk = mode === 'date' ? Boolean(dateValue) && (dateValue >= current || (goal ? dateValue === goal.deadline : false)) : parsedDays !== null;
  const dirty = title !== initial.current.title || deadline !== initial.current.deadline;
  useEffect(() => { draftChanged(dirty); }, [dirty]);
  useEffect(() => () => draftChanged(false), []);
  const clean = title.trim();
  const canSave = clean.length > 0 && chars(clean) <= goalTitleLimit && deadlineOk;
  if (goalId && (!goal || !item)) return <section className="goals-content" aria-labelledby="goal-missing">
    <div className="paper-card empty-goal"><h2 id="goal-missing">这个目标已不存在</h2><p className="muted">它可能已被删除。</p><button type="button" className="secondary" onClick={onDone}>返回目标列表</button></div>
  </section>;
  if (goal && goal.status !== 'active') return <section className="goals-content" aria-labelledby="goal-ended">
    <div className="paper-card empty-goal"><h2 id="goal-ended">已结束的目标不能修改</h2><p className="muted">不能再调整标题或截止日期。</p><button type="button" className="secondary" onClick={onDone}>返回</button></div>
  </section>;
  function switchMode(next: 'date' | 'days') {
    if (next === mode) return;
    if (next === 'days') setDaysValue(dayCountFor(dateValue || shiftDate(current, 30)));
    else if (parsedDays !== null) setDateValue(deadlineFromDays(parsedDays, current));
    setMode(next); setError('');
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (working || !canSave) return;
    setWorking(true); setError('');
    try {
      if (goalId && goal && item) await goalStore.updateGoal(goalId, { title: clean, deadline }, item.version);
      else await goalStore.createGoal({ title: clean, deadline });
      draftChanged(false);
      notify('目标已保存，正在同步。');
      changed();
      onDone();
    } catch (failure) { setError(messageOf(failure)); setWorking(false); }
  }
  function cancel() { draftChanged(false); onDone(); }
  const daysPreview = parsedDays !== null ? `截止 ${deadlineFromDays(parsedDays, current)}（剩余 ${parsedDays} 天）` : `请输入 1 至 ${goalDayCountLimit} 的整数天数。`;
  return <section className="goals-content" aria-labelledby="goal-edit-title">
    <header className="goal-detail-header"><button type="button" className="text-button" onClick={cancel}>← 返回</button><h1 id="goal-edit-title" className="serif">{goalId ? '编辑目标' : '新建目标'}</h1></header>
    {error && <p className="error" role="alert">{error}</p>}
    <form className="paper-card goal-form" onSubmit={event => void save(event)}>
      <label className="goal-field"><span>目标标题</span><input value={title} maxLength={goalTitleLimit} placeholder="例如：读完三本书" autoFocus onChange={event => { setTitle(event.target.value); setError(''); }} disabled={working} /><small>{chars(clean)} / {goalTitleLimit}</small></label>
      <div className="goal-field"><span>截止日期</span>
        <div className="goal-mode-toggle" role="group" aria-label="截止日期输入方式">
          <button type="button" className={mode === 'date' ? 'active' : ''} aria-pressed={mode === 'date'} onClick={() => switchMode('date')} disabled={working}>按日期</button>
          <button type="button" className={mode === 'days' ? 'active' : ''} aria-pressed={mode === 'days'} onClick={() => switchMode('days')} disabled={working}>按天数</button>
        </div>
        {mode === 'date'
          ? <><input type="date" value={dateValue} min={current} aria-label="截止日期" onChange={event => { setDateValue(event.target.value); setError(''); }} disabled={working} /><small>{deadlineOk ? '' : '截止日期不能早于今天'}</small></>
          : <><div className="goal-days-row"><input type="number" inputMode="numeric" min={1} max={goalDayCountLimit} step={1} value={daysValue} placeholder="例如：10" aria-label="完成天数" onChange={event => { setDaysValue(event.target.value); setError(''); }} disabled={working} /><span>天</span></div><small className={`goal-days-preview ${parsedDays === null ? 'goal-days-error' : ''}`}>{daysPreview}</small></>}
      </div>
      <div className="button-row goal-form-actions"><button type="button" className="secondary" onClick={cancel} disabled={working}>取消</button><button type="submit" className="primary" disabled={working || !canSave}>{working ? '保存中…' : goalId ? '保存' : '创建目标'}</button></div>
    </form>
  </section>;
}

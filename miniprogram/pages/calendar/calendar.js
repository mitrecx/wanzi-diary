const { formatDate, dateParts, dateLabel, createMonthGrid, shiftMonth, canCreateDate, relativeDayLabel, ringVariant, seasonOfMonth } = require('../../lib/calendar');
const { goalCalendarEvents, presentGoalEvent } = require('../../lib/goal-store');
const { festivalsOnDate } = require('../../lib/festivals');
const { presentEntry, openEditor, protectPage } = require('../../lib/presentation');

Page({
  data: { month: '', monthLabel: '', monthNumber: 1, season: 'winter', today: '', selectedDate: '', selectedLabel: '', relativeLabel: '', isToday: true, canCreate: true, grid: [], weekdays: ['一', '二', '三', '四', '五', '六', '日'], diary: null, moments: [], goals: [], goalDates: [], festivals: [], collapsed: {}, overflowing: {}, recordedDays: 0, error: '' },
  onLoad() { const today = formatDate(new Date()); const monthNumber = Number(today.slice(5, 7)); this.setData({ month: today.slice(0, 7), monthNumber, season: seasonOfMonth(monthNumber), selectedDate: today, today }); },
  onShow() { protectPage(); this.refresh(); if (getApp().requestSync) getApp().requestSync(); },
  readGoals() {
    const goalStore = getApp().getGoalStore ? getApp().getGoalStore() : null;
    return goalStore ? goalStore.listGoals() : [];
  },
  refresh() {
    const today = formatDate(new Date());
    try {
      const store = getApp().getStore();
      const goals = this.readGoals();
      const allEvents = goalCalendarEvents(goals).map(event => presentGoalEvent(event, today));
      const goalDates = Array.from(new Set(allEvents.map(event => event.date)));
      const eventsByDate = {};
      allEvents.forEach(event => { (eventsByDate[event.date] = eventsByDate[event.date] || []).push(event); });
      const month = this.data.month || today.slice(0, 7);
      const summaries = store.listMonth(month);
      const selectedDate = this.data.selectedDate || today;
      const day = store.listDay(selectedDate);
      const [year, monthNumber] = month.split('-').map(Number);
      const moments = day.moments.slice().sort((first, second) => second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
      const media = getApp().getMedia ? getApp().getMedia() : null;
      const collapsed = this.data.collapsed || {};
      const overflowing = this.data.overflowing || {};
      const decorate = entry => entry ? { ...entry, collapsed: Boolean(collapsed[entry.id]), canCollapse: Boolean(overflowing[entry.id]) } : entry;
      const diary = decorate(presentEntry(day.diary, media));
      const presented = moments.map(entry => decorate(presentEntry(entry, media)));
      const selectedGoals = allEvents.filter(event => event.date === selectedDate);
      const grid = createMonthGrid(month, today, summaries, goalDates).map((cell, index) => {
        const festivals = festivalsOnDate(cell.date);
        const festivalNames = festivals.map(item => item.name).join('·');
        const dayEvents = eventsByDate[cell.date] || [];
        const goalKinds = dayEvents.map(event => event.kind);
        const goalCreated = goalKinds.includes('created');
        const goalDeadline = goalKinds.includes('deadline');
        const goalEnded = goalKinds.includes('ended');
        const hasRecord = Boolean(cell.hasDiary || cell.momentCount);
        return {
          ...cell,
          weekend: index % 7 >= 5,
          hasGoal: goalCreated || goalDeadline || goalEnded,
          goalCreated,
          goalDeadline,
          goalEnded,
          hasRecord,
          ringVariant: ringVariant(cell.date, 6),
          festivalLabel: festivals.length ? festivals[0].name : '',
          festivalKind: festivals.length ? festivals[0].kind : '',
          ariaLabel: `${cell.date}${hasRecord ? '，有记录' : ''}${festivalNames ? `，${festivalNames}` : ''}${dayEvents.length ? `，目标${dayEvents.map(event => event.tag).join('、')}` : ''}`
        };
      });
      this.setData({ today, month, monthNumber, season: seasonOfMonth(monthNumber), monthLabel: `${year}年 ${monthNumber}月`, grid, recordedDays: summaries.length, selectedLabel: dateLabel(selectedDate, today), relativeLabel: relativeDayLabel(selectedDate, today), selectedLongLabel: dateParts(selectedDate).label, isToday: selectedDate === today, canCreate: canCreateDate(selectedDate, today), diary, moments: presented, goals: selectedGoals, festivals: festivalsOnDate(selectedDate), goalDates, error: '' }, () => this.measureOverflow());
      this.loadPhotos([diary, ...presented]);
    } catch (error) { this.setData({ error: error.message }); }
  },
  measureOverflow() {
    if (!wx.createSelectorQuery) return;
    wx.createSelectorQuery().selectAll('.entry-body').fields({ dataset: true, size: true }).exec(result => {
      const nodes = (result && result[0]) || [];
      const previous = this.data.overflowing || {};
      const collapsed = this.data.collapsed || {};
      const next = { ...previous };
      let changed = false;
      nodes.forEach(node => {
        const id = node.dataset && node.dataset.id;
        if (!id || (collapsed[id] && previous[id])) return;
        const lines = id.startsWith('diary:') ? 5 : 6;
        const overflowing = node.height > lines * 31.2 + 1;
        if (next[id] !== overflowing) { next[id] = overflowing; changed = true; }
      });
      if (changed) this.setData({ overflowing: next }, () => this.refresh());
    });
  },
  onToggleCollapse(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    const collapsed = { ...(this.data.collapsed || {}), [id]: !(this.data.collapsed || {})[id] };
    this.setData({ collapsed }, () => this.refresh());
  },
  onPreviewImage(event) {
    const id = event.currentTarget.dataset.id;
    const entry = [this.data.diary, ...(this.data.moments || [])].filter(Boolean).find(item => item.id === id);
    if (!entry || !wx.previewImage) return;
    const urls = (entry.photos || []).map(photo => photo.src).filter(Boolean);
    if (urls.length) wx.previewImage({ urls, current: event.currentTarget.dataset.src || urls[0] });
  },
  loadPhotos(entries) {
    const media = getApp().getMedia && getApp().getMedia();
    if (!media || this._loadingPhotos) return;
    const attachments = entries.filter(Boolean).flatMap(entry => entry.attachments || []).filter(item => !media.localPath(item.id, 'thumb') && !media.localPath(item.id, 'main'));
    if (!attachments.length) return;
    this._loadingPhotos = true;
    media.ensureDisplay(attachments, 'thumb').then(changed => { if (changed) this.refresh(); }).catch(() => {}).finally(() => { this._loadingPhotos = false; });
  },
  changeMonth(month) {
    const today = formatDate(new Date());
    const goals = this.readGoals();
    let selectedDate = month === today.slice(0, 7) ? today : `${month}-01`;
    if (month > today.slice(0, 7)) {
      const first = goalCalendarEvents(goals).find(event => event.date.startsWith(month));
      if (first) selectedDate = first.date;
    }
    this.setData({ month, selectedDate });
    this.refresh();
  },
  onPreviousMonth() { this.changeMonth(shiftMonth(this.data.month, -1)); },
  onNextMonth() { this.changeMonth(shiftMonth(this.data.month, 1)); },
  onMonthPick(event) { const month = event.detail.value.slice(0, 7); if (/^\d{4}-\d{2}$/.test(month)) this.changeMonth(month); },
  onSelectDay(event) {
    const date = event.currentTarget.dataset.date;
    this.setData({ selectedDate: date, month: date.slice(0, 7) });
    this.refresh();
  },
  onToday() { const today = formatDate(new Date()); this.setData({ selectedDate: today, month: today.slice(0, 7) }); this.refresh(); },
  onWriteDiary() { openEditor('diary', this.data.selectedDate, this.data.diary && this.data.diary.id); },
  onWriteMoment() { openEditor('moment', this.data.selectedDate); },
  onOpenEntry(event) { openEditor('', '', event.currentTarget.dataset.id); },
  onOpenGoal(event) {
    const id = event.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: `/pages/goal-detail/goal-detail?id=${encodeURIComponent(id)}` });
  }
});

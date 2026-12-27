const { formatDate, dateParts, dateLabel, createMonthGrid, shiftMonth, canCreateDate } = require('../../lib/calendar');
const { presentEntry, openEditor, protectPage } = require('../../lib/presentation');

Page({
  data: { month: '', monthLabel: '', today: '', selectedDate: '', selectedLabel: '', isToday: true, canCreate: true, grid: [], weekdays: ['一', '二', '三', '四', '五', '六', '日'], diary: null, moments: [], collapsed: {}, overflowing: {}, recordedDays: 0, canNext: false, error: '' },
  onLoad() { const today = formatDate(new Date()); this.setData({ month: today.slice(0, 7), selectedDate: today, today }); },
  onShow() { protectPage(); this.refresh(); if (getApp().requestSync) getApp().requestSync(); },
  refresh() {
    const today = formatDate(new Date());
    try {
      const store = getApp().getStore();
      const month = this.data.month || today.slice(0, 7);
      const summaries = store.listMonth(month);
      const selectedDate = this.data.selectedDate || today;
      const day = store.listDay(selectedDate);
      const [year, monthNumber] = month.split('-').map(Number);
      const moments = day.moments.slice().sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id));
      const media = getApp().getMedia ? getApp().getMedia() : null;
      const collapsed = this.data.collapsed || {};
      const overflowing = this.data.overflowing || {};
      const decorate = entry => entry ? { ...entry, collapsed: Boolean(collapsed[entry.id]), canCollapse: Boolean(overflowing[entry.id]) } : entry;
      const diary = decorate(presentEntry(day.diary, media));
      const presented = moments.map(entry => decorate(presentEntry(entry, media)));
      this.setData({ today, month, monthLabel: `${year}年 ${monthNumber}月`, grid: createMonthGrid(month, today, summaries), recordedDays: summaries.length, selectedLabel: dateLabel(selectedDate, today), selectedLongLabel: dateParts(selectedDate).label, isToday: selectedDate === today, canCreate: canCreateDate(selectedDate, today), diary, moments: presented, canNext: month < today.slice(0, 7), error: '' }, () => this.measureOverflow());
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
  changeMonth(month) { const today = formatDate(new Date()); this.setData({ month, selectedDate: month === today.slice(0, 7) ? today : `${month}-01` }); this.refresh(); },
  onPreviousMonth() { this.changeMonth(shiftMonth(this.data.month, -1)); },
  onNextMonth() { if (this.data.canNext) this.changeMonth(shiftMonth(this.data.month, 1)); },
  onMonthPick(event) { if (event.detail.value.slice(0, 7) <= this.data.today.slice(0, 7)) this.changeMonth(event.detail.value.slice(0, 7)); },
  onSelectDay(event) { const date = event.currentTarget.dataset.date; if (date > this.data.today) return; this.setData({ selectedDate: date, month: date.slice(0, 7) }); this.refresh(); },
  onToday() { const today = formatDate(new Date()); this.setData({ selectedDate: today, month: today.slice(0, 7) }); this.refresh(); },
  onWriteDiary() { openEditor('diary', this.data.selectedDate, this.data.diary && this.data.diary.id); },
  onWriteMoment() { openEditor('moment', this.data.selectedDate); },
  onOpenEntry(event) { openEditor('', '', event.currentTarget.dataset.id); }
});

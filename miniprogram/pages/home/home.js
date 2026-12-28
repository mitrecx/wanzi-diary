const { formatDate, shiftDate, dateParts, dateLabel, canCreateDate } = require('../../lib/calendar');
const { presentEntry, openEditor, protectPage } = require('../../lib/presentation');
const { presentActiveGoals } = require('../../lib/goal-store');

Page({
  data: { selectedDate: '', today: '', parts: {}, selectedLabel: '今天', isToday: true, canCreate: true, diary: null, moments: [], activeGoals: [], collapsed: {}, overflowing: {}, error: '', cloudMode: false },
  onLoad() { this.setData({ selectedDate: formatDate(new Date()) }); },
  onShow() {
    protectPage();
    const app = getApp();
    if (app.globalData.selectedDate) { this.setData({ selectedDate: app.globalData.selectedDate }); app.globalData.selectedDate = ''; }
    this.refresh();
    if (app.requestSync) app.requestSync();
  },
  refresh() {
    const today = formatDate(new Date());
    const selectedDate = this.data.selectedDate || today;
    try {
      const day = getApp().getStore().listDay(selectedDate);
      this.setData({ cloudMode: Boolean(getApp().getSync && getApp().getSync().status().mode === 'cloud') });
      const media = getApp().getMedia ? getApp().getMedia() : null;
      const collapsed = this.data.collapsed || {};
      const overflowing = this.data.overflowing || {};
      const decorate = entry => entry ? { ...entry, collapsed: Boolean(collapsed[entry.id]), canCollapse: Boolean(overflowing[entry.id]) } : entry;
      const diary = decorate(presentEntry(day.diary, media));
      const moments = day.moments.slice().sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id)).map(entry => decorate(presentEntry(entry, media)));
      const isToday = selectedDate === today;
      const goalStore = isToday && getApp().getGoalStore ? getApp().getGoalStore() : null;
      const activeGoals = goalStore ? presentActiveGoals(goalStore.listGoals(), today) : [];
      this.setData({ today, selectedDate, parts: dateParts(selectedDate), selectedLabel: dateLabel(selectedDate, today), isToday, canCreate: canCreateDate(selectedDate, today), diary, moments, activeGoals, error: '' }, () => this.measureOverflow());
      this.loadPhotos([diary, ...moments]);
    } catch (error) { this.setData({ error: error.message }); }
  },
  loadPhotos(entries) {
    const media = getApp().getMedia && getApp().getMedia();
    if (!media || this._loadingPhotos) return;
    const attachments = entries.filter(Boolean).flatMap(entry => entry.attachments || []).filter(item => !media.localPath(item.id, 'thumb') && !media.localPath(item.id, 'main'));
    if (!attachments.length) return;
    this._loadingPhotos = true;
    media.ensureDisplay(attachments, 'thumb').then(changed => { if (changed) this.refresh(); }).catch(() => {}).finally(() => { this._loadingPhotos = false; });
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
  onPreviousDay() { this.setData({ selectedDate: shiftDate(this.data.selectedDate, -1) }); this.refresh(); },
  onNextDay() { if (this.data.selectedDate < this.data.today) { this.setData({ selectedDate: shiftDate(this.data.selectedDate, 1) }); this.refresh(); } },
  onPickDate(event) { if (event.detail.value <= this.data.today) { this.setData({ selectedDate: event.detail.value }); this.refresh(); } },
  onToday() { this.setData({ selectedDate: this.data.today }); this.refresh(); },
  onWriteDiary() { openEditor('diary', this.data.selectedDate, this.data.diary && this.data.diary.id); },
  onWriteMoment() { openEditor('moment', this.data.selectedDate); },
  onOpenEntry(event) { openEditor('', '', event.currentTarget.dataset.id); },
  onOpenGoal(event) {
    const id = event.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: `/pages/goal-detail/goal-detail?id=${encodeURIComponent(id)}` });
  },
  onProfile() { wx.switchTab({ url: '/pages/profile/profile' }); }
});

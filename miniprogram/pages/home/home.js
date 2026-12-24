const { formatDate, shiftDate, dateParts, dateLabel } = require('../../lib/calendar');
const { presentEntry, openEditor, protectPage } = require('../../lib/presentation');

Page({
  data: { selectedDate: '', today: '', parts: {}, selectedLabel: '今天', isToday: true, diary: null, moments: [], error: '', cloudMode: false },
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
      const diary = presentEntry(day.diary, media);
      const moments = day.moments.slice().sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id)).map(entry => presentEntry(entry, media));
      this.setData({ today, selectedDate, parts: dateParts(selectedDate), selectedLabel: dateLabel(selectedDate, today), isToday: selectedDate === today, diary, moments, error: '' });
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
  onPreviousDay() { this.setData({ selectedDate: shiftDate(this.data.selectedDate, -1) }); this.refresh(); },
  onNextDay() { if (this.data.selectedDate < this.data.today) { this.setData({ selectedDate: shiftDate(this.data.selectedDate, 1) }); this.refresh(); } },
  onPickDate(event) { if (event.detail.value <= this.data.today) { this.setData({ selectedDate: event.detail.value }); this.refresh(); } },
  onToday() { this.setData({ selectedDate: this.data.today }); this.refresh(); },
  onWriteDiary() { openEditor('diary', this.data.selectedDate, this.data.diary && this.data.diary.id); },
  onWriteMoment() { openEditor('moment', this.data.selectedDate); },
  onOpenEntry(event) { openEditor('', '', event.currentTarget.dataset.id); },
  onProfile() { wx.switchTab({ url: '/pages/profile/profile' }); }
});

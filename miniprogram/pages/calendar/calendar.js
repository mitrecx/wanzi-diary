const { formatDate, dateParts, dateLabel, createMonthGrid, shiftMonth } = require('../../lib/calendar');
const { presentEntry, openEditor, protectPage } = require('../../lib/presentation');

Page({
  data: { month: '', monthLabel: '', today: '', selectedDate: '', selectedLabel: '', isToday: true, grid: [], weekdays: ['一', '二', '三', '四', '五', '六', '日'], diary: null, moments: [], recordedDays: 0, canNext: false, error: '' },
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
      this.setData({ today, month, monthLabel: `${year}年 ${monthNumber}月`, grid: createMonthGrid(month, today, summaries), recordedDays: summaries.length, selectedLabel: dateLabel(selectedDate, today), selectedLongLabel: dateParts(selectedDate).label, isToday: selectedDate === today, diary: presentEntry(day.diary), moments: moments.map(presentEntry), canNext: month < today.slice(0, 7), error: '' });
    } catch (error) { this.setData({ error: error.message }); }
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

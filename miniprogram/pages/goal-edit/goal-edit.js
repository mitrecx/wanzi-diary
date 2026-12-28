const { formatDate, shiftDate } = require('../../lib/calendar');
const { parseDayCount, deadlineFromDays, remainingDays } = require('../../lib/goal-store');
const { protectPage } = require('../../lib/presentation');

function dayCountFor(deadline, today) {
  const difference = remainingDays(deadline, today);
  return String(difference >= 1 && difference <= 3650 ? difference : 1);
}

Page({
  data: { id: '', title: '', mode: 'days', dateValue: '', days: '30', deadline: '', daysPreview: '', today: '', originalDeadline: '', titleLength: 0, canSave: false, saving: false, error: '', editing: false },
  onLoad(query = {}) {
    protectPage();
    const today = formatDate(new Date());
    try {
      if (query.id) {
        const id = decodeURIComponent(query.id);
        const goal = getApp().getGoalStore().getGoal(id);
        if (!goal) throw new Error('这个目标已不存在。');
        const days = dayCountFor(goal.deadline, today);
        if (goal.status !== 'active') {
          wx.setNavigationBarTitle({ title: '目标' });
          this.setData({ id, title: goal.title, mode: 'date', dateValue: goal.deadline, days, deadline: goal.deadline, daysPreview: `截止 ${goal.deadline}（剩余 ${days} 天）`, today, originalDeadline: goal.deadline, titleLength: Array.from(goal.title).length, editing: true, error: '已结束的目标不能修改。' });
          return;
        }
        wx.setNavigationBarTitle({ title: '编辑目标' });
        this.setData({ id, title: goal.title, mode: 'date', dateValue: goal.deadline, days, deadline: goal.deadline, daysPreview: `截止 ${goal.deadline}（剩余 ${days} 天）`, today, originalDeadline: goal.deadline, titleLength: Array.from(goal.title).length, canSave: true, editing: true });
      } else {
        const deadline = shiftDate(today, 30);
        wx.setNavigationBarTitle({ title: '新建目标' });
        this.setData({ mode: 'days', dateValue: deadline, days: '30', deadline, daysPreview: `截止 ${deadline}（剩余 30 天）`, today, originalDeadline: '', editing: false });
      }
    } catch (error) { this.setData({ error: error.message }); }
  },
  onShow() { protectPage(); },
  updateCanSave(title, deadline) {
    const clean = typeof title === 'string' ? title.trim() : '';
    const length = Array.from(clean).length;
    const deadlineOk = typeof deadline === 'string' && deadline.length === 10 && (deadline >= this.data.today || (this.data.editing && deadline === this.data.originalDeadline));
    this.setData({ titleLength: Array.from(typeof title === 'string' ? title : '').length, canSave: length >= 1 && length <= 40 && deadlineOk });
  },
  onTitleInput(event) {
    const title = event.detail.value;
    this.setData({ title, error: '' });
    this.updateCanSave(title, this.data.deadline);
  },
  onMode(event) {
    const mode = event.currentTarget.dataset.mode;
    if (!['date', 'days'].includes(mode) || mode === this.data.mode) return;
    if (mode === 'days') {
      const days = dayCountFor(this.data.dateValue || shiftDate(this.data.today, 30), this.data.today);
      const parsed = parseDayCount(days);
      const deadline = parsed !== null ? deadlineFromDays(parsed, this.data.today) : this.data.deadline;
      this.setData({ mode, days, deadline, daysPreview: `截止 ${deadline}（剩余 ${parsed} 天）`, error: '' });
      this.updateCanSave(this.data.title, deadline);
      return;
    }
    const parsed = parseDayCount(this.data.days);
    const dateValue = parsed !== null ? deadlineFromDays(parsed, this.data.today) : (this.data.dateValue || shiftDate(this.data.today, 30));
    this.setData({ mode: 'date', dateValue, deadline: dateValue, error: '' });
    this.updateCanSave(this.data.title, dateValue);
  },
  onDeadlineChange(event) {
    const dateValue = event.detail.value;
    this.setData({ dateValue, deadline: dateValue, error: '' });
    this.updateCanSave(this.data.title, dateValue);
  },
  onDaysInput(event) {
    const days = event.detail.value;
    const parsed = parseDayCount(days);
    const deadline = parsed !== null ? deadlineFromDays(parsed, this.data.today) : '';
    const daysPreview = parsed !== null ? `截止 ${deadline}（剩余 ${parsed} 天）` : '请输入 1 至 3650 的整数天数。';
    this.setData({ days, deadline, daysPreview, error: '' });
    this.updateCanSave(this.data.title, deadline);
  },
  onSave() {
    if (this.data.saving || !this.data.canSave) return;
    this.setData({ saving: true, error: '' });
    try {
      const store = getApp().getGoalStore();
      if (this.data.editing) {
        const goal = store.getGoal(this.data.id);
        if (!goal) throw new Error('这个目标已不存在。');
        store.updateGoal(goal.id, { title: this.data.title, deadline: this.data.deadline }, goal.revision);
      } else {
        store.createGoal({ title: this.data.title, deadline: this.data.deadline });
      }
      if (getApp().requestSync) getApp().requestSync();
      wx.navigateBack();
    } catch (error) { this.setData({ error: error.message, saving: false }); }
  },
  onCancel() { wx.navigateBack(); }
});

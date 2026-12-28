const { formatDate, isValidDate, shiftDate } = require('../../lib/calendar');
const { parseDayCount, deadlineFromDays, remainingDays, DAY_COUNT_LIMIT } = require('../../lib/goal-store');
const { protectPage } = require('../../lib/presentation');

function daysFor(deadline, today) {
  const difference = remainingDays(deadline, today);
  return difference >= 0 && difference <= DAY_COUNT_LIMIT ? String(difference) : '';
}

Page({
  data: { id: '', title: '', dateValue: '', days: '', maxDate: '', daysHint: '', daysInvalid: false, today: '', originalDeadline: '', titleLength: 0, canSave: false, saving: false, error: '', editing: false },
  onLoad(query = {}) {
    protectPage();
    const today = formatDate(new Date());
    const maxDate = shiftDate(today, DAY_COUNT_LIMIT);
    try {
      if (query.id) {
        const id = decodeURIComponent(query.id);
        const goal = getApp().getGoalStore().getGoal(id);
        if (!goal) throw new Error('这个目标已不存在。');
        const days = daysFor(goal.deadline, today);
        const daysHint = this.daysHintFor(goal.deadline, today, false);
        const ended = goal.status !== 'active';
        wx.setNavigationBarTitle({ title: ended ? '目标' : '编辑目标' });
        this.setData({ id, title: goal.title, dateValue: goal.deadline, days, maxDate, daysHint, daysInvalid: false, today, originalDeadline: goal.deadline, titleLength: Array.from(goal.title).length, editing: true, ...(ended ? { error: '已结束的目标不能修改。' } : {}) });
        if (!ended) this.updateCanSave(goal.title, goal.deadline, false);
      } else {
        const deadline = shiftDate(today, 30);
        wx.setNavigationBarTitle({ title: '新建目标' });
        this.setData({ dateValue: deadline, days: '30', maxDate, daysHint: '', daysInvalid: false, today, originalDeadline: '', editing: false });
        this.updateCanSave('', deadline, false);
      }
    } catch (error) { this.setData({ error: error.message }); }
  },
  onShow() { protectPage(); },
  daysHintFor(dateValue, today, daysInvalid) {
    if (daysInvalid) return `请输入 0 至 ${DAY_COUNT_LIMIT} 的整数天数。`;
    const difference = remainingDays(dateValue, today);
    if (difference < 0) return `已过期 ${Math.abs(difference)} 天，填写新的天数或选择新日期即可调整。`;
    if (difference > DAY_COUNT_LIMIT) return `距截止超过 ${DAY_COUNT_LIMIT} 天，填写新的天数或选择新日期即可调整。`;
    return '';
  },
  updateCanSave(title, dateValue, daysInvalid) {
    const clean = typeof title === 'string' ? title.trim() : '';
    const length = Array.from(clean).length;
    const dateOk = isValidDate(dateValue) && ((dateValue >= this.data.today && dateValue <= this.data.maxDate) || (this.data.editing && dateValue === this.data.originalDeadline));
    this.setData({ titleLength: Array.from(typeof title === 'string' ? title : '').length, canSave: length >= 1 && length <= 40 && dateOk && !daysInvalid });
  },
  onTitleInput(event) {
    const title = event.detail.value;
    this.setData({ title, error: '' });
    this.updateCanSave(title, this.data.dateValue, this.data.daysInvalid);
  },
  onDeadlineChange(event) {
    const dateValue = event.detail.value;
    if (!isValidDate(dateValue)) { this.setData({ error: '请选择有效的截止日期。' }); return; }
    const difference = remainingDays(dateValue, this.data.today);
    if (difference < 0 || difference > DAY_COUNT_LIMIT) {
      this.setData({ error: difference < 0 ? '截止日期不能早于今天。' : `截止日期最多选择今天之后 ${DAY_COUNT_LIMIT} 天。` });
      return;
    }
    const days = String(difference);
    this.setData({ dateValue, days, daysInvalid: false, daysHint: this.daysHintFor(dateValue, this.data.today, false), error: '' });
    this.updateCanSave(this.data.title, dateValue, false);
  },
  onDaysInput(event) {
    const days = event.detail.value;
    const parsed = parseDayCount(days);
    if (parsed === null) {
      this.setData({ days, daysInvalid: true, daysHint: this.daysHintFor(this.data.dateValue, this.data.today, true), error: '' });
      this.updateCanSave(this.data.title, this.data.dateValue, true);
      return;
    }
    const dateValue = deadlineFromDays(parsed, this.data.today);
    this.setData({ days, dateValue, daysInvalid: false, daysHint: '', error: '' });
    this.updateCanSave(this.data.title, dateValue, false);
  },
  onSave() {
    if (this.data.saving || !this.data.canSave) return;
    this.setData({ saving: true, error: '' });
    try {
      const store = getApp().getGoalStore();
      if (this.data.editing) {
        const goal = store.getGoal(this.data.id);
        if (!goal) throw new Error('这个目标已不存在。');
        store.updateGoal(goal.id, { title: this.data.title, deadline: this.data.dateValue }, goal.revision);
      } else {
        store.createGoal({ title: this.data.title, deadline: this.data.dateValue });
      }
      if (getApp().requestSync) getApp().requestSync();
      wx.navigateBack();
    } catch (error) { this.setData({ error: error.message, saving: false }); }
  },
  onCancel() { wx.navigateBack(); }
});

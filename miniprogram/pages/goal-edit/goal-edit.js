const { formatDate, shiftDate } = require('../../lib/calendar');
const { protectPage } = require('../../lib/presentation');

Page({
  data: { id: '', title: '', deadline: '', today: '', originalDeadline: '', titleLength: 0, canSave: false, saving: false, error: '', editing: false },
  onLoad(query = {}) {
    protectPage();
    const today = formatDate(new Date());
    try {
      if (query.id) {
        const id = decodeURIComponent(query.id);
        const goal = getApp().getGoalStore().getGoal(id);
        if (!goal) throw new Error('这个目标已不存在。');
        if (goal.status !== 'active') { wx.setNavigationBarTitle({ title: '目标' }); this.setData({ id, title: goal.title, deadline: goal.deadline, today, originalDeadline: goal.deadline, titleLength: Array.from(goal.title).length, editing: true, error: '已结束的目标不能修改。' }); return; }
        wx.setNavigationBarTitle({ title: '编辑目标' });
        this.setData({ id, title: goal.title, deadline: goal.deadline, today, originalDeadline: goal.deadline, titleLength: Array.from(goal.title).length, canSave: true, editing: true });
      } else {
        const deadline = shiftDate(today, 30);
        wx.setNavigationBarTitle({ title: '新建目标' });
        this.setData({ deadline, today, originalDeadline: '', editing: false });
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
  onDeadlineChange(event) {
    const deadline = event.detail.value;
    this.setData({ deadline, error: '' });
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

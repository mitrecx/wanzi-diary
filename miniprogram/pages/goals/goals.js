const { formatDate } = require('../../lib/calendar');
const { countdownLabel, statusLabel, endedLabel } = require('../../lib/goal-store');
const { protectPage } = require('../../lib/presentation');

Page({
  data: { today: '', activeGoals: [], endedGoals: [], error: '' },
  onShow() {
    protectPage();
    this.refresh();
    if (getApp().requestSync) getApp().requestSync();
  },
  refresh() {
    try {
      const today = formatDate(new Date());
      const store = getApp().getGoalStore();
      const decorate = goal => {
        const count = store.listReviews(goal.id).length;
        return { ...goal, countdown: countdownLabel(goal, today), overdue: goal.status === 'active' && goal.deadline < today, statusLabel: statusLabel(goal.status), endedLabel: endedLabel(goal), reviewLabel: count ? `${count} 条复盘` : '还没有复盘' };
      };
      const goals = store.listGoals();
      const activeGoals = goals.filter(goal => goal.status === 'active').sort((first, second) => first.deadline.localeCompare(second.deadline) || first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id)).map(decorate);
      const endedGoals = goals.filter(goal => goal.status !== 'active').sort((first, second) => (second.endedAt || '').localeCompare(first.endedAt || '') || second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id)).map(decorate);
      this.setData({ today, activeGoals, endedGoals, error: '' });
    } catch (error) { this.setData({ error: error.message }); }
  },
  onCreate() { wx.navigateTo({ url: '/pages/goal-edit/goal-edit' }); },
  onOpen(event) {
    const id = event.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: `/pages/goal-detail/goal-detail?id=${encodeURIComponent(id)}` });
  }
});

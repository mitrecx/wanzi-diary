const { formatDate } = require('../../lib/calendar');
const { countdownLabel, statusLabel, endedLabel, formatEndedTime, REVIEW_LIMIT } = require('../../lib/goal-store');
const { protectPage } = require('../../lib/presentation');

function lengthOf(value) { return Array.from(String(value || '')).length; }

Page({
  data: { today: '', goal: null, reviews: [], reviewTotal: 0, reviewDraft: '', reviewLength: 0, canSaveReview: false, editingReviewId: '', editDraft: '', editLength: 0, canSaveEdit: false, saving: false, error: '', notFound: false },
  onLoad(query = {}) {
    this._id = decodeURIComponent(query.id || '');
    wx.setNavigationBarTitle({ title: '目标' });
  },
  onShow() {
    protectPage();
    this.refresh();
    if (getApp().requestSync) getApp().requestSync();
  },
  refresh() {
    try {
      const today = formatDate(new Date());
      const store = getApp().getGoalStore();
      const goal = store.getGoal(this._id);
      if (!goal) { this.setData({ goal: null, reviews: [], notFound: true, error: '' }); return; }
      const reviews = store.listReviews(goal.id).map(review => ({ ...review, editing: review.id === this.data.editingReviewId }));
      const editingStillExists = reviews.some(review => review.editing);
      const decoratedGoal = { ...goal, countdown: countdownLabel(goal, today), statusLabel: statusLabel(goal.status), endedLabel: endedLabel(goal), createdLabel: formatEndedTime(goal.createdAt), overdue: goal.status === 'active' && goal.deadline < today, active: goal.status === 'active' };
      this.setData({
        today,
        notFound: false,
        goal: decoratedGoal,
        reviews,
        reviewTotal: reviews.length + 1 + (decoratedGoal.endedLabel ? 1 : 0),
        editingReviewId: editingStillExists ? this.data.editingReviewId : '',
        error: ''
      });
    } catch (error) { this.setData({ error: error.message }); }
  },
  onReviewInput(event) {
    const value = event.detail.value;
    this.setData({ reviewDraft: value, reviewLength: lengthOf(value), canSaveReview: Boolean(value.trim()) && lengthOf(value) <= REVIEW_LIMIT, error: '' });
  },
  onSaveReview() {
    if (this.data.saving) return;
    if (!this.data.canSaveReview) { this.setData({ error: '写一点复盘内容再保存。' }); return; }
    this.setData({ saving: true, error: '' });
    try {
      getApp().getGoalStore().createReview({ goalId: this._id, content: this.data.reviewDraft });
      this.setData({ reviewDraft: '', reviewLength: 0, canSaveReview: false, saving: false });
      this.refresh();
      if (getApp().requestSync) getApp().requestSync();
    } catch (error) { this.setData({ error: error.message, saving: false }); }
  },
  onStartEdit(event) {
    const id = event.currentTarget.dataset.id;
    const review = this.data.reviews.find(item => item.id === id);
    if (!review) return;
    this.setData({ editingReviewId: id, editDraft: review.content, editLength: lengthOf(review.content), canSaveEdit: true, error: '' });
  },
  onEditInput(event) {
    const value = event.detail.value;
    this.setData({ editDraft: value, editLength: lengthOf(value), canSaveEdit: Boolean(value.trim()) && lengthOf(value) <= REVIEW_LIMIT, error: '' });
  },
  onCancelEdit() { this.setData({ editingReviewId: '', editDraft: '', editLength: 0, canSaveEdit: false, error: '' }); this.refresh(); },
  onSaveEdit() {
    if (this.data.saving) return;
    if (!this.data.canSaveEdit) { this.setData({ error: '写一点复盘内容再保存。' }); return; }
    try {
      const store = getApp().getGoalStore();
      const existing = store.getReview(this.data.editingReviewId);
      if (!existing) throw new Error('这条复盘记录已不存在。');
      store.updateReview(existing.id, this.data.editDraft, existing.revision);
      this.setData({ editingReviewId: '', editDraft: '', editLength: 0, canSaveEdit: false, saving: false });
      this.refresh();
      if (getApp().requestSync) getApp().requestSync();
    } catch (error) { this.setData({ error: error.message }); }
  },
  onDeleteReview(event) {
    const id = event.currentTarget.dataset.id;
    const store = getApp().getGoalStore();
    let review;
    try { review = store.getReview(id); } catch (error) { this.setData({ error: error.message }); return; }
    if (!review) return;
    wx.showModal({ title: '删除这条复盘？', content: '删除会同步到其他设备，且不能恢复。', confirmText: '删除', confirmColor: '#9A4637', success: result => {
      if (!result.confirm) return;
      try {
        store.deleteReview(id, review.revision);
        this.refresh();
        if (getApp().requestSync) getApp().requestSync();
      } catch (error) { this.setData({ error: error.message }); }
    } });
  },
  onEditGoal() { wx.navigateTo({ url: `/pages/goal-edit/goal-edit?id=${encodeURIComponent(this._id)}` }); },
  onStatus(event) {
    const status = event.currentTarget.dataset.status;
    const store = getApp().getGoalStore();
    try {
      const goal = store.getGoal(this._id);
      if (!goal) throw new Error('这个目标已不存在。');
      store.setGoalStatus(goal.id, status, goal.revision);
      this.setData({ editingReviewId: '', editDraft: '' });
      this.refresh();
      if (getApp().requestSync) getApp().requestSync();
    } catch (error) { this.setData({ error: error.message }); }
  },
  onDeleteGoal() {
    const store = getApp().getGoalStore();
    let goal;
    try { goal = store.getGoal(this._id); } catch (error) { this.setData({ error: error.message }); return; }
    if (!goal) return;
    wx.showModal({ title: '删除这个目标？', content: '目标和它下面的全部复盘记录都会被删除，并同步到其他设备，不能恢复。', confirmText: '删除', confirmColor: '#9A4637', success: result => {
      if (!result.confirm) return;
      try {
        store.deleteGoal(goal.id, goal.revision);
        if (getApp().requestSync) getApp().requestSync();
        wx.navigateBack();
      } catch (error) { this.setData({ error: error.message }); }
    } });
  },
  onBack() { wx.navigateBack(); }
});

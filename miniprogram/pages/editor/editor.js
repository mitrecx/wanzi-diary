const { formatDate, dateParts, countWords } = require('../../lib/calendar');
const { LIMITS } = require('../../lib/diary-store');
const { MOOD_OPTIONS, protectPage } = require('../../lib/presentation');

Page({
  data: { type: 'diary', date: '', dateLabel: '', id: '', revision: 0, title: '', content: '', mood: '', placeholder: '', moods: MOOD_OPTIONS, wordCount: 0, characterCount: 0, limit: 10000, canSave: false, saving: false, error: '', draftStatus: '', draftRestored: false, keyboardOpen: false, viewportHeight: 640, ready: false, cloudMode: false },
  onLoad(query = {}) {
    this._store = getApp().getStore();
    this.setData({ cloudMode: Boolean(getApp().getSync && getApp().getSync().status().mode === 'cloud') });
    this._saved = false;
    this._loaded = false;
    this._baseHeight = wx.getWindowInfo ? wx.getWindowInfo().windowHeight : 640;
    try {
      let date = query.date || formatDate(new Date());
      let type = query.type === 'moment' ? 'moment' : 'diary';
      let entry = query.id ? this._store.getEntry(decodeURIComponent(query.id)) : null;
      if (query.id && !entry) throw new Error('这条记录已不存在，请返回后重新打开。');
      if (!entry && type === 'diary') entry = this._store.listDay(date).diary;
      if (entry) { date = entry.date; type = entry.type; }
      this._draftKey = entry ? entry.id : (type === 'diary' ? `diary:${date}` : `moment:new:${date}`);
      const original = entry || { title: '', content: '', mood: '', revision: 0, id: '' };
      this._snapshot = JSON.stringify({ title: original.title, content: original.content, mood: original.mood });
      const draft = this._store.getDraft(this._draftKey);
      const restored = draft && draft.revision === original.revision;
      const source = restored ? draft : original;
      this.setData({ type, date, dateLabel: dateParts(date).label, id: original.id, revision: original.revision, title: source.title, content: source.content, mood: source.mood, placeholder: type === 'diary' ? '今天发生了什么？\n从一件记得的小事开始写吧。' : '不必组织语言，\n记下此时此刻的想法。', wordCount: countWords(source.content), characterCount: Array.from(source.content).length, limit: LIMITS[type], canSave: Boolean(source.content.trim()), draftRestored: Boolean(restored), draftStatus: restored ? '已恢复上次未保存的草稿' : '', viewportHeight: this._baseHeight, ready: true });
      wx.setNavigationBarTitle({ title: type === 'diary' ? '这一日，写给自己' : '记下这一刻' });
      this._loaded = true;
      this._keyboardHandler = event => {
        const keyboardHeight = Math.max(0, event.height || 0);
        this.setData({ keyboardOpen: keyboardHeight > 0, viewportHeight: keyboardHeight ? Math.max(0, this._baseHeight - keyboardHeight) : this._baseHeight });
      };
      if (wx.onKeyboardHeightChange) wx.onKeyboardHeightChange(this._keyboardHandler);
      this._resizeHandler = event => { if (!this.data.keyboardOpen) { this._baseHeight = event.size.windowHeight; this.setData({ viewportHeight: this._baseHeight }); } };
      if (wx.onWindowResize) wx.onWindowResize(this._resizeHandler);
    } catch (error) { this.setData({ error: error.message }); }
  },
  onShow() { protectPage(); },
  onContentInput(event) {
    const content = event.detail.value;
    this.setData({ content, wordCount: countWords(content), characterCount: Array.from(content).length, canSave: Boolean(content.trim()) && Array.from(content).length <= this.data.limit, error: '' });
    this.queueDraft();
  },
  onTitleInput(event) { this.setData({ title: event.detail.value, error: '' }); this.queueDraft(); },
  onMood(event) { const mood = event.currentTarget.dataset.mood; this.setData({ mood: this.data.mood === mood ? '' : mood }); this.queueDraft(); },
  queueDraft() { clearTimeout(this._draftTimer); this._draftTimer = setTimeout(() => this.flushDraft(), 500); },
  inputData() { return { type: this.data.type, date: this.data.date, id: this.data.id, revision: this.data.revision, title: this.data.title, content: this.data.content, mood: this.data.mood }; },
  flushDraft() {
    clearTimeout(this._draftTimer);
    if (!this._loaded || this._saved) return;
    const current = JSON.stringify({ title: this.data.title.trim(), content: this.data.content, mood: this.data.mood });
    if (current === this._snapshot) return;
    try {
      this._store.saveDraft(this._draftKey, this.inputData());
      this.setData({ draftStatus: '草稿已保存在本机' });
      if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
    } catch (error) {
      this.setData({ draftStatus: '草稿未能保存，请不要关闭编辑页' });
      if (wx.enableAlertBeforeUnload) wx.enableAlertBeforeUnload({ message: '草稿还没有保存，请先保留编辑框中的文字。' });
    }
  },
  onSave() {
    if (!this._loaded || this._saved || this.data.saving) return;
    this.setData({ saving: true, error: '' });
    try {
      const saved = this._store.saveEntry(this.inputData());
      this._saved = true;
      clearTimeout(this._draftTimer);
      try { this._store.clearDraft(this._draftKey); } catch (error) {}
      this.setData({ id: saved.id, revision: saved.revision, saving: false, draftStatus: '已保存到本机' });
      if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
      wx.showToast({ title: this.data.cloudMode ? '已保存，待同步' : '已保存到本机', icon: 'success' });
      this.goBack();
    } catch (error) { this.setData({ error: error.message, saving: false }); if (wx.hideKeyboard) wx.hideKeyboard(); }
  },
  onDelete() {
    if (!this.data.id || this.data.saving) return;
    wx.showModal({ title: this.data.type === 'diary' ? '删除这篇日记？' : '删除这条片段？', content: this.data.cloudMode ? '本机删除后会在下次同步时删除对应云端记录。小程序内无法撤销，已导出的备份文件不受影响。' : '删除后无法在小程序内撤销。已导出的备份文件不受影响。', confirmText: '删除', confirmColor: '#9A4637', success: result => {
      if (!result.confirm) return;
      try {
        this._store.deleteEntry(this.data.id, this.data.revision);
        this._saved = true;
        clearTimeout(this._draftTimer);
        try { this._store.clearDraft(this._draftKey); } catch (error) {}
        if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
        wx.showToast({ title: '已删除', icon: 'success' });
        this.goBack();
      } catch (error) { this.setData({ error: error.message }); }
    } });
  },
  goBack() { if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 }); else wx.switchTab({ url: '/pages/home/home' }); },
  onHide() { this.flushDraft(); },
  onUnload() {
    this.flushDraft();
    clearTimeout(this._draftTimer);
    if (wx.offKeyboardHeightChange && this._keyboardHandler) wx.offKeyboardHeightChange(this._keyboardHandler);
    if (wx.offWindowResize && this._resizeHandler) wx.offWindowResize(this._resizeHandler);
  }
});

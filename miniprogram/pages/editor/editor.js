const { formatDate, dateParts, countWords } = require('../../lib/calendar');
const { LIMITS } = require('../../lib/diary-store');
const { MOOD_OPTIONS, protectPage } = require('../../lib/presentation');
const { isLocationWeatherEnabled } = require('../../lib/preferences');

Page({
  data: { type: 'diary', date: '', dateLabel: '', id: '', revision: 0, content: '', mood: '', place: '', weather: '', showLocation: false, autoLocation: false, placeholder: '', moods: MOOD_OPTIONS, wordCount: 0, characterCount: 0, limit: 10000, canSave: false, saving: false, dirty: false, error: '', keyboardOpen: false, viewportHeight: 640, ready: false, cloudMode: false },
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
      const original = entry || { content: '', mood: '', place: '', weather: '', revision: 0, id: '' };
      const place = original.place || '';
      const weather = original.weather || '';
      const isTodayDiary = type === 'diary' && date === formatDate(new Date());
      const autoLocation = isTodayDiary && isLocationWeatherEnabled();
      const showLocation = type === 'diary' && Boolean(place || weather);
      this._snapshot = JSON.stringify({ content: original.content, mood: original.mood, place: place.trim(), weather: weather.trim() });
      this.setData({ type, date, dateLabel: dateParts(date).label, id: original.id, revision: original.revision, content: original.content, mood: original.mood, place, weather, showLocation, autoLocation, placeholder: type === 'diary' ? '今天发生了什么？\n从一件记得的小事开始写吧。' : '不必组织语言，\n记下此时此刻的想法。', wordCount: countWords(original.content), characterCount: Array.from(original.content).length, limit: LIMITS[type], canSave: Boolean(original.content.trim()), dirty: false, viewportHeight: this._baseHeight, ready: true });
      wx.setNavigationBarTitle({ title: type === 'diary' ? '这一日，写给自己' : '记下这一刻' });
      this._loaded = true;
      if (autoLocation && !place && !weather) this.loadLocationWeather();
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
    this.updateDirty();
  },
  onMood(event) { const mood = event.currentTarget.dataset.mood; this.setData({ mood: this.data.mood === mood ? '' : mood }); this.updateDirty(); },
  onPlaceInput(event) { this.setData({ place: event.detail.value, error: '' }); this.updateDirty(); },
  onWeatherInput(event) { this.setData({ weather: event.detail.value, error: '' }); this.updateDirty(); },
  loadLocationWeather() {
    if (!this.data.autoLocation || !wx.getLocation) return;
    const app = getApp();
    const api = app.getServerApi && app.getServerApi();
    if (!api || !api.getWeather) return;
    wx.getLocation({ type: 'wgs84', timeout: 8000, success: location => {
      if (this._saved) return;
      api.getWeather(location.latitude, location.longitude).then(result => {
        if (this._saved) return;
        const place = this.data.place || (result && result.place) || '';
        const weather = this.data.weather || (result && result.weather) || '';
        if (!place && !weather) return;
        const changed = place !== this.data.place || weather !== this.data.weather;
        this.setData({ place, weather, showLocation: true });
        if (changed) this.updateDirty();
      }).catch(() => {});
    }, fail: () => {} });
  },
  inputData() { return { type: this.data.type, date: this.data.date, id: this.data.id, revision: this.data.revision, content: this.data.content, mood: this.data.mood, place: this.data.place, weather: this.data.weather }; },
  updateDirty() {
    if (!this._loaded || this._saved) return;
    const dirty = JSON.stringify({ content: this.data.content, mood: this.data.mood, place: this.data.place.trim(), weather: this.data.weather.trim() }) !== this._snapshot;
    if (dirty === this.data.dirty) return;
    this.setData({ dirty });
    if (dirty) {
      if (wx.enableAlertBeforeUnload) wx.enableAlertBeforeUnload({ message: '有未保存的修改，离开后会丢弃。请先点击保存，或再次返回丢弃。' });
    } else if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
  },
  onSave() {
    if (!this._loaded || this._saved || this.data.saving) return;
    this.setData({ saving: true, error: '' });
    try {
      const saved = this._store.saveEntry(this.inputData());
      this._saved = true;
      this._snapshot = JSON.stringify({ content: this.data.content, mood: this.data.mood, place: this.data.place.trim(), weather: this.data.weather.trim() });
      this.setData({ id: saved.id, revision: saved.revision, saving: false, dirty: false });
      if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
      wx.showToast({ title: '已保存', icon: 'success' });
      this.goBack();
    } catch (error) { this.setData({ error: error.message, saving: false }); if (wx.hideKeyboard) wx.hideKeyboard(); }
  },
  onDiscard() {
    if (!this.data.dirty || this.data.saving) return;
    wx.showModal({ title: '丢弃修改？', content: '未保存的文字将不会保留。', confirmText: '丢弃', confirmColor: '#9A4637', success: result => {
      if (!result.confirm) return;
      this._saved = true;
      if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
      this.goBack();
    } });
  },
  onDelete() {
    if (!this.data.id || this.data.saving) return;
    wx.showModal({ title: this.data.type === 'diary' ? '删除这篇日记？' : '删除这条片段？', content: this.data.cloudMode ? '本机删除后会在下次同步时删除对应云端记录。小程序内无法撤销，已导出的备份文件不受影响。' : '删除后无法在小程序内撤销。已导出的备份文件不受影响。', confirmText: '删除', confirmColor: '#9A4637', success: result => {
      if (!result.confirm) return;
      try {
        this._store.deleteEntry(this.data.id, this.data.revision);
        this._saved = true;
        if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
        wx.showToast({ title: '已删除', icon: 'success' });
        this.goBack();
      } catch (error) { this.setData({ error: error.message }); }
    } });
  },
  goBack() { if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 }); else wx.switchTab({ url: '/pages/home/home' }); },
  onUnload() {
    this._saved = true;
    if (wx.offKeyboardHeightChange && this._keyboardHandler) wx.offKeyboardHeightChange(this._keyboardHandler);
    if (wx.offWindowResize && this._resizeHandler) wx.offWindowResize(this._resizeHandler);
  }
});

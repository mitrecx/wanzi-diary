const { formatDate, dateParts, countWords } = require('../../lib/calendar');
const { LIMITS, ATTACHMENT_LIMIT } = require('../../lib/diary-store');
const { MOOD_OPTIONS, protectPage } = require('../../lib/presentation');
const { isLocationWeatherEnabled } = require('../../lib/preferences');

Page({
  data: { type: 'diary', date: '', dateLabel: '', id: '', revision: 0, content: '', mood: '', place: '', weather: '', attachments: [], photos: [], photoLimit: ATTACHMENT_LIMIT, showLocation: false, autoLocation: false, placeholder: '', moods: MOOD_OPTIONS, wordCount: 0, characterCount: 0, limit: 10000, canSave: false, saving: false, dirty: false, error: '', keyboardOpen: false, viewportHeight: 640, ready: false, cloudMode: false, showPrivacy: false, privacyContractName: '《用户隐私保护指引》' },
  onLoad(query = {}) {
    this._store = getApp().getStore();
    this._media = getApp().getMedia ? getApp().getMedia() : null;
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
      const original = entry || { content: '', mood: '', place: '', weather: '', attachments: [], revision: 0, id: '' };
      const attachments = Array.isArray(original.attachments) ? original.attachments : [];
      const place = original.place || '';
      const weather = original.weather || '';
      const isTodayDiary = type === 'diary' && date === formatDate(new Date());
      const autoLocation = isTodayDiary && isLocationWeatherEnabled();
      const showLocation = type === 'diary' && Boolean(place || weather);
      this._snapshot = JSON.stringify({ content: original.content, mood: original.mood, place: place.trim(), weather: weather.trim(), attachments });
      this.setData({ type, date, dateLabel: dateParts(date).label, id: original.id, revision: original.revision, content: original.content, mood: original.mood, place, weather, attachments, photos: this.photosOf(attachments), showLocation, autoLocation, placeholder: type === 'diary' ? '今天发生了什么？\n从一件记得的小事开始写吧。' : '不必组织语言，\n记下此时此刻的想法。', wordCount: countWords(original.content), characterCount: Array.from(original.content).length, limit: LIMITS[type], canSave: this.canSave(original.content, attachments, LIMITS[type]), dirty: false, viewportHeight: this._baseHeight, ready: true });
      if (attachments.length) this.loadPhotoDisplay();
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
  photosOf(attachments) {
    return (attachments || []).map(item => ({ ...item, src: this._media ? this._media.localPath(item.id, 'thumb') || this._media.localPath(item.id, 'main') : '' }));
  },
  canSave(content, attachments, limit = this.data.limit) {
    const text = typeof content === 'string' ? content.trim() : '';
    return (Boolean(text) || Boolean(attachments && attachments.length)) && Array.from(content || '').length <= limit;
  },
  refreshPhotos() {
    const photos = this.photosOf(this.data.attachments);
    this.setData({ photos, canSave: this.canSave(this.data.content, this.data.attachments) });
  },
  loadPhotoDisplay() {
    if (!this._media || !this.data.attachments.length) return;
    this._media.ensureDisplay(this.data.attachments, 'thumb').then(changed => { if (changed && !this._saved) this.refreshPhotos(); }).catch(() => {});
  },
  onContentInput(event) {
    const content = event.detail.value;
    this.setData({ content, wordCount: countWords(content), characterCount: Array.from(content).length, canSave: this.canSave(content, this.data.attachments), error: '' });
    this.updateDirty();
  },
  onChoosePhoto() {
    if (this.data.saving || this._pickingPhoto) return;
    if (this.data.attachments.length >= ATTACHMENT_LIMIT) { this.setData({ error: '每篇记录最多添加 9 张图片。' }); return; }
    if (wx.getPrivacySetting) {
      wx.getPrivacySetting({ success: setting => {
        if (setting.needAuthorization) this.setData({ showPrivacy: true, privacyContractName: setting.privacyContractName || '《用户隐私保护指引》', error: '' });
        else this.pickPhoto();
      }, fail: () => this.pickPhoto() });
    } else this.pickPhoto();
  },
  onPrivacyAgreed() {
    if (!this.data.showPrivacy) return;
    this.setData({ showPrivacy: false });
    this.pickPhoto();
  },
  onCancelPrivacy() { this.setData({ showPrivacy: false }); },
  onPrivacyTouch() {},
  onPrivacyContract() {
    if (wx.openPrivacyContract) wx.openPrivacyContract({ fail: () => this.setData({ error: '暂时无法打开隐私指引，请稍后再试。' }) });
  },
  pickPhoto() {
    if (this.data.saving || this._pickingPhoto) return;
    const remaining = ATTACHMENT_LIMIT - this.data.attachments.length;
    if (remaining <= 0) { this.setData({ error: '每篇记录最多添加 9 张图片。' }); return; }
    if (!wx.chooseMedia) { this.setData({ error: '当前微信版本不支持选择图片，请升级微信后重试。' }); return; }
    this._pickingPhoto = true;
    wx.chooseMedia({
      count: remaining, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed'],
      success: async result => {
        const files = (result && result.tempFiles) || [];
        try {
          for (const file of files) {
            if (this.data.attachments.length >= ATTACHMENT_LIMIT) break;
            if (!this._media) throw new Error('图片存储尚未准备好。');
            const attachment = await this._media.addFromTemp(file, ATTACHMENT_LIMIT - this.data.attachments.length);
            this.setData({ attachments: [...this.data.attachments, attachment], error: '' });
          }
          this.refreshPhotos();
          this.updateDirty();
        } catch (error) {
          this.setData({ error: error.message || '图片读取失败，请重新选择。' });
          this.refreshPhotos();
          this.updateDirty();
        } finally { this._pickingPhoto = false; }
      },
      fail: failure => {
        this._pickingPhoto = false;
        if (!String(failure && failure.errMsg || '').includes('cancel')) this.setData({ error: '暂时无法选择图片，请检查相机或相册权限后重试。' });
      }
    });
  },
  onRemovePhoto(event) {
    if (this.data.saving) return;
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.data.attachments.length) return;
    const attachments = this.data.attachments.filter((item, position) => position !== index);
    this.setData({ attachments, error: '' });
    this.refreshPhotos();
    this.updateDirty();
  },
  async onPreviewPhoto(event) {
    const id = event.currentTarget.dataset.id;
    if (!this._media || !id) return;
    const attachment = this.data.attachments.find(item => item.id === id);
    if (!attachment) return;
    try {
      await this._media.ensureDisplay([attachment], 'main');
      this.refreshPhotos();
      const urls = this.data.attachments.map(item => this._media.localPath(item.id, 'main')).filter(Boolean);
      const current = this._media.localPath(id, 'main');
      if (urls.length && current && wx.previewImage) wx.previewImage({ urls, current });
    } catch (error) { this.setData({ error: '图片暂时无法预览，请稍后重试。' }); }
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
  inputData() { return { type: this.data.type, date: this.data.date, id: this.data.id, revision: this.data.revision, content: this.data.content, mood: this.data.mood, place: this.data.place, weather: this.data.weather, attachments: this.data.attachments }; },
  updateDirty() {
    if (!this._loaded || this._saved) return;
    const dirty = JSON.stringify({ content: this.data.content, mood: this.data.mood, place: this.data.place.trim(), weather: this.data.weather.trim(), attachments: this.data.attachments }) !== this._snapshot;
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
      this._snapshot = JSON.stringify({ content: this.data.content, mood: this.data.mood, place: this.data.place.trim(), weather: this.data.weather.trim(), attachments: this.data.attachments });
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

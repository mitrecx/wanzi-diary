const { formatDate } = require('../../lib/calendar');
const { exportArchive, importArchive } = require('../../lib/backup');
const { protectPage } = require('../../lib/presentation');
const { isLocationWeatherEnabled, setLocationWeatherEnabled } = require('../../lib/preferences');
const version = require('../../version');

Page({
  data: { tab: 'storage', locationWeatherEnabled: false, locationWeatherWorking: false, stats: { diaryCount: 0, momentCount: 0, dayCount: 0, wordCount: 0, streakDays: 0 }, wordLabel: '0', capacity: null, working: false, error: '', version, cloudMode: true, syncLabel: '正在准备连接云端', showPrivacy: false, privacyContractName: '《用户隐私保护指引》' },
  onShow() { protectPage(); this.setData({ locationWeatherEnabled: isLocationWeatherEnabled() }); this.refresh(); if (getApp().requestSync) getApp().requestSync(); },
  refresh() {
    try {
      const store = getApp().getStore();
      const stats = store.getStats();
      const sync = getApp().getSync && getApp().getSync().status();
      const syncLabel = !sync || sync.mode === 'local' ? '仅本地保存' : sync.syncing ? '正在保存到云端' : sync.error ? '云端保存待重试' : sync.conflicts ? `${sync.conflicts} 条记录需处理版本` : sync.pending ? `${sync.pending} 条记录待存入云端` : sync.lastSyncedAt ? '已保存到云端' : '正在准备连接云端';
      this.setData({ stats, wordLabel: stats.wordCount.toLocaleString(), capacity: store.getCapacity(), cloudMode: Boolean(sync && sync.mode === 'cloud'), syncLabel, error: '' });
    } catch (error) { this.setData({ error: error.message }); }
  },
  onTab(event) { const tab = event.currentTarget.dataset.tab; if (['storage', 'mcp', 'more'].includes(tab)) this.setData({ tab }); },
  onToggleLocationWeather(event) {
    const enable = Boolean(event.detail.value);
    if (!enable) {
      setLocationWeatherEnabled(false);
      this.setData({ locationWeatherEnabled: false, error: '' });
      return;
    }
    if (!wx.getLocation) { this.setData({ locationWeatherEnabled: false, error: '当前环境不支持定位。' }); return; }
    this.setData({ locationWeatherWorking: true, error: '' });
    wx.getLocation({ type: 'wgs84', timeout: 8000, success: () => {
      setLocationWeatherEnabled(true);
      this.setData({ locationWeatherEnabled: true, locationWeatherWorking: false });
      wx.showToast({ title: '已开启', icon: 'success' });
    }, fail: () => {
      setLocationWeatherEnabled(false);
      this.setData({ locationWeatherEnabled: false, locationWeatherWorking: false, error: '未获得定位权限，无法开启。' });
    } });
  },
  onCalendar() { wx.switchTab({ url: '/pages/calendar/calendar' }); },
  onStorage() { wx.navigateTo({ url: '/pages/storage/storage' }); },
  onWebLogin() { wx.navigateTo({ url: '/pages/web-login/web-login' }); },
  onMcp() { wx.navigateTo({ url: '/pages/mcp/mcp' }); },
  onExport() {
    if (this.data.working) return;
    wx.showModal({ title: '导出记录', content: '备份压缩包包含当前全部日记、此刻动态、目标、复盘和图片的明文。生成后，请保存到自己的文件传输助手或妥善保管的位置。', confirmText: '生成备份', confirmColor: '#214F43', success: result => {
      if (!result.confirm) return;
      this.setData({ working: true, error: '' });
      (async () => {
        try {
          const app = getApp();
          const bytes = await exportArchive(app.getStore(), app.getMedia(), app.getGoalStore ? app.getGoalStore() : null);
          const stamp = new Date();
          const filename = `一万字日记备份-${formatDate(stamp)}-${stamp.getTime()}.zip`;
          const filePath = `${wx.env.USER_DATA_PATH}/${filename}`;
          wx.getFileSystemManager().writeFileSync(filePath, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
          if (!wx.shareFileMessage) throw new Error('请在微信手机端使用导出备份。');
          wx.shareFileMessage({ filePath, fileName: filename, fail: error => {
            if (!String(error.errMsg || '').includes('cancel')) this.setData({ error: '未能打开备份文件，请在微信手机端重试导出。' });
          }, complete: () => this.setData({ working: false }) });
        } catch (error) { this.setData({ error: error.message || '备份文件生成失败，请检查本机空间后重试。', working: false }); }
      })();
    } });
  },
  onImport() {
    if (this.data.working) return;
    if (wx.getPrivacySetting) {
      wx.getPrivacySetting({ success: setting => {
        if (setting.needAuthorization) this.setData({ showPrivacy: true, privacyContractName: setting.privacyContractName || '《用户隐私保护指引》', error: '' });
        else this.chooseBackupFile();
      }, fail: () => this.setData({ error: '暂时无法确认文件读取授权，请稍后重试。' }) });
    } else this.chooseBackupFile();
  },
  onPrivacyAgreed() {
    if (!this.data.showPrivacy) return;
    this.setData({ showPrivacy: false });
    this.chooseBackupFile();
  },
  onCancelPrivacy() { this.setData({ showPrivacy: false }); },
  onPrivacyTouch() {},
  onPrivacyContract() {
    if (wx.openPrivacyContract) wx.openPrivacyContract({ fail: () => this.setData({ error: '暂时无法打开隐私指引，请稍后再试。' }) });
  },
  chooseBackupFile() {
    if (this.data.working) return;
    if (!wx.chooseMessageFile) { this.setData({ error: '请在微信手机端选择备份文件。' }); return; }
    wx.chooseMessageFile({ count: 1, type: 'file', extension: ['zip', 'json'], success: result => {
      const file = result.tempFiles && result.tempFiles[0];
      if (!file || file.size > 300 * 1024 * 1024) { this.setData({ error: '请选择小于 300 MB 的一万字日记备份文件。' }); return; }
      let data;
      try { data = wx.getFileSystemManager().readFileSync(file.path); }
      catch (error) { this.setData({ error: '文件没有读取成功，请重新选择。' }); return; }
      wx.showModal({ title: '恢复备份中的记录？', content: '只恢复本机缺少的日记、此刻动态、目标、复盘和图片，已有内容不会被覆盖。若已开启云端同步，恢复后的内容也会同步到云端。请仅使用自己的备份。', confirmText: '恢复记录', confirmColor: '#214F43', success: answer => {
        if (!answer.confirm) return;
        this.setData({ working: true, error: '' });
        try {
          const app = getApp();
          const summary = importArchive(data, app.getStore(), app.getMedia(), app.getGoalStore ? app.getGoalStore() : null);
          this.refresh();
          wx.showModal({ title: '恢复完成', content: `恢复了 ${summary.imported} 条内容，跳过 ${summary.skipped} 条已有内容。`, showCancel: false, confirmColor: '#214F43' });
        } catch (error) { this.setData({ error: error.message }); }
        this.setData({ working: false });
      } });
    }, fail: error => { if (!String(error.errMsg || '').includes('cancel')) this.setData({ error: '未能选择文件，请在微信手机端重试。' }); } });
  }
});

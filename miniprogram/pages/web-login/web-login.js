const { protectPage } = require('../../lib/presentation');

function loginRequestId(value) {
  const match = /^https:\/\/jo\.mitrecx\.top\/wanzi-login\/([a-f0-9]{32})$/.exec(String(value || ''));
  return match ? match[1] : '';
}

Page({
  data: { loading: false, working: false, origin: '', error: '', state: 'scan' },
  onLoad(options) {
    protectPage();
    let id = '';
    try { id = decodeURIComponent(options.scene || options.id || ''); } catch (error) {}
    if (/^[a-f0-9]{32}$/.test(id)) this.loadRequest(id);
  },
  onScan() {
    if (this.data.loading || this.data.working) return;
    this.setData({ working: true, error: '' });
    wx.scanCode({ onlyFromCamera: true, scanType: ['qrCode'], success: result => {
      const id = loginRequestId(result.result);
      if (!id) { this.setData({ working: false, error: '这不是一万字日记网页上的电脑登录二维码，请回到网页重新生成。' }); return; }
      this.loadRequest(id);
    }, fail: error => {
      const cancelled = String(error && error.errMsg || '').includes('cancel');
      this.setData({ working: false, error: cancelled ? '' : '二维码没有识别成功，请对准电脑页面后重试。' });
    } });
  },
  loadRequest(id) {
    this._requestId = id;
    this.setData({ loading: true, working: false, error: '', state: 'waiting', origin: '' });
    getApp().getServerApi().scanWebLogin(id).then(result => {
      this._expiresAt = Date.parse(result.expiresAt);
      this.setData({ loading: false, origin: result.origin });
    }).catch(error => this.setData({ loading: false, error: error.message || '登录请求无法读取，请重新扫码。' }));
  },
  onConfirm() { this.decide(true); },
  onCancel() { this.decide(false); },
  decide(confirm) {
    if (this.data.loading || this.data.working || this.data.error || this.data.state !== 'waiting') return;
    if (Date.now() >= this._expiresAt) { this.setData({ error: '电脑登录请求已过期，请在电脑刷新后重新扫码。' }); return; }
    this.setData({ working: true });
    getApp().getServerApi().decideWebLogin(this._requestId, confirm).then(() => this.setData({ working: false, state: confirm ? 'confirmed' : 'cancelled' })).catch(error => this.setData({ working: false, error: error.message || '操作没有完成，请重新扫码。' }));
  },
  onHome() { wx.switchTab({ url: '/pages/home/home' }); }
});

module.exports = { loginRequestId };

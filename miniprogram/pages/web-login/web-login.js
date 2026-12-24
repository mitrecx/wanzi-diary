const { protectPage } = require('../../lib/presentation');

Page({
  data: { loading: true, working: false, origin: '', error: '', state: 'waiting' },
  onLoad(options) {
    protectPage();
    let id = '';
    try { id = decodeURIComponent(options.scene || options.id || ''); } catch (error) {}
    if (!/^[a-f0-9]{32}$/.test(id)) { this.setData({ loading: false, error: '电脑登录请求不正确，请在电脑刷新小程序码后重新扫码。' }); return; }
    this._requestId = id;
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

const { protectPage } = require('../../lib/presentation');

function presentConnection(connection) {
  if (!connection.expiresAt) return { id: connection.id, name: connection.name, expiresLabel: '永久有效' };
  const expires = new Date(connection.expiresAt);
  return { id: connection.id, name: connection.name, expiresLabel: `${expires.getFullYear()}/${String(expires.getMonth() + 1).padStart(2, '0')}/${String(expires.getDate()).padStart(2, '0')} 到期` };
}

Page({
  data: { configured: false, url: '', connections: [], connectionName: '', canCreate: false, hasSecret: false, cloudMode: true, loading: false, working: false, error: '' },
  onShow() {
    protectPage();
    this._visible = true;
    this._epoch = (this._epoch || 0) + 1;
    this._api = getApp().getServerApi();
    this.setData({ cloudMode: getApp().getSync().status().mode === 'cloud', working: false });
    return this.refresh();
  },
  async refresh() {
    const epoch = this._epoch;
    this.setData({ loading: true, error: '' });
    try {
      const result = await this._api.listMcpConnections();
      if (epoch !== this._epoch || !this._visible) return;
      this.setData({ configured: result.configured, url: result.url, connections: result.connections.map(presentConnection) });
    } catch (error) { if (epoch === this._epoch && this._visible) this.setData({ error: error.message }); }
    finally { if (epoch === this._epoch && this._visible) this.setData({ loading: false }); }
  },
  onNameInput(event) {
    const connectionName = event.detail.value;
    this.setData({ connectionName, canCreate: Boolean(connectionName.trim()), error: '' });
  },
  onCreate() {
    if (this.data.working || this.data.loading || !this.data.configured) return;
    const name = this.data.connectionName.trim();
    if (!name) { this.setData({ error: '请先给连接起一个名字。' }); return; }
    wx.showModal({ title: '创建智能体连接？', content: '持有连接配置的智能体可读取你存入云端的全部日记和 Moments，不能修改或删除。配置包含专用密钥，请妥善保管，你可以随时撤销连接。', confirmText: '创建连接', confirmColor: '#214F43', success: async result => {
      if (!result.confirm) return;
      const epoch = this._epoch;
      this.setData({ working: true, error: '' });
      try {
        const created = await this._api.createMcpConnection(name);
        if (epoch !== this._epoch || !this._visible) { await this._api.revokeMcpConnection(created.connection.id); return; }
        this._pendingConnection = created;
        this.setData({ hasSecret: true, connectionName: '', canCreate: false, connections: [presentConnection(created.connection), ...this.data.connections] });
      } catch (error) { if (epoch === this._epoch && this._visible) this.setData({ error: error.message }); }
      finally { if (epoch === this._epoch && this._visible) this.setData({ working: false }); }
    } });
  },
  copy(value) {
    wx.setClipboardData({ data: value, success: () => wx.showToast({ title: '已复制', icon: 'success' }), fail: () => this.setData({ error: '复制没有完成，请重试。' }) });
  },
  onCopyAddress() { if (this.data.url) this.copy(this.data.url); },
  onCopyConfig() {
    const pending = this._pendingConnection;
    if (!pending) { this.setData({ error: '密钥只在创建后提供一次，请新建连接后复制配置。' }); return; }
    this.copy(JSON.stringify({ mcpServers: { 'wanzi-diary': { url: pending.url, headers: { Authorization: `Bearer ${pending.token}` } } } }, null, 2));
  },
  onCopyKey() { if (this._pendingConnection) this.copy(this._pendingConnection.token); },
  onRevoke(event) {
    if (this.data.working) return;
    const id = event.currentTarget.dataset.id;
    wx.showModal({ title: '撤销这个连接？', content: '对应智能体将不能继续读取云端记录。已经由外部智能体获取的内容不会随之删除，你的日记和片段也不会删除。', confirmText: '撤销连接', confirmColor: '#9A4637', success: async result => {
      if (!result.confirm) return;
      const epoch = this._epoch;
      this.setData({ working: true, error: '' });
      try {
        await this._api.revokeMcpConnection(id);
        if (epoch !== this._epoch || !this._visible) return;
        if (this._pendingConnection && this._pendingConnection.connection.id === id) this._pendingConnection = null;
        this.setData({ connections: this.data.connections.filter(connection => connection.id !== id), hasSecret: Boolean(this._pendingConnection) });
      } catch (error) { if (epoch === this._epoch && this._visible) this.setData({ error: error.message }); }
      finally { if (epoch === this._epoch && this._visible) this.setData({ working: false }); }
    } });
  },
  onStorage() { wx.navigateTo({ url: '/pages/storage/storage' }); },
  onHide() { this._visible = false; this._epoch = (this._epoch || 0) + 1; this._pendingConnection = null; this.setData({ hasSecret: false }); },
  onUnload() { this.onHide(); }
});

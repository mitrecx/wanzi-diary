const { protectPage } = require('../../lib/presentation');
const { statusLabel } = require('../../lib/goal-store');

Page({
  data: { mode: 'cloud', syncing: false, pending: 0, conflicts: [], lastSyncedLabel: '', hasSynced: false, syncLabel: '正在准备连接云端', error: '', working: false },
  onShow() {
    protectPage();
    this._sync = getApp().getSync();
    if (this._unsubscribe) this._unsubscribe();
    this._unsubscribe = this._sync.subscribe(() => this.refresh());
    this.refresh();
  },
  refresh() {
    try {
      const service = this._sync || getApp().getSync();
      const status = service.status();
      const stamp = status.lastSyncedAt ? new Date(status.lastSyncedAt) : null;
      const syncLabel = status.syncing ? '正在保存到云端…' : status.conflicts ? '有版本需要你选择' : status.error ? '云端保存尚未完成' : status.pending ? `${status.pending} 条记录等待存入云端` : status.lastSyncedAt ? '已保存到云端' : '正在准备连接云端';
      this.setData({ mode: status.mode, syncing: status.syncing, pending: status.pending, conflicts: this.decorateConflicts(service.conflicts()), error: status.error, hasSynced: Boolean(status.lastSyncedAt), syncLabel, lastSyncedLabel: stamp ? `${stamp.getFullYear()}/${stamp.getMonth() + 1}/${stamp.getDate()} ${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}` : '' });
    } catch (error) { this.setData({ error: error.message }); }
  },
  decorateConflicts(list) {
    return (list || []).map(item => {
      if (item.kind === 'goal') {
        const local = item.local;
        const remote = item.remote;
        return { ...item, heading: '目标', localText: local ? `${local.title}\n截止 ${local.deadline} · ${statusLabel(local.status)}` : '本机已删除', remoteText: remote.deleted ? '云端已删除' : `${remote.goal.title}\n截止 ${remote.goal.deadline} · ${statusLabel(remote.goal.status)}` };
      }
      if (item.kind === 'review') {
        const local = item.local;
        const remote = item.remote;
        return { ...item, heading: `复盘记录${local && local.date ? ' · ' + local.date : remote.review && remote.review.date ? ' · ' + remote.review.date : ''}`, localText: local ? `${local.date}\n${local.content}` : '本机已删除', remoteText: remote.deleted ? '云端已删除' : `${remote.review.date}\n${remote.review.content}` };
      }
      const local = item.local;
      const remote = item.remote;
      return {
        ...item,
        heading: local ? local.date : remote.entry ? remote.entry.date : '已删除的记录',
        localText: local ? (local.title ? local.title + '\n\n' : '') + local.content : '本机已删除',
        remoteText: remote.deleted ? '云端已删除' : (remote.entry.title ? remote.entry.title + '\n\n' : '') + remote.entry.content,
      };
    });
  },
  onEnable() {
    if (this.data.working || this.data.syncing || this.data.mode === 'cloud') return;
    wx.showModal({ title: '改为云端保存？', content: '会将本机已有及以后保存的正式日记、此刻动态、目标和复盘存入云端，并取回当前微信账号的云端记录。本机保留缓存。记录不向其他用户开放；项目管理员具备读取正文的权限。', confirmText: '使用云端', confirmColor: '#214F43', success: async result => {
      if (!result.confirm) return;
      this.setData({ working: true, error: '' });
      try { await this._sync.enable(); this.refresh(); }
      catch (error) { this.setData({ error: error.message }); }
      finally { this.setData({ working: false }); }
    } });
  },
  onDisable() {
    if (this.data.working || this.data.mode === 'local') return;
    wx.showModal({ title: '改为仅本地保存？', content: '停止后续云端保存，本机记录和已有云端副本都会保留。其他设备的修改不会再自动取回，新保存的内容也不会提供给 MCP。改回云端时会合并两边的改动。', confirmText: '仅存本地', confirmColor: '#214F43', success: result => {
      if (!result.confirm) return;
      try { this._sync.disable(); this.refresh(); }
      catch (error) { this.setData({ error: error.message }); }
    } });
  },
  onResolve(event) {
    if (this.data.syncing || this.data.working) return;
    const { id, choice, revision } = event.currentTarget.dataset;
    wx.showModal({ title: choice === 'local' ? '保留本机版本？' : '使用云端版本？', content: choice === 'local' ? '本机显示的内容将作为最新版本替换云端内容。如果本机已删除，则同步删除。此操作会替换另一版本，请先核对两份完整内容。' : '将以这里显示的云端版本替换本机这条记录，云端已删除时本机也会删除。请先核对内容；需要保留本机版本时可先导出本机备份。', confirmText: '确认选择', confirmColor: '#214F43', success: async result => {
      if (!result.confirm) return;
      this.setData({ working: true, error: '' });
      try { await this._sync.resolveConflict(id, choice, Number(revision)); this.refresh(); }
      catch (error) { this.setData({ error: error.message }); }
      finally { this.setData({ working: false }); }
    } });
  },
  onHide() { if (this._unsubscribe) { this._unsubscribe(); this._unsubscribe = null; } },
  onUnload() { this.onHide(); }
});

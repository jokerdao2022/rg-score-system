const api = require('./utils/api');

const ENV = 'prod-d7gv76jlh3b2e3a04';
const SERVICE = 'express-qyu8';

App({
  globalData: {
    env: ENV,
    service: SERVICE
  },

  onLaunch() {
    if (!wx.cloud) {
      console.error('基础库版本过低，请使用 2.16.1 及以上');
      return;
    }
    try {
      wx.cloud.init({ env: ENV, traceUser: true });
    } catch (e) {
      console.warn('cloud.init 失败，改用 callContainer 直连', e);
    }

    wx.onNetworkStatusChange(function (res) {
      const token = wx.getStorageSync('rg_token');
      if (!token) return;
      api.post('/api/m/presence', {
        kind: res.isConnected ? 'online' : 'offline',
        at: Date.now()
      }, token).catch(function () {});
    });
  },

  onHide() {
    const token = wx.getStorageSync('rg_token');
    const ctx = wx.getStorageSync('rg_presence_ctx');
    if (!token || !ctx || !ctx.on) return;
    wx.setStorageSync('rg_leave_at', Date.now());
    api.post('/api/m/presence', {
      kind: 'leave',
      at: Date.now(),
      stage: ctx.stage || ''
    }, token).catch(function () {});
  },

  onShow() {
    const token = wx.getStorageSync('rg_token');
    const ctx = wx.getStorageSync('rg_presence_ctx');
    if (!token || !ctx || !ctx.on) return;
    const leftAt = wx.getStorageSync('rg_leave_at') || 0;
    if (!leftAt) return;
    const dur = Date.now() - leftAt;
    wx.removeStorageSync('rg_leave_at');
    api.post('/api/m/presence', {
      kind: 'return',
      at: Date.now(),
      durationMs: dur,
      stage: ctx.stage || ''
    }, token).catch(function () {});
  }
});

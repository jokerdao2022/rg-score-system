const api = require('../../utils/api');

Page({
  data: {
    loading: true,
    ov: null,
    error: '',
    locking: false,
    dGroups: ['DA', 'DC', 'DB'],
    aeGroups: ['A', 'E'],
    penTimeout: 0,
    penOut: 0,
    savingPen: false
  },

  onLoad() {
    this.load();
  },

  onShow() {
    var that = this;
    this.stop();
    this.timer = setInterval(function () { that.load(true); }, 5000);
  },

  onHide() {
    this.stop();
  },

  onUnload() {
    this.stop();
  },

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  load(silent) {
    var that = this;
    var token = wx.getStorageSync('rg_token');
    if (!token) {
      wx.redirectTo({ url: '/pages/login/login' });
      return;
    }
    if (!silent) this.setData({ loading: true });
    api.get('/api/m/overview', token).then(function (res) {
      var patch = { loading: false, ov: res, error: '' };
      if (res.penalty) {
        patch.penTimeout = Number(res.penalty.timeout) || 0;
        patch.penOut = Number(res.penalty.outOfBounds) || 0;
      }
      if (res.readiness && res.readiness.blocking) {
        patch.blockText = res.readiness.blocking.map(function (b) { return b.label; }).join(' · ');
      }
      that.setData(patch);
    }).catch(function (e) {
      if (!silent) that.setData({ loading: false, error: e.message });
    });
  },

  stepPen(e) {
    var which = e.currentTarget.dataset.w;
    var dir = Number(e.currentTarget.dataset.d);
    var key = which === 'timeout' ? 'penTimeout' : 'penOut';
    var v = Math.max(0, (this.data[key] || 0) + dir * 5);
    var patch = {};
    patch[key] = v;
    this.setData(patch);
  },

  savePenalty() {
    if (this.data.savingPen) return;
    var that = this;
    this.setData({ savingPen: true });
    var token = wx.getStorageSync('rg_token');
    api.post('/api/m/penalty', {
      timeout: this.data.penTimeout,
      outOfBounds: this.data.penOut
    }, token).then(function () {
      that.setData({ savingPen: false });
      wx.showToast({ title: '罚分已记录', icon: 'success' });
      that.load(true);
    }).catch(function (e) {
      that.setData({ savingPen: false });
      wx.showToast({ title: e.message, icon: 'none', duration: 2500 });
    });
  },

  unlock() {
    var that = this;
    wx.showModal({
      title: '解除锁定',
      content: '解锁后各席位可以继续改分，操作会留痕',
      confirmText: '解锁',
      success: function (r) {
        if (!r.confirm) return;
        var token = wx.getStorageSync('rg_token');
        api.post('/api/m/unlock', {}, token).then(function () {
          wx.showToast({ title: '已解锁', icon: 'success' });
          that.load(true);
        }).catch(function (e) {
          wx.showToast({ title: e.message, icon: 'none' });
        });
      }
    });
  },

  lock() {
    var that = this;
    wx.showModal({
      title: '确认锁定',
      content: '锁定后所有席位不能再改分，需解锁才能继续',
      confirmText: '锁定',
      success: function (r) {
        if (!r.confirm) return;
        that.setData({ locking: true });
        var token = wx.getStorageSync('rg_token');
        api.post('/api/m/lock', {}, token).then(function () {
          that.setData({ locking: false });
          wx.showToast({ title: '已锁定', icon: 'success' });
          that.load(true);
        }).catch(function (e) {
          that.setData({ locking: false });
          wx.showToast({ title: e.message, icon: 'none', duration: 2500 });
        });
      }
    });
  }
});

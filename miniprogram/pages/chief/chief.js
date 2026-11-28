const api = require('../../utils/api');

Page({
  data: {
    loading: true,
    ov: null,
    error: '',
    locking: false,
    dGroups: ['DA', 'DC', 'DB'],
    aeGroups: ['A', 'E']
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
      that.setData({ loading: false, ov: res, error: '' });
    }).catch(function (e) {
      if (!silent) that.setData({ loading: false, error: e.message });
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

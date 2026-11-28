const api = require('../../utils/api');

Page({
  data: {
    loading: true,
    judge: {},
    current: null,
    intPart: null,
    decPart: null,
    step: 'int',
    submitted: false,
    submitting: false,
    nums: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    error: ''
  },

  onLoad() {
    this.load();
  },

  onShow() {
    wx.setStorageSync('rg_presence_ctx', { on: true, stage: 'A/E 录入' });
    this.startPoll();
  },

  onHide() {
    this.stopPoll();
  },

  onUnload() {
    wx.removeStorageSync('rg_presence_ctx');
    this.stopPoll();
  },

  startPoll() {
    var that = this;
    this.stopPoll();
    this.timer = setInterval(function () {
      var token = wx.getStorageSync('rg_token');
      if (!token) return;
      api.get('/api/m/current', token).then(function (res) {
        if (!res.current) {
          that.setData({ current: null, error: '当前没有进行中的选手' });
          return;
        }
        if (that.data.current && res.current.id !== that.data.current.id) {
          that.load();
        }
      }).catch(function () {});
    }, 5000);
  },

  stopPoll() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  load() {
    var that = this;
    var token = wx.getStorageSync('rg_token');
    if (!token) {
      wx.redirectTo({ url: '/pages/login/login' });
      return;
    }
    api.get('/api/m/current', token).then(function (res) {
      if (!res.current) {
        that.setData({ loading: false, error: '当前没有进行中的选手' });
        return;
      }
      var ip = null;
      var dp = null;
      var sub = res.mySubmission;
      if (sub && typeof sub.deduction === 'number') {
        ip = Math.floor(sub.deduction / 10);
        dp = sub.deduction % 10;
      }
      that.setData({
        loading: false,
        judge: res.judge,
        current: res.current,
        intPart: ip,
        decPart: dp,
        step: ip === null ? 'int' : 'dec',
        submitted: !!sub,
        error: ''
      });
    }).catch(function (e) {
      that.setData({ loading: false, error: e.message });
    });
  },

  pickInt(e) {
    var n = Number(e.currentTarget.dataset.n);
    this.setData({ intPart: n, decPart: null, step: 'dec' });
  },

  pickDec(e) {
    if (this.data.intPart === null) {
      wx.showToast({ title: '先点整数位', icon: 'none' });
      return;
    }
    var n = Number(e.currentTarget.dataset.n);
    this.setData({ decPart: n, step: 'done' });
  },

  full() {
    this.setData({ intPart: 10, decPart: 0, step: 'done' });
  },

  clear() {
    this.setData({ intPart: null, decPart: null, step: 'int' });
  },

  submit() {
    if (this.data.intPart === null || this.data.decPart === null) {
      wx.showToast({ title: '还没选完', icon: 'none' });
      return;
    }
    var that = this;
    var token = wx.getStorageSync('rg_token');
    var val = this.data.intPart * 10 + this.data.decPart;
    this.setData({ submitting: true });
    api.post('/api/m/submit', {
      payload: { kind: 'AE', deduction: val }
    }, token).then(function () {
      that.setData({ submitting: false, submitted: true });
      wx.showToast({ title: '已提交', icon: 'success' });
    }).catch(function (e) {
      that.setData({ submitting: false });
      wx.showToast({ title: e.message, icon: 'none', duration: 2500 });
    });
  }
});

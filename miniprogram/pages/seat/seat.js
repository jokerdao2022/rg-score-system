const api = require('../../utils/api');

Page({
  data: {
    loading: true,
    judge: {},
    match: {},
    current: null,
    submitted: false,
    error: ''
  },

  onLoad() {
    this.restore();
  },

  onShow() {
    if (!this.data.loading && this.data.judge && this.data.judge.id) {
      this.restore();
    }
  },

  restore() {
    var that = this;
    var token = wx.getStorageSync('rg_token');
    if (!token) {
      this.toLogin('');
      return;
    }
    this.setData({ loading: true });
    api.get('/api/m/current', token).then(function (res) {
      that.setData({
        loading: false,
        judge: res.judge,
        match: res.match,
        current: res.current,
        submitted: !!res.mySubmission,
        error: ''
      });
      wx.setStorageSync('rg_match_id', res.match.id);
    }).catch(function (e) {
      wx.removeStorageSync('rg_token');
      that.toLogin(e.message);
    });
  },

  goScore() {
    var seat = (this.data.judge && this.data.judge.seat) || '';
    var url = '/pages/score/score';
    if (/^[AE]\d$/.test(seat)) url = '/pages/ae/ae';
    else if (seat === 'CHIEF') url = '/pages/chief/chief';
    wx.navigateTo({ url: url });
  },

  toLogin(msg) {
    var matchId = wx.getStorageSync('rg_match_id') || '';
    if (msg) wx.showToast({ title: msg, icon: 'none', duration: 2000 });
    var url = '/pages/login/login' + (matchId ? '?matchId=' + matchId : '');
    setTimeout(function () { wx.redirectTo({ url: url }); }, 400);
  },

  logout() {
    var that = this;
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新验证身份证后四位',
      success: function (r) {
        if (!r.confirm) return;
        var token = wx.getStorageSync('rg_token');
        var done = function () {
          wx.removeStorageSync('rg_token');
          that.toLogin('');
        };
        api.post('/api/logout', {}, token).then(done).catch(done);
      }
    });
  },

  refresh() {
    this.restore();
  }
});

const api = require('../../utils/api');

Page({
  data: {
    matchId: '',
    match: { name: '', typeText: '' },
    judges: [],
    loading: true,
    loginOpen: true,
    full: false,
    manualId: '',
    view: 'list',
    pick: {},
    input: '',
    error: '',
    submitting: false,
    keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'X']
  },

  onLoad(options) {
    var matchId = options.matchId || '';
    if (!matchId && options.scene) {
      try { matchId = decodeURIComponent(options.scene); } catch (e) { matchId = options.scene; }
    }
    if (!matchId) matchId = wx.getStorageSync('rg_match_id') || '';
    if (matchId) wx.setStorageSync('rg_match_id', matchId);
    this.setData({ matchId: matchId });
    if (matchId) this.loadMatch();
    else this.setData({ loading: false });
  },

  onShow() {
    var token = wx.getStorageSync('rg_token');
    if (token) {
      wx.redirectTo({ url: '/pages/seat/seat' });
    }
  },

  loadMatch() {
    var that = this;
    this.setData({ loading: true });
    api.get('/api/m/' + this.data.matchId + '/public').then(function (res) {
      that.setData({
        loading: false,
        match: { name: res.name, typeText: res.type === 'group' ? '集体项目' : '个人项目' },
        judges: res.judges || [],
        loginOpen: res.loginOpen !== false,
        full: !!res.full,
        error: ''
      });
    }).catch(function (e) {
      that.setData({ loading: false, error: e.message });
    });
  },

  pickName(e) {
    var id = e.currentTarget.dataset.id;
    var that = this;
    var judge = this.data.judges.filter(function (j) { return j.id === id; })[0];
    if (!judge || judge.taken || judge.locked) return;

    wx.showLoading({ title: '验证中', mask: true });
    api.post('/api/login/start', { matchId: this.data.matchId, judgeId: id }).then(function (res) {
      wx.hideLoading();
      that.setData({
        view: 'verify',
        pick: { judgeId: id, name: res.name, seat: res.seat, challengeId: res.challengeId, pos: res.pos },
        input: '',
        error: '',
        submitting: false
      });
    }).catch(function (e) {
      wx.hideLoading();
      wx.showToast({ title: e.message, icon: 'none', duration: 2800 });
    });
  },

  press(e) {
    if (this.data.submitting) return;
    var k = e.currentTarget.dataset.k;
    this.setData({ input: k, submitting: true, error: '' });
    var that = this;
    setTimeout(function () { that.verify(k); }, 140);
  },

  verify(digit) {
    var that = this;
    api.post('/api/login/verify', {
      challengeId: this.data.pick.challengeId,
      digit: digit
    }).then(function (res) {
      wx.setStorageSync('rg_token', res.token);
      wx.setStorageSync('rg_judge', res.judge);
      wx.redirectTo({ url: '/pages/seat/seat' });
    }).catch(function (e) {
      that.setData({ input: '', submitting: false, error: e.message });
      if (e.body && e.body.locked) {
        setTimeout(function () {
          that.setData({ view: 'list' });
          that.loadMatch();
        }, 1600);
      }
    });
  },

  back() {
    this.setData({ view: 'list', input: '', error: '', submitting: false });
  },

  retry() {
    this.loadMatch();
  },

  onManualInput(e) {
    this.setData({ manualId: e.detail.value.trim() });
  },

  manualGo() {
    var id = this.data.manualId;
    if (!id) return;
    wx.setStorageSync('rg_match_id', id);
    this.setData({ matchId: id });
    this.loadMatch();
  }
});

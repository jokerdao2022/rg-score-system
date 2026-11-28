const api = require('../../utils/api');

Page({
  data: {
    loading: true,
    judge: {},
    current: null,
    total: 20,
    cells: [],
    other: 0,
    active: 0,
    buffer: '',
    mode: 'cells',
    submitted: false,
    submitting: false,
    showOther: false,
    error: ''
  },

  onLoad() {
    this.load();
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
      var total = (res.match.config && res.match.config.dCells) || 20;
      var cells = [];
      for (var i = 0; i < total; i++) cells.push(0);
      var other = 0;
      if (res.mySubmission && res.mySubmission.cells) {
        res.mySubmission.cells.forEach(function (v, i) {
          if (i < total) cells[i] = v;
        });
        other = res.mySubmission.other || 0;
      }
      wx.setStorageSync('rg_token', token);
      that.setData({
        loading: false,
        judge: res.judge,
        current: res.current,
        total: total,
        cells: cells,
        other: other,
        showOther: /^DA/.test(res.judge.seat),
        submitted: !!res.mySubmission,
        error: ''
      });
    }).catch(function (e) {
      that.setData({ loading: false, error: e.message });
    });
  },

  pickCell(e) {
    this.setData({
      active: Number(e.currentTarget.dataset.i),
      buffer: '',
      mode: 'cells'
    });
  },

  pickOther() {
    this.setData({ mode: 'other', buffer: '' });
  },

  press(e) {
    var d = e.currentTarget.dataset.d;
    var buf = this.data.buffer + d;
    if (buf.length > 2) buf = d;
    if (buf.length === 2) {
      this.commit(buf);
    } else {
      this.setData({ buffer: buf });
    }
  },

  commit(buf) {
    var v = parseInt(buf, 10);
    if (isNaN(v)) v = 0;

    if (this.data.mode === 'other') {
      if (v > 99) v = 99;
      this.setData({ other: v, buffer: '', mode: 'cells' });
      return;
    }

    if (v > 15) v = 15;
    var cells = this.data.cells.slice();
    var idx = this.data.active;
    cells[idx] = v;
    var next = idx + 1;
    if (next >= this.data.total) next = this.data.total - 1;
    this.setData({ cells: cells, buffer: '', active: next });
  },

  del() {
    var buf = this.data.buffer;
    if (buf) {
      this.setData({ buffer: buf.slice(0, -1) });
      return;
    }
    var idx = Math.max(0, this.data.active - 1);
    this.setData({ active: idx, mode: 'cells' });
  },

  prevCell() {
    this.setData({ active: Math.max(0, this.data.active - 1), buffer: '', mode: 'cells' });
  },

  nextCell() {
    this.setData({ active: Math.min(this.data.total - 1, this.data.active + 1), buffer: '', mode: 'cells' });
  },

  submit() {
    if (this.data.submitting) return;
    var that = this;
    wx.showModal({
      title: '确认提交',
      content: '提交后对方就能看到你的分数，之后仍可修改再提交',
      confirmText: '提交',
      success: function (r) {
        if (!r.confirm) return;
        that.setData({ submitting: true });
        var token = wx.getStorageSync('rg_token');
        api.post('/api/m/submit', {
          payload: { kind: 'D', cells: that.data.cells, other: that.data.other }
        }, token).then(function () {
          that.setData({ submitting: false, submitted: true });
          wx.showToast({ title: '已提交', icon: 'success' });
        }).catch(function (e) {
          that.setData({ submitting: false });
          wx.showToast({ title: e.message, icon: 'none', duration: 2500 });
        });
      }
    });
  },

  back() {
    wx.navigateBack();
  }
});

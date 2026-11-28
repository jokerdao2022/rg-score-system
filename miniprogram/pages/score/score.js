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
    error: '',
    view: 'entry',
    allSubmitted: false,
    peer: null,
    peerSeat: '',
    agreeCells: [],
    agreed: null,
    agreeing: false
  },

  onLoad() {
    this.load();
  },

  onShow() {
    wx.setStorageSync('rg_presence_ctx', { on: true, stage: 'D 类录入' });
    if (this.data.submitted) this.startPoll();
  },

  onHide() {
    this.stopPoll();
  },

  onUnload() {
    wx.removeStorageSync('rg_presence_ctx');
    this.stopPoll();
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
      that.setData({
        loading: false,
        judge: res.judge,
        current: res.current,
        total: total,
        cells: cells,
        other: other,
        showOther: /^DA/.test(res.judge.seat),
        submitted: !!res.mySubmission,
        agreed: res.agreed || null,
        agreeCells: res.agreed && res.agreed.cells ? res.agreed.cells : [],
        error: ''
      });
      if (res.mySubmission) that.startPoll();
    }).catch(function (e) {
      that.setData({ loading: false, error: e.message });
    });
  },

  startPoll() {
    var that = this;
    this.stopPoll();
    this.poll();
    this.timer = setInterval(function () { that.poll(); }, 5000);
  },

  stopPoll() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  poll() {
    var that = this;
    var token = wx.getStorageSync('rg_token');
    api.get('/api/m/state', token).then(function (res) {
      if (res.routineId && that.data.current && res.routineId !== that.data.current.id) {
        that.load();
        return;
      }
      if (!res.allSubmitted) return;
      var mySeat = that.data.judge.seat;
      var peer = (res.peers || []).filter(function (p) { return p.seat !== mySeat; })[0];
      if (!peer || !peer.payload) return;

      var patch = {
        allSubmitted: true,
        view: 'compare',
        peer: peer.payload,
        peerSeat: peer.seat
      };
      if (res.agreed) patch.agreed = res.agreed;
      if (!that.data.agreeCells.length) patch.agreeCells = that.data.cells.slice();

      that.setData(patch);
    }).catch(function () {});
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
    this.setData({ active: Math.max(0, this.data.active - 1), mode: 'cells' });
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
          that.startPoll();
        }).catch(function (e) {
          that.setData({ submitting: false });
          wx.showToast({ title: e.message, icon: 'none', duration: 2500 });
        });
      }
    });
  },

  toggleCell(e) {
    var i = Number(e.currentTarget.dataset.i);
    var mine = this.data.cells[i];
    var theirs = this.data.peer && this.data.peer.cells ? this.data.peer.cells[i] : mine;
    if (mine === theirs) return;

    var ac = this.data.agreeCells.length ? this.data.agreeCells.slice() : this.data.cells.slice();
    ac[i] = (ac[i] === mine) ? theirs : mine;
    this.setData({ agreeCells: ac });
  },

  backToEntry() {
    this.setData({ view: 'entry' });
  },

  toCompare() {
    if (!this.data.allSubmitted) {
      wx.showToast({ title: '等对方提交后才能比对', icon: 'none' });
      return;
    }
    this.setData({ view: 'compare' });
  },

  confirmAgree() {
    if (this.data.agreeing) return;
    var that = this;
    var ac = this.data.agreeCells.length ? this.data.agreeCells : this.data.cells;
    wx.showModal({
      title: '确认商定分',
      content: '两人的分合成一个商定分，提交后仍可再调',
      confirmText: '确认',
      success: function (r) {
        if (!r.confirm) return;
        that.setData({ agreeing: true });
        var token = wx.getStorageSync('rg_token');
        api.post('/api/m/agree', { cells: ac, other: that.data.other }, token).then(function () {
          that.setData({ agreeing: false, agreed: { cells: ac, other: that.data.other } });
          wx.showToast({ title: '商定分已提交', icon: 'success' });
        }).catch(function (e) {
          that.setData({ agreeing: false });
          wx.showToast({ title: e.message, icon: 'none', duration: 2500 });
        });
      }
    });
  }
});

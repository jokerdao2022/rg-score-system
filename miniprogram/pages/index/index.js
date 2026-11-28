const app = getApp();

Page({
  data: {
    env: '',
    service: '',
    result: '',
    resultTitle: '',
    loading: false,
    loading2: false
  },

  onLoad() {
    this.setData({
      env: app.globalData.env,
      service: app.globalData.service
    });
  },

  pretty(obj) {
    try {
      return JSON.stringify(obj, null, 2);
    } catch (e) {
      return String(obj);
    }
  },

  testContainer() {
    const that = this;
    this.setData({ loading: true, result: '', resultTitle: '内网调用结果' });

    wx.cloud.callContainer({
      config: { env: this.data.env },
      path: '/healthz',
      header: { 'X-WX-SERVICE': this.data.service },
      method: 'GET',
      success(res) {
        that.setData({
          loading: false,
          result: 'HTTP ' + res.statusCode + '\n\n' + that.pretty(res.data)
        });
      },
      fail(err) {
        that.setData({
          loading: false,
          result: '调用失败：\n' + that.pretty(err)
        });
      }
    });
  },

  testPublic() {
    const that = this;
    this.setData({ loading2: true, result: '', resultTitle: '公网直连结果' });

    wx.request({
      url: 'https://express-qyu8-356118-8-1543905637.sh.run.tcloudbase.com/healthz',
      method: 'GET',
      success(res) {
        that.setData({
          loading2: false,
          result: 'HTTP ' + res.statusCode + '\n\n' + that.pretty(res.data)
        });
      },
      fail(err) {
        that.setData({
          loading2: false,
          result: '请求失败：\n' + that.pretty(err)
        });
      }
    });
  }
});

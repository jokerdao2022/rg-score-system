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
  }
});

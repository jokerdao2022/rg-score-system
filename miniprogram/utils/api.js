const ENV = 'prod-d7gv76jlh3b2e3a04';
const SERVICE = 'express-qyu8';

function call(path, method, data, token) {
  return new Promise(function (resolve, reject) {
    var header = {
      'X-WX-SERVICE': SERVICE,
      'content-type': 'application/json'
    };
    if (token) header['x-token'] = token;

    wx.cloud.callContainer({
      config: { env: ENV },
      path: path,
      header: header,
      method: method || 'GET',
      data: data || {},
      success: function (res) {
        var body = res.data;
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(body);
        } else {
          var msg = (body && body.error) || ('请求失败 ' + res.statusCode);
          var err = new Error(msg);
          err.statusCode = res.statusCode;
          err.body = body;
          reject(err);
        }
      },
      fail: function (err) {
        reject(new Error((err && err.errMsg) || '网络异常'));
      }
    });
  });
}

module.exports = {
  ENV: ENV,
  SERVICE: SERVICE,
  call: call,
  get: function (p, t) { return call(p, 'GET', null, t); },
  post: function (p, d, t) { return call(p, 'POST', d, t); }
};

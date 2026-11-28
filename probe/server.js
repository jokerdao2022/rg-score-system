const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const PUB = path.join(__dirname, 'public');
const DATA = path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });
const REPORT_FILE = path.join(DATA, 'reports.jsonl');
const VIEW_KEY = process.env.VIEW_KEY || 'probe-7f3a9c';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, code, obj) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*'
  });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit) {
  limit = limit || 1024 * 1024;
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readReports() {
  try {
    const txt = fs.readFileSync(REPORT_FILE, 'utf8');
    const out = [];
    for (const line of txt.split('\n')) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch (e) {}
    }
    return out;
  } catch (e) { return []; }
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderBoard() {
  const all = readReports();
  const latest = new Map();
  for (const r of all) {
    if (!r || !r.sessionId) continue;
    const prev = latest.get(r.sessionId);
    if (!prev || (r.seq || 0) >= (prev.seq || 0)) latest.set(r.sessionId, r);
  }
  const rows = [...latest.values()].sort((a, b) => String(a._serverAt).localeCompare(String(b._serverAt)));
  let html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
  html += '<title>测试汇总</title><style>body{font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;margin:0;padding:20px;background:#fff;color:#222}';
  html += 'h1{font-size:18px;font-weight:500;margin:0 0 16px}table{border-collapse:collapse;width:100%;font-size:13px}';
  html += 'th,td{border-bottom:1px solid #e5e5e5;padding:8px 10px;text-align:left;vertical-align:top}';
  html += 'th{color:#666;font-weight:500;background:#fafafa}code{font-size:12px;color:#444;word-break:break-all}';
  html += '.ok{color:#0a7c42}.bad{color:#c0392b}</style>';
  html += '<h1>测试汇总 · ' + rows.length + ' 台设备</h1>';
  html += '<table><tr><th>编号</th><th>设备</th><th>常亮</th><th>离开(系统/手动)</th><th>重连</th><th>心跳中位</th><th>时间</th></tr>';
  for (const r of rows) {
    const s = r.snapshot || {};
    const wl = s.wakeLock || {};
    const ws = s.ws || {};
    const wlTxt = wl.state === 'active' ? '生效' : (wl.state === 'released' ? '被释放' : (wl.error ? '失败: ' + esc(wl.error) : '未申请'));
    html += '<tr>';
    html += '<td><b>' + esc(r.code || (r.sessionId || '').slice(0, 6)) + '</b></td>';
    html += '<td><code>' + esc(s.device || '') + '</code></td>';
    html += '<td class="' + (wl.state === 'active' ? 'ok' : 'bad') + '">' + wlTxt + '</td>';
    html += '<td>' + esc(s.hiddenCount || 0) + ' / ' + esc(s.manualLeaves || 0) + '</td>';
    html += '<td>' + esc(ws.retries || 0) + ' 次</td>';
    html += '<td>' + (s.rttMedian == null ? '-' : esc(s.rttMedian) + 'ms') + '</td>';
    html += '<td>' + esc(r._serverAt || '') + '</td>';
    html += '</tr>';
  }
  html += '</table>';
  if (!rows.length) html += '<p style="color:#666">还没有设备上报。让手机打开测试页，点“生成结论”即会上报。</p>';
  return html;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/healthz') { sendJson(res, 200, { ok: true, t: Date.now() }); return; }

  if (p === '/api/report' && req.method === 'POST') {
    try {
      const raw = await readBody(req);
      const rec = JSON.parse(raw);
      rec._serverAt = new Date().toISOString();
      rec._ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
      fs.appendFileSync(REPORT_FILE, JSON.stringify(rec) + '\n');
      sendJson(res, 200, { ok: true, sid: rec.sessionId || null });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: String(e.message || e) });
    }
    return;
  }

  if (p === '/api/stream') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no'
    });
    res.write('retry: 3000\n\n');
    const timer = setInterval(() => {
      try { res.write(': keepalive\n\n'); } catch (e) {}
    }, 15000);
    req.on('close', () => clearInterval(timer));
    return;
  }

  if (p === '/api/all') {
    if (url.searchParams.get('key') !== VIEW_KEY) { sendJson(res, 403, { ok: false }); return; }
    const reports = readReports();
    sendJson(res, 200, { ok: true, count: reports.length, reports });
    return;
  }

  if (p === '/board') {
    if (url.searchParams.get('key') !== VIEW_KEY) {
      res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<meta charset="utf-8"><p style="font:16px/1.6 system-ui;padding:24px">缺少 key 参数。</p>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(renderBoard());
    return;
  }

  const rel = p === '/' ? '/index.html' : p;
  const abs = path.join(PUB, path.normalize(rel));
  if (!abs.startsWith(PUB)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(abs, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(abs)] || 'application/octet-stream',
      'cache-control': 'no-cache'
    });
    res.end(buf);
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  let q;
  try { q = new URL(req.url, 'http://localhost').searchParams; } catch (e) { q = new URLSearchParams(); }
  ws.sid = q.get('sid') || 'anon';
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (m) => {
    const s = m.toString();
    if (s === 'ping') {
      ws.isAlive = true;
      try { ws.send('pong'); } catch (e) {}
      return;
    }
    if (s.charAt(0) === '{') {
      try {
        const o = JSON.parse(s);
        o.sessionId = o.sessionId || ws.sid;
        o.via = 'ws';
        o._serverAt = new Date().toISOString();
        fs.appendFileSync(REPORT_FILE, JSON.stringify(o) + '\n');
      } catch (e) {}
    }
  });
  ws.on('close', () => {});
  ws.on('error', () => {});
  try { ws.send('ready'); } catch (e) {}
});

const beat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (e) {} return; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
}, 25000);
wss.on('close', () => clearInterval(beat));

server.listen(PORT, '0.0.0.0', () => {
  console.log('probe listening on ' + PORT);
});

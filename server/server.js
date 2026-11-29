'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const mysql = require('mysql2/promise');
const { WebSocketServer } = require('ws');
const SCHEMA = require('./db/schema');
const createStore = require('./lib/store');
const { encrypt, decrypt, newToken, newId, signChallenge, readChallenge } = require('./lib/crypto');
const { groupOf: seatGroup, derive } = require('./lib/state');

const PORT = Number(process.env.PORT || 80);
const DB_NAME = process.env.MYSQL_DATABASE || 'rgscore';
const RAW_ADDRESS = process.env.MYSQL_ADDRESS || '';
const ADMIN_KEY = process.env.ADMIN_KEY || 'admin-local';

const state = {
  dbReady: false,
  dbError: null,
  bootAt: Date.now(),
  wsClients: 0,
  wsTotal: 0
};

let pool = null;
let store = null;

function parseAddress(raw) {
  if (!raw) return { host: '', port: 3306 };
  const idx = raw.lastIndexOf(':');
  if (idx > 0) return { host: raw.slice(0, idx), port: Number(raw.slice(idx + 1)) || 3306 };
  return { host: raw, port: 3306 };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function initDb(attempt) {
  attempt = attempt || 1;
  const { host, port } = parseAddress(RAW_ADDRESS);
  const base = {
    host,
    port,
    user: process.env.MYSQL_USERNAME || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    charset: 'utf8mb4',
    connectTimeout: 10000
  };

  try {
    const conn = await mysql.createConnection(base);
    await conn.query(
      'CREATE DATABASE IF NOT EXISTS `' + DB_NAME + '` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
    );
    await conn.end();

    pool = mysql.createPool(Object.assign({}, base, {
      database: DB_NAME,
      waitForConnections: true,
      connectionLimit: 5,
      queueLimit: 0
    }));

    for (const stmt of SCHEMA) await pool.query(stmt);
    await pool.query('SELECT 1');

    store = createStore(pool);
    state.dbReady = true;
    state.dbError = null;
    console.log('[db] ready, database=' + DB_NAME);
  } catch (err) {
    state.dbReady = false;
    state.dbError = String((err && err.message) || err);
    console.error('[db] init failed (attempt ' + attempt + '): ' + state.dbError);
    if (attempt < 5) {
      await sleep(2000 * attempt);
      return initDb(attempt + 1);
    }
  }
}

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((err) => {
    console.error('[err]', err);
    if (!res.headersSent) res.status(500).json({ ok: false, error: String((err && err.message) || err) });
  });
};

function needStore(req, res, next) {
  if (!store) return res.status(503).json({ ok: false, error: '数据库尚未就绪' });
  next();
}

function adminOnly(req, res, next) {
  const key = req.get('x-admin-key') || req.query.key;
  if (key !== ADMIN_KEY) return res.status(401).json({ ok: false, error: '管理口令不正确' });
  next();
}

async function updateMatchConfig(id, patch) {
  const m = await store.getMatch(id);
  if (!m) return null;
  const cfg = Object.assign({}, m.config || {}, patch);
  await pool.query('UPDATE matches SET config = ?, updated_at = ? WHERE id = ?',
    [JSON.stringify(cfg), Date.now(), id]);
  return cfg;
}

const DEFAULT_CONFIG = {
  dCells: 20,
  dCellMax: 1.5,
  aeMax: 10,
  threshold: 0.5,
  penaltyStep: 0.05,
  loginOpen: true,
  maskName: false,
  currentRoutineId: null
};

// 席位分组与计分工具已收敛到 lib/state.js，此处只做引用


app.get('/', (req, res) => {
  res.json({ name: '赛事现场评分与汇总服务', version: '0.2.0', db: state.dbReady });
});

app.get('/healthz', wrap(async (req, res) => {
  let dbOk = false;
  let dbDetail = state.dbError;
  if (pool) {
    try {
      const [rows] = await pool.query('SELECT 1 AS ok');
      dbOk = rows && rows[0] && rows[0].ok === 1;
      dbDetail = null;
    } catch (e) {
      dbDetail = String(e.message || e);
    }
  }
  res.status(dbOk ? 200 : 503).json({
    ok: dbOk,
    db: dbOk,
    dbError: dbDetail,
    uptimeSec: Math.round((Date.now() - state.bootAt) / 1000),
    wsClients: state.wsClients,
    wsTotal: state.wsTotal,
    serverTime: new Date().toISOString()
  });
}));

app.get('/api/tables', wrap(async (req, res) => {
  const [rows] = await pool.query('SHOW TABLES');
  res.json({ ok: true, database: DB_NAME, tables: rows.map((r) => Object.values(r)[0]) });
}));

app.get('/api/ping', (req, res) => res.json({ ok: true, t: Date.now() }));

// ---------- 管理端 ----------

app.get('/api/admin/verify', adminOnly, (req, res) => res.json({ ok: true }));

app.get('/api/admin/matches', adminOnly, needStore, wrap(async (req, res) => {
  const rows = await store.listMatches();
  res.json({ ok: true, matches: rows });
}));

app.post('/api/admin/matches', adminOnly, needStore, wrap(async (req, res) => {
  const { name, type } = req.body || {};
  if (!name || String(name).trim().length === 0) return res.status(400).json({ ok: false, error: '请填赛事名称' });
  if (type !== 'individual' && type !== 'group') return res.status(400).json({ ok: false, error: '项目类型不正确' });

  const id = newId('m');
  await store.createMatch({
    id,
    name: String(name).trim(),
    type,
    config: Object.assign({}, DEFAULT_CONFIG)
  });
  await store.appendEvent({ matchId: id, type: 'match.create', actor: 'admin', payload: { name, type } });
  res.json({ ok: true, id });
}));

app.get('/api/admin/matches/:id', adminOnly, needStore, wrap(async (req, res) => {
  const m = await store.getMatch(req.params.id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  const judges = await store.listJudges(m.id);
  const routines = await store.listRoutines(m.id);
  const [taken] = await pool.query(
    'SELECT DISTINCT judge_id FROM sessions WHERE match_id = ? AND revoked = 0', [m.id]
  );
  const takenSet = new Set(taken.map((t) => t.judge_id));
  res.json({
    ok: true,
    match: m,
    judges: judges.map((j) => Object.assign({}, j, { online: takenSet.has(j.id) })),
    routines
  });
}));

app.post('/api/admin/matches/:id/judges', adminOnly, needStore, wrap(async (req, res) => {
  const m = await store.getMatch(req.params.id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  const { seat, name, idTail } = req.body || {};
  if (!seat || !name) return res.status(400).json({ ok: false, error: '席位和姓名必填' });
  const tail = String(idTail || '').trim().toUpperCase();
  if (!/^[0-9X]{4}$/.test(tail)) return res.status(400).json({ ok: false, error: '后四位只能是数字或 X，共四位' });

  const enc = encrypt(tail);
  const id = newId('j');
  try {
    await store.addJudge({ id, matchId: m.id, seat, name: String(name).trim(), enc: enc.enc, iv: enc.iv, tag: enc.tag });
  } catch (e) {
    if (String(e.message || '').includes('Duplicate')) {
      return res.status(409).json({ ok: false, error: '该席位已有人' });
    }
    throw e;
  }
  await store.appendEvent({ matchId: m.id, type: 'judge.add', actor: 'admin', seat, payload: { name } });
  res.json({ ok: true, id });
}));

app.post('/api/admin/matches/:id/routines', adminOnly, needStore, wrap(async (req, res) => {
  const m = await store.getMatch(req.params.id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  const { team, athlete, apparatus } = req.body || {};
  const list = await store.listRoutines(m.id);
  const seq = list.length + 1;
  const id = newId('r');
  await store.addRoutine({ id, matchId: m.id, seq, team, athlete, apparatus });
  await store.appendEvent({ matchId: m.id, type: 'routine.add', actor: 'admin', payload: { seq, team, athlete } });
  res.json({ ok: true, id, seq });
}));

app.post('/api/admin/matches/:id/window', adminOnly, needStore, wrap(async (req, res) => {
  const open = !!(req.body && req.body.open);
  const cfg = await updateMatchConfig(req.params.id, { loginOpen: open });
  if (!cfg) return res.status(404).json({ ok: false, error: '赛事不存在' });
  await store.appendEvent({ matchId: req.params.id, type: 'window.toggle', actor: 'admin', payload: { open } });
  res.json({ ok: true, loginOpen: cfg.loginOpen });
}));

app.post('/api/admin/judges/:id/unlock', adminOnly, needStore, wrap(async (req, res) => {
  const j = await store.getJudge(req.params.id);
  if (!j) return res.status(404).json({ ok: false, error: '裁判不存在' });
  await store.resetFail(j.id);
  await store.appendEvent({ matchId: j.match_id, type: 'judge.unlock', actor: 'admin', seat: j.seat });
  res.json({ ok: true });
}));

app.post('/api/admin/judges/:id/tail', adminOnly, needStore, wrap(async (req, res) => {
  const j = await store.getJudge(req.params.id);
  if (!j) return res.status(404).json({ ok: false, error: '裁判不存在' });
  const tail = String((req.body && req.body.idTail) || '').trim().toUpperCase();
  if (!/^[0-9X]{4}$/.test(tail)) {
    return res.status(400).json({ ok: false, error: '后四位只能是数字或 X，共四位' });
  }
  const enc = encrypt(tail);
  await pool.query(
    'UPDATE judges SET id_tail_enc = ?, id_tail_iv = ?, id_tail_tag = ?, fail_count = 0 WHERE id = ?',
    [enc.enc, enc.iv, enc.tag, j.id]
  );
  await store.appendEvent({ matchId: j.match_id, type: 'judge.tail.reset', actor: 'admin', seat: j.seat });
  res.json({ ok: true });
}));

app.post('/api/admin/judges/:id/kick', adminOnly, needStore, wrap(async (req, res) => {
  const j = await store.getJudge(req.params.id);
  if (!j) return res.status(404).json({ ok: false, error: '裁判不存在' });
  await store.revokeJudgeSessions(j.id);
  await store.appendEvent({ matchId: j.match_id, type: 'judge.kick', actor: 'admin', seat: j.seat });
  res.json({ ok: true });
}));

// ---------- 小程序端 ----------

app.get('/api/m/:id/public', needStore, wrap(async (req, res) => {
  const m = await store.getMatch(req.params.id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  const cfg = m.config || {};
  if (!cfg.loginOpen) {
    return res.json({ ok: true, name: m.name, type: m.type, loginOpen: false, judges: [] });
  }

  const judges = await store.listJudges(m.id);
  const [taken] = await pool.query(
    'SELECT DISTINCT judge_id FROM sessions WHERE match_id = ? AND revoked = 0', [m.id]
  );
  const takenSet = new Set(taken.map((t) => t.judge_id));
  const allTaken = judges.length > 0 && judges.every((j) => takenSet.has(j.id));

  res.json({
    ok: true,
    id: m.id,
    name: m.name,
    type: m.type,
    loginOpen: true,
    full: allTaken,
    judges: allTaken ? [] : judges.map((j) => ({
      id: j.id,
      seat: j.seat,
      name: cfg.maskName ? j.name.slice(0, 1) + '○○' : j.name,
      locked: j.fail_count >= 3,
      taken: takenSet.has(j.id)
    }))
  });
}));

app.post('/api/login/start', needStore, wrap(async (req, res) => {
  const { matchId, judgeId } = req.body || {};
  const m = await store.getMatch(matchId);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  if (!(m.config || {}).loginOpen) return res.status(403).json({ ok: false, error: '登录窗口已关闭' });

  const j = await store.getJudge(judgeId);
  if (!j || j.match_id !== m.id) return res.status(404).json({ ok: false, error: '裁判不存在' });
  if (j.fail_count >= 3) return res.status(423).json({ ok: false, error: '连续答错三次，已锁定，请联系管理员解锁' });

  const live = await store.findLiveSession(j.id);
  if (live) return res.status(409).json({ ok: false, error: '该席位已在其他设备登录，如需换机请联系管理员' });

  const pos = 1 + Math.floor(Math.random() * 4);
  const challengeId = signChallenge(j.id, pos);

  res.json({ ok: true, challengeId, pos, seat: j.seat, name: j.name });
}));

app.post('/api/login/verify', needStore, wrap(async (req, res) => {
  const { challengeId, digit } = req.body || {};
  const ch = readChallenge(challengeId);
  if (!ch) return res.status(400).json({ ok: false, error: '验证已失效，请重新选择姓名' });

  const j = await store.getJudge(ch.judgeId);
  if (!j) return res.status(404).json({ ok: false, error: '裁判不存在' });

  const tail = decrypt({ enc: j.id_tail_enc, iv: j.id_tail_iv, tag: j.id_tail_tag });
  const expect = tail ? String(tail).charAt(ch.pos - 1).toUpperCase() : '';
  const got = String(digit || '').trim().toUpperCase();

  if (expect !== got) {
    const fails = await store.bumpFail(j.id);
    await store.appendEvent({
      matchId: j.match_id, type: 'login.fail', actor: 'judge', seat: j.seat, payload: { fails }
    });
    const left = Math.max(0, 3 - fails);
    return res.status(401).json({
      ok: false,
      error: left > 0 ? '答错了，还剩 ' + left + ' 次' : '连续答错三次，已锁定，请联系管理员解锁',
      fails,
      locked: fails >= 3
    });
  }

  await store.resetFail(j.id);

  const live = await store.findLiveSession(j.id);
  if (live) return res.status(409).json({ ok: false, error: '该席位刚刚在另一台设备登录' });

  const token = newToken();
  const openid = req.get('x-wx-openid') || req.get('x-wx-from-openid') || '';
  const device = String(req.get('user-agent') || '').slice(0, 150);
  await store.createSession({ token, matchId: j.match_id, judgeId: j.id, openid, device });
  await store.appendEvent({
    matchId: j.match_id, type: 'login.ok', actor: 'judge', seat: j.seat,
    payload: { openid: openid ? 'yes' : 'none' }
  });

  res.json({
    ok: true,
    token,
    judge: { id: j.id, name: j.name, seat: j.seat },
    match: { id: j.match_id, name: (await store.getMatch(j.match_id)).name }
  });
}));

app.get('/api/session/me', needStore, wrap(async (req, res) => {
  const token = req.get('x-token') || req.query.token;
  if (!token) return res.status(401).json({ ok: false, error: '未登录' });
  const s = await store.getSession(token);
  if (!s || s.revoked) return res.status(401).json({ ok: false, error: '登录已失效' });

  await store.touchSession(token);
  const j = await store.getJudge(s.judge_id);
  const m = await store.getMatch(s.match_id);
  if (!j || !m) return res.status(401).json({ ok: false, error: '数据异常' });

  res.json({
    ok: true,
    judge: { id: j.id, name: j.name, seat: j.seat },
    match: { id: m.id, name: m.name, type: m.type, status: m.status, config: m.config }
  });
}));

app.post('/api/logout', needStore, wrap(async (req, res) => {
  const token = req.get('x-token') || (req.body && req.body.token);
  if (token) await store.revokeSession(token);
  res.json({ ok: true });
}));

async function requireJudge(req) {
  const token = req.get('x-token') || (req.body && req.body.token) || req.query.token;
  if (!token) return { error: '未登录', code: 401 };
  const s = await store.getSession(token);
  if (!s || s.revoked) return { error: '登录已失效', code: 401 };
  const j = await store.getJudge(s.judge_id);
  if (!j) return { error: '裁判不存在', code: 401 };
  await store.touchSession(token);
  return { session: s, judge: j };
}

app.get('/api/m/current', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  const list = await store.listRoutines(m.id);
  const curId = (m.config || {}).currentRoutineId || null;
  const cur = curId ? list.find((r) => r.id === curId) || null : null;
  const mine = cur ? await store.latestSubmission(m.id, cur.id, ctx.judge.seat) : null;
  const myGroup = seatGroup(ctx.judge.seat);
  const agreed = cur ? await store.latestEvent(m.id, cur.id, 'agreed:' + myGroup) : null;

  res.json({
    ok: true,
    judge: {
      id: ctx.judge.id,
      name: ctx.judge.name,
      seat: ctx.judge.seat,
      group: seatGroup(ctx.judge.seat)
    },
    match: { id: m.id, name: m.name, type: m.type, status: m.status, config: m.config },
    current: cur,
    routineCount: list.length,
    mySubmission: mine ? mine.payload : null,
    submittedAt: mine ? mine.created_at : null,
    agreed: agreed ? agreed.payload : null
  });
}));

app.post('/api/m/submit', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  if (m.status === 'ended') return res.status(423).json({ ok: false, error: '本场已结束' });

  const curId = (m.config || {}).currentRoutineId;
  if (!curId) return res.status(400).json({ ok: false, error: '当前没有进行中的选手' });

  const routines = await store.listRoutines(m.id);
  const curRoutine = routines.find(function (r) { return r.id === curId; });
  if (curRoutine && curRoutine.status === 'locked') {
    return res.status(423).json({ ok: false, error: '本选手分数已锁定，如需修改请高裁先解锁' });
  }

  const payload = req.body && req.body.payload;
  if (!payload || typeof payload !== 'object') {
    return res.status(400).json({ ok: false, error: '提交内容为空' });
  }

  await store.appendEvent({
    matchId: m.id, routineId: curId, type: 'submission',
    actor: 'judge', seat: ctx.judge.seat, payload
  });

  res.json({ ok: true, at: Date.now() });
}));

app.get('/api/m/state', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  const m = await store.getMatch(ctx.judge.match_id);
  const curId = (m.config || {}).currentRoutineId;
  if (!curId) return res.json({ ok: true, peers: [], allSubmitted: false });

  const group = seatGroup(ctx.judge.seat);
  const judges = await store.listJudges(m.id);
  const peers = judges.filter((j) => seatGroup(j.seat) === group);

  const subs = {};
  for (const p of peers) {
    const s = await store.latestSubmission(m.id, curId, p.seat);
    subs[p.seat] = s ? { payload: s.payload, at: s.created_at } : null;
  }

  const allSubmitted = peers.length > 0 && peers.every((p) => subs[p.seat]);
  const agreed = await store.latestEvent(m.id, curId, 'agreed:' + group);

  res.json({
    ok: true,
    routineId: curId,
    group: group,
    allSubmitted: allSubmitted,
    agreed: agreed ? agreed.payload : null,
    peers: peers.map((p) => ({
      id: p.id,
      seat: p.seat,
      name: p.name,
      submitted: !!subs[p.seat],
      payload: allSubmitted ? subs[p.seat].payload : null,
      at: subs[p.seat] ? subs[p.seat].at : null
    }))
  });
}));

app.post('/api/m/agree', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  if (m.status === 'ended') return res.status(423).json({ ok: false, error: '本场已结束' });

  const curId = (m.config || {}).currentRoutineId;
  if (!curId) return res.status(400).json({ ok: false, error: '当前没有进行中的选手' });

  const routines = await store.listRoutines(m.id);
  const curRoutine = routines.find(function (r) { return r.id === curId; });
  if (curRoutine && curRoutine.status === 'locked') {
    return res.status(423).json({ ok: false, error: '本选手分数已锁定，如需修改请高裁先解锁' });
  }

  const body = req.body || {};
  if (!Array.isArray(body.cells)) {
    return res.status(400).json({ ok: false, error: '商定数据不完整' });
  }

  await store.appendEvent({
    matchId: m.id, routineId: curId, type: 'agreed:' + seatGroup(ctx.judge.seat),
    actor: 'judge', seat: ctx.judge.seat,
    payload: { cells: body.cells, other: Number(body.other) || 0, by: ctx.judge.seat }
  });

  res.json({ ok: true, at: Date.now() });
}));

// ---- 状态推导：所有读取接口共用 lib/state.js 的 derive() ----

function emptyOverview(match, routineCount) {
  return {
    current: null,
    routine: null,
    routineCount: routineCount || 0,
    locked: match.status === 'locked',
    match: {
      id: match.id,
      name: match.name,
      type: match.type,
      phase: 'draft',
      loginOpen: !!(match.config || {}).loginOpen,
      locked: match.status === 'locked'
    },
    seats: [],
    groups: {},
    aReady: 0,
    eReady: 0,
    readiness: { d: {}, blocking: [], complete: false },
    penalty: { timeout: 0, outOfBounds: 0 },
    final: null
  };
}

async function buildOverview(m) {
  const routines = await store.listRoutines(m.id);
  const judges = await store.listJudges(m.id);
  const sessions = await store.listActiveSessions(m.id);

  const curId = (m.config || {}).currentRoutineId || null;
  const cur = curId ? routines.find(function (r) { return r.id === curId; }) || null : null;

  if (!cur) {
    const snap = emptyOverview(m, routines.length);
    snap.match.phase = require('./lib/state').matchPhase(m, routines.length);
    snap.seats = judges.map(function (j) {
      return {
        id: j.id,
        seat: j.seat,
        name: j.name,
        group: seatGroup(j.seat),
        state: j.fail_count >= 3 ? 'locked' : (sessions.some(function (s) { return s.judge_id === j.id; }) ? 'taken' : 'available'),
        submitted: false
      };
    });
    return snap;
  }

  const submissions = {};
  for (const j of judges) {
    const s = await store.latestSubmission(m.id, cur.id, j.seat);
    if (s) submissions[j.seat] = { payload: s.payload, at: s.created_at };
  }

  const agreedMap = {};
  for (const g of ['DA', 'DC', 'DB']) {
    const a = await store.latestEvent(m.id, cur.id, 'agreed:' + g);
    if (a) agreedMap[g] = { payload: a.payload, at: a.created_at };
  }

  const pen = await store.latestEvent(m.id, cur.id, 'penalty');
  const penalty = pen
    ? { timeout: Math.round(Number(pen.payload.timeout) || 0), outOfBounds: Math.round(Number(pen.payload.outOfBounds) || 0) }
    : { timeout: 0, outOfBounds: 0 };

  const snap = derive({
    match: m,
    routines: routines,
    judges: judges,
    sessions: sessions,
    submissions: submissions,
    agreed: agreedMap,
    penalty: penalty
  });

  // 兼容旧字段：current / groups / locked
  return Object.assign({}, snap, {
    current: snap.routine,
    locked: snap.match.locked
  });
}

// 旧版 buildOverview 已由上方基于 derive() 的实现取代


app.get('/api/m/overview', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  const ov = await buildOverview(m);
  res.json(Object.assign({ ok: true }, ov));
}));

app.post('/api/m/presence', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  const body = req.body || {};
  const kind = String(body.kind || '');
  if (['leave', 'return', 'offline', 'online'].indexOf(kind) < 0) {
    return res.status(400).json({ ok: false, error: '类型不正确' });
  }

  await store.appendEvent({
    matchId: m.id,
    routineId: (m.config || {}).currentRoutineId || null,
    type: 'presence',
    actor: 'judge',
    seat: ctx.judge.seat,
    payload: {
      kind: kind,
      at: Number(body.at) || Date.now(),
      durationMs: Math.max(0, Number(body.durationMs) || 0),
      stage: String(body.stage || '').slice(0, 40)
    }
  });

  res.json({ ok: true });
}));

app.get('/api/record/:id', needStore, wrap(async (req, res) => {
  const m = await store.getMatch(req.params.id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  const ov = await buildOverview(m);
  res.json(Object.assign({
    ok: true,
    match: { id: m.id, name: m.name, type: m.type, status: m.status }
  }, ov));
}));

app.post('/api/m/penalty', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  if (seatGroup(ctx.judge.seat) !== 'CHIEF') {
    return res.status(403).json({ ok: false, error: '只有高裁可以录罚分' });
  }

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  if (m.status === 'ended') return res.status(423).json({ ok: false, error: '本场已结束' });

  const curId = (m.config || {}).currentRoutineId;
  if (!curId) return res.status(400).json({ ok: false, error: '当前没有进行中的选手' });

  const routines = await store.listRoutines(m.id);
  const curRoutine = routines.find(function (r) { return r.id === curId; });
  if (curRoutine && curRoutine.status === 'locked') {
    return res.status(423).json({ ok: false, error: '本选手已锁定，罚分需先解锁' });
  }

  const body = req.body || {};
  const timeout = Math.max(0, Math.round(Number(body.timeout) || 0));
  const outOfBounds = Math.max(0, Math.round(Number(body.outOfBounds) || 0));

  await store.appendEvent({
    matchId: m.id, routineId: curId, type: 'penalty', actor: 'chief',
    payload: { timeout, outOfBounds }
  });

  res.json({ ok: true, timeout, outOfBounds });
}));

// 锁定与解锁都只作用于「当前这一位选手」，不改变赛事阶段。
app.post('/api/m/lock', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  if (seatGroup(ctx.judge.seat) !== 'CHIEF') {
    return res.status(403).json({ ok: false, error: '只有高裁可以锁定' });
  }

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  if (m.status === 'ended') return res.status(423).json({ ok: false, error: '本场已结束' });

  const curId = (m.config || {}).currentRoutineId;
  if (!curId) return res.status(400).json({ ok: false, error: '当前没有进行中的选手' });

  const ov = await buildOverview(m);
  if (ov.routine && ov.routine.status === 'locked') {
    return res.json({ ok: true, already: true });
  }
  if (!ov.readiness.complete) {
    return res.status(409).json({
      ok: false,
      error: '还有未完成的项：' + ov.readiness.blocking.map(function (b) { return b.label; }).join('、'),
      blocking: ov.readiness.blocking
    });
  }

  await pool.query('UPDATE routines SET status = ? WHERE id = ?', ['locked', curId]);
  await store.appendEvent({
    matchId: m.id, routineId: curId, type: 'routine.lock', actor: 'chief',
    payload: { seq: ov.routine ? ov.routine.seq : null }
  });
  res.json({ ok: true });
}));

app.post('/api/m/unlock', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  if (seatGroup(ctx.judge.seat) !== 'CHIEF') {
    return res.status(403).json({ ok: false, error: '只有高裁可以解锁' });
  }

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  const curId = (m.config || {}).currentRoutineId;
  if (!curId) return res.status(400).json({ ok: false, error: '当前没有进行中的选手' });

  const list = await store.listRoutines(m.id);
  const cur = list.find(function (r) { return r.id === curId; });
  if (!cur || cur.status !== 'locked') {
    return res.status(409).json({ ok: false, error: '当前选手未锁定' });
  }

  await pool.query('UPDATE routines SET status = ? WHERE id = ?', ['scoring', curId]);
  await store.appendEvent({ matchId: m.id, routineId: curId, type: 'routine.unlock', actor: 'chief' });
  res.json({ ok: true });
}));

// 结束赛事：与选手锁定无关，单独一个动作
app.post('/api/m/end', needStore, wrap(async (req, res) => {
  const ctx = await requireJudge(req);
  if (ctx.error) return res.status(ctx.code).json({ ok: false, error: ctx.error });

  if (seatGroup(ctx.judge.seat) !== 'CHIEF') {
    return res.status(403).json({ ok: false, error: '只有高裁可以结束本场' });
  }

  const m = await store.getMatch(ctx.judge.match_id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });

  await store.setMatchStatus(m.id, 'ended');
  await store.appendEvent({ matchId: m.id, type: 'match.end', actor: 'chief' });
  res.json({ ok: true });
}));

app.get('/api/admin/matches/:id/events', adminOnly, needStore, wrap(async (req, res) => {
  const rows = await store.listEvents(req.params.id, Number(req.query.limit) || 200);
  res.json({ ok: true, events: rows });
}));

app.get('/api/admin/matches/:id/presence', adminOnly, needStore, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT seat, payload FROM events
     WHERE match_id = ? AND type = 'presence'
     ORDER BY id DESC LIMIT 500`,
    [req.params.id]
  );

  const list = rows.map(function (r) {
    var p = {};
    try { p = JSON.parse(r.payload || '{}'); } catch (e) {}
    return { seat: r.seat, kind: p.kind, at: p.at, durationMs: p.durationMs, stage: p.stage };
  });

  const bySeat = {};
  list.forEach(function (it) {
    if (!bySeat[it.seat]) bySeat[it.seat] = { seat: it.seat, leaves: 0, totalMs: 0, last: 0 };
    var s = bySeat[it.seat];
    if (it.kind === 'leave') s.leaves += 1;
    if (it.kind === 'return') s.totalMs += Number(it.durationMs) || 0;
    if (it.at && it.at > s.last) s.last = it.at;
  });

  res.json({ ok: true, list: list.slice(0, 120), summary: Object.values(bySeat) });
}));

app.post('/api/admin/matches/:id/end', adminOnly, needStore, wrap(async (req, res) => {
  const m = await store.getMatch(req.params.id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  await store.setMatchStatus(m.id, 'ended');
  await store.appendEvent({ matchId: m.id, type: 'match.end', actor: 'admin' });
  res.json({ ok: true });
}));

app.post('/api/admin/matches/:id/next', adminOnly, needStore, wrap(async (req, res) => {
  const m = await store.getMatch(req.params.id);
  if (!m) return res.status(404).json({ ok: false, error: '赛事不存在' });
  if (m.status === 'ended') return res.status(423).json({ ok: false, error: '本场已结束' });

  const list = await store.listRoutines(m.id);
  if (!list.length) return res.status(400).json({ ok: false, error: '还没有出场顺序' });

  const curId = (m.config || {}).currentRoutineId || null;
  const curIdx = curId ? list.findIndex((r) => r.id === curId) : -1;
  let next = list.slice(curIdx + 1).find((r) => r.status === 'pending');
  if (!next) next = list.find((r) => r.status === 'pending');

  if (!next) {
    if (curId && curIdx >= 0) {
      const prev = list[curIdx];
      const st = prev.status === 'locked' ? 'locked' : 'skipped';
      await pool.query('UPDATE routines SET status = ? WHERE id = ?', [st, curId]);
    }
    await updateMatchConfig(m.id, { currentRoutineId: null });
    await store.appendEvent({ matchId: m.id, type: 'routine.end', actor: 'admin' });
    return res.json({ ok: true, done: true, current: null });
  }

  if (curId && curIdx >= 0) {
    const prev = list[curIdx];
    const newStatus = prev.status === 'locked' ? 'locked' : 'skipped';
    await pool.query('UPDATE routines SET status = ? WHERE id = ?', [newStatus, curId]);
  }

  await pool.query('UPDATE routines SET status = ? WHERE id = ?', ['scoring', next.id]);
  await updateMatchConfig(m.id, { currentRoutineId: next.id });
  if (m.status === 'draft') {
    await store.setMatchStatus(m.id, 'running');
  }
  await store.appendEvent({
    matchId: m.id, routineId: next.id, type: 'routine.next', actor: 'admin',
    payload: { seq: next.seq, athlete: next.athlete, team: next.team }
  });

  res.json({ ok: true, done: false, current: next });
}));

// ---------- WebSocket ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  state.wsClients += 1;
  state.wsTotal += 1;
  ws.isAlive = true;

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    const s = raw.toString();
    ws.isAlive = true;
    if (s === 'ping') {
      try { ws.send('pong'); } catch (e) {}
      return;
    }
    try {
      const msg = JSON.parse(s);
      if (msg && msg.t === 'ping') {
        try { ws.send(JSON.stringify({ t: 'pong', echo: msg.n || null, at: Date.now() })); } catch (e) {}
      }
    } catch (e) {}
  });

  ws.on('close', () => { state.wsClients = Math.max(0, state.wsClients - 1); });
  ws.on('error', () => {});

  try { ws.send('ready'); } catch (e) {}
});

const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (e) {} return; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
}, 25000);

function shutdown(sig) {
  console.log('[shutdown] ' + sig);
  clearInterval(heartbeat);
  try { wss.close(); } catch (e) {}
  server.close(() => {
    if (pool) pool.end().finally(() => process.exit(0));
    else process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, '0.0.0.0', () => {
  console.log('[boot] listening on ' + PORT);
  initDb();
});

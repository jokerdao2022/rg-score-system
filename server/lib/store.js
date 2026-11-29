'use strict';

module.exports = function createStore(pool) {
  return {
    async createMatch(m) {
      const now = Date.now();
      await pool.query(
        'INSERT INTO matches (id, name, type, status, config, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
        [m.id, m.name, m.type, 'draft', JSON.stringify(m.config || {}), now, now]
      );
      return m.id;
    },

    async listMatches() {
      const [rows] = await pool.query(
        'SELECT id, name, type, status, created_at FROM matches ORDER BY created_at DESC LIMIT 100'
      );
      return rows;
    },

    async getMatch(id) {
      const [rows] = await pool.query('SELECT * FROM matches WHERE id = ?', [id]);
      if (!rows.length) return null;
      const m = rows[0];
      try { m.config = JSON.parse(m.config || '{}'); } catch (e) { m.config = {}; }
      return m;
    },

    async setMatchStatus(id, status) {
      await pool.query('UPDATE matches SET status = ?, updated_at = ? WHERE id = ?', [status, Date.now(), id]);
    },

    async addJudge(j) {
      await pool.query(
        `INSERT INTO judges (id, match_id, seat, name, id_tail_enc, id_tail_iv, id_tail_tag, fail_count, locked_until, sort_order)
         VALUES (?,?,?,?,?,?,?,0,0,?)`,
        [j.id, j.matchId, j.seat, j.name, j.enc, j.iv, j.tag, j.sortOrder || 0]
      );
      return j.id;
    },

    async listJudges(matchId) {
      const [rows] = await pool.query(
        `SELECT id, match_id, seat, name, fail_count, locked_until, sort_order
         FROM judges WHERE match_id = ? ORDER BY sort_order ASC, seat ASC`,
        [matchId]
      );
      return rows;
    },

    async getJudge(id) {
      const [rows] = await pool.query('SELECT * FROM judges WHERE id = ?', [id]);
      return rows[0] || null;
    },

    async bumpFail(id) {
      await pool.query('UPDATE judges SET fail_count = fail_count + 1 WHERE id = ?', [id]);
      const j = await this.getJudge(id);
      return j ? j.fail_count : 0;
    },

    async resetFail(id) {
      await pool.query('UPDATE judges SET fail_count = 0 WHERE id = ?', [id]);
    },

    async addRoutine(r) {
      await pool.query(
        'INSERT INTO routines (id, match_id, seq, team, athlete, apparatus, status) VALUES (?,?,?,?,?,?,?)',
        [r.id, r.matchId, r.seq, r.team || '', r.athlete || '', r.apparatus || '', 'pending']
      );
      return r.id;
    },

    async listRoutines(matchId) {
      const [rows] = await pool.query(
        'SELECT id, seq, team, athlete, apparatus, status FROM routines WHERE match_id = ? ORDER BY seq ASC',
        [matchId]
      );
      return rows;
    },

    async createSession(s) {
      await pool.query(
        `INSERT INTO sessions (token, match_id, judge_id, openid, device, created_at, last_seen, revoked)
         VALUES (?,?,?,?,?,?,?,0)`,
        [s.token, s.matchId, s.judgeId, s.openid || '', s.device || '', Date.now(), Date.now()]
      );
      return s.token;
    },

    async getSession(token) {
      const [rows] = await pool.query('SELECT * FROM sessions WHERE token = ?', [token]);
      return rows[0] || null;
    },

    async touchSession(token) {
      await pool.query('UPDATE sessions SET last_seen = ? WHERE token = ?', [Date.now(), token]);
    },

    async findLiveSession(judgeId) {
      const [rows] = await pool.query(
        'SELECT * FROM sessions WHERE judge_id = ? AND revoked = 0 ORDER BY created_at DESC LIMIT 1',
        [judgeId]
      );
      return rows[0] || null;
    },

    async listActiveSessions(matchId) {
      const [rows] = await pool.query(
        'SELECT judge_id, openid, last_seen, revoked FROM sessions WHERE match_id = ? AND revoked = 0',
        [matchId]
      );
      return rows;
    },

    async revokeJudgeSessions(judgeId) {
      await pool.query('UPDATE sessions SET revoked = 1 WHERE judge_id = ? AND revoked = 0', [judgeId]);
    },

    async revokeSession(token) {
      await pool.query('UPDATE sessions SET revoked = 1 WHERE token = ?', [token]);
    },

    async appendEvent(e) {
      await pool.query(
        'INSERT INTO events (match_id, routine_id, type, actor, seat, payload, created_at) VALUES (?,?,?,?,?,?,?)',
        [e.matchId, e.routineId || null, e.type, e.actor || null, e.seat || null,
         e.payload ? JSON.stringify(e.payload) : null, Date.now()]
      );
    },

    async latestSubmission(matchId, routineId, seat) {
      const [rows] = await pool.query(
        `SELECT * FROM events
         WHERE match_id = ? AND routine_id = ? AND type = 'submission' AND seat = ?
         ORDER BY id DESC LIMIT 1`,
        [matchId, routineId, seat]
      );
      if (!rows.length) return null;
      const row = rows[0];
      try { row.payload = JSON.parse(row.payload || '{}'); } catch (e) { row.payload = {}; }
      return row;
    },

    async latestEvent(matchId, routineId, type) {
      const [rows] = await pool.query(
        `SELECT * FROM events
         WHERE match_id = ? AND routine_id = ? AND type = ?
         ORDER BY id DESC LIMIT 1`,
        [matchId, routineId, type]
      );
      if (!rows.length) return null;
      const row = rows[0];
      try { row.payload = JSON.parse(row.payload || '{}'); } catch (e) { row.payload = {}; }
      return row;
    },

    async listEvents(matchId, limit) {
      const [rows] = await pool.query(
        'SELECT * FROM events WHERE match_id = ? ORDER BY id DESC LIMIT ?',
        [matchId, limit || 200]
      );
      return rows;
    }
  };
};

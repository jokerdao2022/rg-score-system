'use strict';

const crypto = require('crypto');

const RAW = process.env.TOKEN_SECRET || 'dev-only-secret-change-before-real-match';
const KEY = crypto.createHash('sha256').update(RAW, 'utf8').digest();

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return {
    enc: enc.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64')
  };
}

function decrypt(rec) {
  if (!rec || !rec.enc) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(rec.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
    const out = Buffer.concat([
      decipher.update(Buffer.from(rec.enc, 'base64')),
      decipher.final()
    ]);
    return out.toString('utf8');
  } catch (e) {
    return null;
  }
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

function newId(prefix) {
  return (prefix || '') + crypto.randomBytes(8).toString('hex');
}

function signChallenge(judgeId, pos, ttlMs) {
  const exp = Date.now() + (ttlMs || 5 * 60 * 1000);
  const payload = judgeId + '|' + pos + '|' + exp;
  const sig = crypto.createHmac('sha256', KEY).update(payload).digest('base64url');
  return Buffer.from(payload, 'utf8').toString('base64url') + '.' + sig;
}

function readChallenge(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  let payload;
  try {
    payload = Buffer.from(parts[0], 'base64url').toString('utf8');
  } catch (e) {
    return null;
  }
  const expect = crypto.createHmac('sha256', KEY).update(payload).digest('base64url');
  if (expect !== parts[1]) return null;
  const seg = payload.split('|');
  if (seg.length !== 3) return null;
  const exp = Number(seg[2]);
  if (!exp || Date.now() > exp) return null;
  return { judgeId: seg[0], pos: Number(seg[1]) };
}

module.exports = { encrypt, decrypt, newToken, newId, signChallenge, readChallenge };

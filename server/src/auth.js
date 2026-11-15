/**
 * 口令哈希与 JWT（HS256）——全部用 Node 内置 crypto，无第三方库。
 * JWT 里带 token_version，改密码/踢下线时递增即可让旧 token 立刻失效。
 */
'use strict';

const crypto = require('crypto');

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s) {
  return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), Buffer.from(String(salt), 'hex'), 32).toString('hex');
}

function newSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function signJwt(payload, secret, ttlMs) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const nowSec = Math.floor(Date.now() / 1000);
  const body = Object.assign({ iat: nowSec, exp: nowSec + Math.floor(ttlMs / 1000) }, payload);
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(body));
  const sig = b64url(crypto.createHmac('sha256', secret).update(h + '.' + p).digest());
  return h + '.' + p + '.' + sig;
}

function verifyJwt(token, secret) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts;
    const expect = b64url(crypto.createHmac('sha256', secret).update(h + '.' + p).digest());
    if (!safeEqual(expect, s)) return null;
    const body = JSON.parse(fromB64url(p).toString('utf8'));
    if (!body.exp || body.exp * 1000 < Date.now()) return null;
    return body;
  } catch {
    return null;
  }
}

module.exports = { hashPassword, newSalt, safeEqual, signJwt, verifyJwt, b64url, fromB64url };

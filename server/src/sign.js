/**
 * 授权码签名：与客户端 main/license.js 的验签逻辑完全对齐。
 * 载荷 { v:1, email, mid, tier, iat } → base64url(payload) + '.' + base64url(sig)
 * 客户端内置公钥，离线也能验证；私钥只留在服务端，永不发给客户端。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(t, 'base64');
}

let cachedKey = null;

function loadPrivateKey() {
  if (cachedKey) return cachedKey;
  const candidates = [];
  if (process.env.DIANYOU_PRIVATE_PEM) {
    candidates.push({ kind: 'env', value: process.env.DIANYOU_PRIVATE_PEM.replace(/\\n/g, '\n') });
  }
  if (process.env.DIANYOU_KEY_FILE) candidates.push({ kind: 'file', value: process.env.DIANYOU_KEY_FILE });
  candidates.push({ kind: 'file', value: path.join(__dirname, '..', '..', 'keys', 'private.pem') });
  candidates.push({ kind: 'file', value: path.join(__dirname, '..', 'keys', 'private.pem') });

  for (const c of candidates) {
    try {
      const pem = c.kind === 'env' ? c.value : fs.readFileSync(c.value, 'utf8');
      cachedKey = crypto.createPrivateKey(pem);
      return cachedKey;
    } catch { /* 试下一个 */ }
  }
  throw new Error('找不到 Ed25519 私钥：请设置 DIANYOU_PRIVATE_PEM 或把 keys/private.pem 放到项目根目录');
}

/** 启动自检：私钥能签、公钥能验，避免上线后才发现签出的码客户端不认 */
function selfTest() {
  const priv = loadPrivateKey();
  const probe = Buffer.from('dianyou-selftest');
  const sig = crypto.sign(null, probe, priv);
  const pub = crypto.createPublicKey(priv);
  return crypto.verify(null, probe, pub, sig);
}

/**
 * @param {{email:string, mid:string, tier?:string, iat?:number}} p
 * @returns {{code:string, payload:object}}
 */
function makeLicense(p) {
  const payload = {
    v: 1,
    email: p.email,
    mid: String(p.mid).toUpperCase(),
    tier: p.tier || 'full',
    iat: p.iat || Date.now()
  };
  const msg = Buffer.from(JSON.stringify(payload));
  const sig = crypto.sign(null, msg, loadPrivateKey());
  return { code: b64url(msg) + '.' + b64url(sig), payload };
}

/** 服务端侧复核：签出来的码必须能被公钥验过（防止私钥/载荷写错） */
function verifyLicense(code) {
  try {
    const [p64, s64] = String(code).split('.');
    const priv = loadPrivateKey();
    const pub = crypto.createPublicKey(priv);
    const ok = crypto.verify(null, fromB64url(p64), pub, fromB64url(s64));
    return { ok, payload: ok ? JSON.parse(fromB64url(p64).toString('utf8')) : null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = { makeLicense, verifyLicense, selfTest, b64url, fromB64url };

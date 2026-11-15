/**
 * 数据层：Node 内置 node:sqlite（Node >= 22.5，零第三方依赖）。
 * 换到云上只是换个 DB_PATH，代码不用动；后续要上 MySQL/Postgres
 * 只需要替换本文件里导出的那几个函数。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DIANYOU_DB || path.join(__dirname, '..', 'data', 'dianyou.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  salt          TEXT NOT NULL,
  pwd_hash      TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'active',   -- active | banned
  note          TEXT,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS devices (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL,
  name       TEXT,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  revoked    INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, machine_id)
);

CREATE TABLE IF NOT EXISTS redeem_codes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code         TEXT NOT NULL UNIQUE,              -- 归一化后的兑换码（大写去分隔符）
  display      TEXT NOT NULL,                     -- 给用户看的形式 DY-XXXX-XXXX-XXXX
  tier         TEXT NOT NULL DEFAULT 'full',
  max_devices  INTEGER NOT NULL DEFAULT 1,
  batch        TEXT,
  note         TEXT,
  expires_at   INTEGER,
  revoked      INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS activations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code_id      INTEGER NOT NULL REFERENCES redeem_codes(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  machine_id   TEXT NOT NULL,
  device_id    INTEGER,
  license_code TEXT NOT NULL,                     -- 服务端签发的、客户端可离线验签的激活码
  tier         TEXT NOT NULL DEFAULT 'full',
  created_at   INTEGER NOT NULL,
  revoked      INTEGER NOT NULL DEFAULT 0,
  UNIQUE(code_id, machine_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor  TEXT,
  ip     TEXT,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_act_user ON activations(user_id);
CREATE INDEX IF NOT EXISTS idx_act_machine ON activations(machine_id);
CREATE INDEX IF NOT EXISTS idx_dev_user ON devices(user_id);
`);

const now = () => Date.now();

// ------------------------------------------------------------------ users
function createUser(email, salt, pwdHash, note) {
  const st = db.prepare('INSERT INTO users (email, salt, pwd_hash, created_at, note) VALUES (?,?,?,?,?)');
  const r = st.run(email, salt, pwdHash, now(), note || null);
  return getUserById(Number(r.lastInsertRowid));
}

function getUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

function getUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email) || null;
}

function listUsers(limit = 200) {
  return db.prepare(`
    SELECT u.id, u.email, u.status, u.note, u.created_at, u.last_login_at,
           (SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id AND d.revoked = 0) AS device_count,
           (SELECT COUNT(*) FROM activations a WHERE a.user_id = u.id AND a.revoked = 0) AS activation_count
    FROM users u ORDER BY u.id DESC LIMIT ?
  `).all(limit);
}

function touchLogin(id) {
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), id);
}

function bumpTokenVersion(id) {
  db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(id);
  return getUserById(id);
}

function setUserStatus(id, status) {
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
  return getUserById(id);
}

/** 客服重置密码：改完 token_version+1，旧登录态全部失效 */
function setPassword(id, salt, pwdHash) {
  db.prepare('UPDATE users SET salt = ?, pwd_hash = ?, token_version = token_version + 1 WHERE id = ?')
    .run(salt, pwdHash, id);
  return getUserById(id);
}

// ---------------------------------------------------------------- devices
function upsertDevice(userId, machineId, name) {
  const t = now();
  const row = db.prepare('SELECT * FROM devices WHERE user_id = ? AND machine_id = ?').get(userId, machineId);
  if (row) {
    db.prepare('UPDATE devices SET last_seen = ?, name = COALESCE(?, name), revoked = 0 WHERE id = ?')
      .run(t, name || null, row.id);
    return db.prepare('SELECT * FROM devices WHERE id = ?').get(row.id);
  }
  const r = db.prepare('INSERT INTO devices (user_id, machine_id, name, first_seen, last_seen) VALUES (?,?,?,?,?)')
    .run(userId, machineId, name || null, t, t);
  return db.prepare('SELECT * FROM devices WHERE id = ?').get(Number(r.lastInsertRowid));
}

function listDevices(userId) {
  return db.prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY last_seen DESC').all(userId);
}

function revokeDevice(userId, deviceId) {
  const row = db.prepare('SELECT * FROM devices WHERE id = ? AND user_id = ?').get(deviceId, userId);
  if (!row) return null;
  db.prepare('UPDATE devices SET revoked = 1 WHERE id = ?').run(deviceId);
  // 该设备对应的授权同时吊销（下次联网激活时客户端会被要求解绑）
  db.prepare('UPDATE activations SET revoked = 1 WHERE user_id = ? AND machine_id = ?').run(userId, row.machine_id);
  return row;
}

// ----------------------------------------------------------- redeem codes
function createRedeemCode(code, display, opts) {
  const o = opts || {};
  const r = db.prepare(`
    INSERT INTO redeem_codes (code, display, tier, max_devices, batch, note, expires_at, created_at)
    VALUES (?,?,?,?,?,?,?,?)
  `).run(
    code,
    display,
    o.tier || 'full',
    Number(o.maxDevices) || 1,
    o.batch || null,
    o.note || null,
    o.expiresAt || null,
    now()
  );
  return db.prepare('SELECT * FROM redeem_codes WHERE id = ?').get(Number(r.lastInsertRowid));
}

function getRedeemCode(code) {
  return db.prepare('SELECT * FROM redeem_codes WHERE code = ?').get(code) || null;
}

function listRedeemCodes(limit = 300) {
  return db.prepare(`
    SELECT c.*,
           (SELECT COUNT(*) FROM activations a WHERE a.code_id = c.id AND a.revoked = 0) AS used
    FROM redeem_codes c ORDER BY c.id DESC LIMIT ?
  `).all(limit);
}

function revokeRedeemCode(code) {
  const row = getRedeemCode(code);
  if (!row) return null;
  db.prepare('UPDATE redeem_codes SET revoked = 1 WHERE id = ?').run(row.id);
  db.prepare('UPDATE activations SET revoked = 1 WHERE code_id = ?').run(row.id);
  return row;
}

// ------------------------------------------------------------ activations
function getActivation(codeId, machineId) {
  return db.prepare('SELECT * FROM activations WHERE code_id = ? AND machine_id = ?').get(codeId, machineId) || null;
}

function countCodeDevices(codeId) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM activations WHERE code_id = ? AND revoked = 0').get(codeId);
  return Number(row ? row.n : 0);
}

function createActivation(codeId, userId, machineId, licenseCode, tier, deviceId) {
  const r = db.prepare(`
    INSERT INTO activations (code_id, user_id, machine_id, license_code, tier, created_at, device_id)
    VALUES (?,?,?,?,?,?,?)
  `).run(codeId, userId, machineId, licenseCode, tier || 'full', now(), deviceId || null);
  return db.prepare('SELECT * FROM activations WHERE id = ?').get(Number(r.lastInsertRowid));
}

function listActivationsByUser(userId) {
  return db.prepare(`
    SELECT a.*, c.display AS code_display FROM activations a
    JOIN redeem_codes c ON c.id = a.code_id
    WHERE a.user_id = ? ORDER BY a.id DESC
  `).all(userId);
}

function listActivations(limit = 300) {
  return db.prepare(`
    SELECT a.*, c.display AS code_display, u.email FROM activations a
    JOIN redeem_codes c ON c.id = a.code_id
    JOIN users u ON u.id = a.user_id
    ORDER BY a.id DESC LIMIT ?
  `).all(limit);
}

function revokeActivation(id) {
  const row = db.prepare('SELECT * FROM activations WHERE id = ?').get(id);
  if (!row) return null;
  db.prepare('UPDATE activations SET revoked = 1 WHERE id = ?').run(id);
  return row;
}

// ------------------------------------------------------------------ audit
function log(action, actor, ip, detail) {
  try {
    db.prepare('INSERT INTO audit_log (at, action, actor, ip, detail) VALUES (?,?,?,?,?)')
      .run(now(), action, actor || null, ip || null, detail ? String(detail).slice(0, 500) : null);
  } catch { /* 审计失败不影响主流程 */ }
}

function stats() {
  const one = (sql) => Number((db.prepare(sql).get() || {}).n || 0);
  return {
    users: one('SELECT COUNT(*) AS n FROM users'),
    devices: one('SELECT COUNT(*) AS n FROM devices WHERE revoked = 0'),
    codes: one('SELECT COUNT(*) AS n FROM redeem_codes'),
    codesUsed: one('SELECT COUNT(*) AS n FROM redeem_codes WHERE id IN (SELECT code_id FROM activations WHERE revoked = 0)'),
    activations: one('SELECT COUNT(*) AS n FROM activations WHERE revoked = 0')
  };
}

module.exports = {
  db, DB_PATH, now, stats,
  createUser, getUserById, getUserByEmail, listUsers, touchLogin, bumpTokenVersion, setUserStatus, setPassword,
  upsertDevice, listDevices, revokeDevice,
  createRedeemCode, getRedeemCode, listRedeemCodes, revokeRedeemCode,
  getActivation, countCodeDevices, createActivation, listActivationsByUser, listActivations, revokeActivation,
  log
};

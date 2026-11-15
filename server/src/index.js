/**
 * 点游服务端 · API
 *
 * 设计要点：
 *  - 客户端离线仍能验证授权：服务端只是用私钥「动态签发」绑定机器的激活码，
 *    签完客户端本地存着，断网照样能用。私钥永不下发。
 *  - 兑换码一次性核销 + 设备数上限，防止一个码传遍全网。
 *  - 全部零第三方依赖：node:http + node:sqlite + node:crypto。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { loadConfig } = require('./config');
const D = require('./db');
const { hashPassword, newSalt, safeEqual, signJwt, verifyJwt } = require('./auth');
const { makeLicense, verifyLicense, selfTest } = require('./sign');
const { send, sendText, cors, readJson, clientIp, makeLimiter } = require('./http');

const cfg = loadConfig();
const limit = makeLimiter();
const ADMIN_HTML = path.join(__dirname, '..', 'public', 'admin.html');

// ------------------------------------------------------------------ 工具
const okEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e));
const normEmail = (e) => String(e || '').trim().toLowerCase();

function normMachine(mid) {
  const s = String(mid || '').trim().toUpperCase().replace(/[^0-9A-Z_-]/g, '');
  return s.length >= 6 && s.length <= 64 ? s : '';
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 去掉 0/O/1/I 等易混字符
function randomBlock(n) {
  let out = '';
  const bytes = crypto.randomBytes(n);
  for (let i = 0; i < n; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}
function newRedeemCode() {
  const display = 'DY-' + randomBlock(4) + '-' + randomBlock(4) + '-' + randomBlock(4);
  return { display, code: display.replace(/-/g, '') };
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    status: u.status,
    createdAt: u.created_at,
    trialStartedAt: u.created_at,
    trialMs: cfg.trialMs
  };
}

function bearer(req) {
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

/** 校验登录态：token 有效 + 用户存在 + token_version 一致 + 未被封 */
function requireUser(req) {
  const payload = verifyJwt(bearer(req), cfg.jwtSecret);
  if (!payload || !payload.sub) {
    const e = new Error('登录已失效，请重新登录');
    e.status = 401;
    throw e;
  }
  const u = D.getUserById(Number(payload.sub));
  if (!u) { const e = new Error('账号不存在'); e.status = 401; throw e; }
  if (u.status !== 'active') { const e = new Error('账号已被停用，请联系客服'); e.status = 403; throw e; }
  if (Number(payload.ver) !== Number(u.token_version)) {
    const e = new Error('登录已失效，请重新登录');
    e.status = 401;
    throw e;
  }
  return u;
}

function issueToken(u) {
  return signJwt({ sub: u.id, email: u.email, ver: u.token_version }, cfg.jwtSecret, cfg.tokenTtlMs);
}

function requireAdmin(req, body) {
  const given = String(req.headers['x-admin-token'] || (body && body.token) || '');
  if (!given || !safeEqual(given, cfg.adminToken)) {
    const e = new Error('管理口令不正确');
    e.status = 401;
    throw e;
  }
}

// ------------------------------------------------------------------ 路由
const routes = [];
function route(method, pattern, handler, opts) {
  routes.push({ method, pattern, handler, opts: opts || {} });
}

// 健康检查（部署后先用它确认服务活着）
route('GET', '/api/v1/health', async () => ({
  ok: true,
  service: 'dianyou-server',
  version: '0.1.0',
  time: new Date().toISOString(),
  stats: D.stats()
}), { open: true });

// ---- 注册
route('POST', '/api/v1/auth/register', async ({ req, body }) => {
  limit('reg:' + clientIp(req), 10, 10 * 60 * 1000);
  const email = normEmail(body.email);
  const password = String(body.password || '');
  if (!okEmail(email)) { const e = new Error('邮箱格式不正确'); e.status = 400; throw e; }
  if (password.length < 6) { const e = new Error('密码至少 6 位'); e.status = 400; throw e; }
  if (D.getUserByEmail(email)) { const e = new Error('这个邮箱已经注册过了，直接登录即可'); e.status = 409; throw e; }

  const salt = newSalt();
  const u = D.createUser(email, salt, hashPassword(password, salt), body.note);
  const mid = normMachine(body.machineId);
  if (mid) D.upsertDevice(u.id, mid, String(body.deviceName || '').slice(0, 80) || null);
  D.log('register', email, clientIp(req));
  return { token: issueToken(u), user: publicUser(u) };
}, { open: true });

// ---- 登录
route('POST', '/api/v1/auth/login', async ({ req, body }) => {
  const ip = clientIp(req);
  const email = normEmail(body.email);
  limit('login:' + ip, 30, 10 * 60 * 1000);
  limit('login:' + email, 10, 10 * 60 * 1000);
  const u = D.getUserByEmail(email);
  if (!u) { const e = new Error('账号或密码不正确'); e.status = 401; throw e; }
  if (!safeEqual(hashPassword(String(body.password || ''), u.salt), u.pwd_hash)) {
    D.log('login_fail', email, ip);
    const e = new Error('账号或密码不正确'); e.status = 401; throw e;
  }
  if (u.status !== 'active') { const e = new Error('账号已被停用，请联系客服'); e.status = 403; throw e; }
  D.touchLogin(u.id);
  const mid = normMachine(body.machineId);
  if (mid) D.upsertDevice(u.id, mid, String(body.deviceName || '').slice(0, 80) || null);
  D.log('login', email, ip);
  return { token: issueToken(u), user: publicUser(u) };
}, { open: true });

// ---- 我是谁
route('GET', '/api/v1/me', async ({ req }) => {
  const u = requireUser(req);
  return {
    user: publicUser(u),
    devices: D.listDevices(u.id).map((d) => ({
      id: d.id, machineId: d.machine_id, name: d.name,
      firstSeen: d.first_seen, lastSeen: d.last_seen, revoked: !!d.revoked
    })),
    activations: D.listActivationsByUser(u.id).map((a) => ({
      id: a.id, machineId: a.machine_id, tier: a.tier,
      code: a.code_display, createdAt: a.created_at, revoked: !!a.revoked
    }))
  };
});

// ---- 全部下线
route('POST', '/api/v1/auth/logout-all', async ({ req }) => {
  const u = requireUser(req);
  const next = D.bumpTokenVersion(u.id);
  D.log('logout_all', u.email, clientIp(req));
  return { ok: true, token: issueToken(next) };
});

// ---- 设备列表 / 解绑
route('GET', '/api/v1/devices', async ({ req }) => {
  const u = requireUser(req);
  return {
    devices: D.listDevices(u.id).map((d) => ({
      id: d.id, machineId: d.machine_id, name: d.name,
      firstSeen: d.first_seen, lastSeen: d.last_seen, revoked: !!d.revoked
    }))
  };
});

route('POST', '/api/v1/devices/revoke', async ({ req, body }) => {
  const u = requireUser(req);
  const id = Number(body.deviceId);
  if (!id) { const e = new Error('缺少 deviceId'); e.status = 400; throw e; }
  const row = D.revokeDevice(u.id, id);
  if (!row) { const e = new Error('没找到这台设备'); e.status = 404; throw e; }
  D.log('device_revoke', u.email, clientIp(req), row.machine_id);
  return { ok: true, machineId: row.machine_id };
});

// ---- 用兑换码激活（核心接口）
route('POST', '/api/v1/activate', async ({ req, body }) => {
  const u = requireUser(req);
  limit('activate:' + u.id, 20, 10 * 60 * 1000);
  const mid = normMachine(body.machineId);
  if (!mid) { const e = new Error('机器码格式不对'); e.status = 400; throw e; }
  const codeKey = normCode(body.code);
  if (!codeKey) { const e = new Error('请填写兑换码'); e.status = 400; throw e; }

  const rc = D.getRedeemCode(codeKey);
  if (!rc) { const e = new Error('兑换码不存在，请核对后重试'); e.status = 404; throw e; }
  if (rc.revoked) { const e = new Error('兑换码已被作废，请联系客服'); e.status = 403; throw e; }
  if (rc.expires_at && rc.expires_at < Date.now()) { const e = new Error('兑换码已过期'); e.status = 410; throw e; }

  // 幂等：同一台机器重复提交同一个码，直接返回上次签的授权
  const exist = D.getActivation(rc.id, mid);
  if (exist && !exist.revoked) {
    return { ok: true, reused: true, licenseCode: exist.license_code, tier: exist.tier, email: u.email };
  }

  // 名额检查放在落设备之前：失败的尝试不该占用设备列表
  if (D.countCodeDevices(rc.id) >= rc.max_devices) {
    const e = new Error(`这个兑换码已绑定 ${rc.max_devices} 台设备，请先在「我的设备」里解绑旧设备`);
    e.status = 409;
    throw e;
  }

  const dev = D.upsertDevice(u.id, mid, String(body.deviceName || '').slice(0, 80) || null);
  const { code } = makeLicense({ email: u.email, mid, tier: rc.tier });
  const check = verifyLicense(code);
  if (!check.ok) { const e = new Error('签发失败，请稍后重试'); e.status = 500; throw e; }

  D.createActivation(rc.id, u.id, mid, code, rc.tier, dev.id);
  D.log('activate', u.email, clientIp(req), `${rc.display} → ${mid}`);
  return { ok: true, licenseCode: code, tier: rc.tier, email: u.email, code: rc.display };
});

// ---- 换机恢复：账号里已有授权，给新机器补签
route('POST', '/api/v1/license/rebind', async ({ req, body }) => {
  const u = requireUser(req);
  const mid = normMachine(body.machineId);
  if (!mid) { const e = new Error('机器码格式不对'); e.status = 400; throw e; }

  const mine = D.listActivationsByUser(u.id).filter((a) => !a.revoked);
  if (!mine.length) { const e = new Error('这个账号还没有购买记录'); e.status = 404; throw e; }

  const already = mine.find((a) => a.machine_id === mid);
  if (already) return { ok: true, reused: true, licenseCode: already.license_code, tier: already.tier };

  // 找一个还有设备名额的兑换码
  const rc = D.listRedeemCodes(500).find((c) => mine.some((a) => a.code_display === c.display)
    && !c.revoked && Number(c.used) < c.max_devices);
  if (!rc) {
    const e = new Error('可用于这台设备的授权名额已用完，请先在「我的设备」里解绑旧设备');
    e.status = 409;
    throw e;
  }

  const dev = D.upsertDevice(u.id, mid, String(body.deviceName || '').slice(0, 80) || null);
  const { code } = makeLicense({ email: u.email, mid, tier: rc.tier });
  D.createActivation(rc.id, u.id, mid, code, rc.tier, dev.id);
  D.log('rebind', u.email, clientIp(req), `${rc.display} → ${mid}`);
  return { ok: true, licenseCode: code, tier: rc.tier };
});

// ---- 查授权
route('GET', '/api/v1/license', async ({ req, url }) => {
  const u = requireUser(req);
  const mid = normMachine(url.searchParams.get('machineId'));
  const list = D.listActivationsByUser(u.id).filter((a) => !a.revoked);
  const hit = mid ? list.find((a) => a.machine_id === mid) : null;
  return {
    activated: !!hit,
    tier: hit ? hit.tier : null,
    licenseCode: hit ? hit.license_code : null,
    total: list.length
  };
});

// ------------------------------------------------------------- 管理后台
route('GET', '/admin', async ({ res }) => {
  const html = fs.readFileSync(ADMIN_HTML, 'utf8');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}, { raw: true, open: true });

route('POST', '/api/admin/login', async ({ req, body }) => {
  limit('admin:' + clientIp(req), 20, 10 * 60 * 1000);
  requireAdmin(req, body);
  return { ok: true, stats: D.stats() };
}, { open: true });

route('GET', '/api/admin/overview', async ({ req }) => {
  requireAdmin(req);
  return {
    stats: D.stats(),
    codes: D.listRedeemCodes(100),
    activations: D.listActivations(100),
    users: D.listUsers(100)
  };
});

route('POST', '/api/admin/codes', async ({ req, body }) => {
  requireAdmin(req);
  const count = Math.min(Math.max(Number(body.count) || 1, 1), 200);
  const maxDevices = Math.min(Math.max(Number(body.maxDevices) || cfg.defaultMaxDevices, 1), 10);
  const tier = String(body.tier || 'full');
  const note = String(body.note || '').slice(0, 120) || null;
  const batch = 'B' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const expiresAt = body.expiresDays ? Date.now() + Number(body.expiresDays) * 86400000 : null;

  const made = [];
  for (let i = 0; i < count; i += 1) {
    let c = newRedeemCode();
    let guard = 0;
    while (D.getRedeemCode(c.code) && guard < 5) { c = newRedeemCode(); guard += 1; }
    made.push(D.createRedeemCode(c.code, c.display, { tier, maxDevices, batch, note, expiresAt }));
  }
  D.log('codes_create', 'admin', clientIp(req), `count=${count} maxDevices=${maxDevices}`);
  return { ok: true, codes: made.map((c) => ({ display: c.display, maxDevices: c.max_devices, tier: c.tier })) };
});

route('POST', '/api/admin/codes/revoke', async ({ req, body }) => {
  requireAdmin(req);
  const row = D.revokeRedeemCode(normCode(body.code));
  if (!row) { const e = new Error('没找到这个兑换码'); e.status = 404; throw e; }
  D.log('codes_revoke', 'admin', clientIp(req), row.display);
  return { ok: true, code: row.display };
});

route('GET', '/api/admin/codes', async ({ req }) => {
  requireAdmin(req);
  return { codes: D.listRedeemCodes(300) };
});

route('GET', '/api/admin/users', async ({ req }) => {
  requireAdmin(req);
  return { users: D.listUsers(300) };
});

route('POST', '/api/admin/users/status', async ({ req, body }) => {
  requireAdmin(req);
  const id = Number(body.id);
  const status = body.status === 'banned' ? 'banned' : 'active';
  const u = D.setUserStatus(id, status);
  if (!u) { const e = new Error('没找到这个用户'); e.status = 404; throw e; }
  D.log('user_status', 'admin', clientIp(req), `${u.email} → ${status}`);
  return { ok: true, user: { id: u.id, email: u.email, status: u.status } };
});

route('POST', '/api/admin/users/password', async ({ req, body }) => {
  requireAdmin(req);
  const id = Number(body.id);
  const password = String(body.password || '');
  if (password.length < 6) { const e = new Error('新密码至少 6 位'); e.status = 400; throw e; }
  const salt = newSalt();
  const u = D.setPassword(id, salt, hashPassword(password, salt));
  if (!u) { const e = new Error('没找到这个用户'); e.status = 404; throw e; }
  D.log('user_password', 'admin', clientIp(req), u.email);
  return { ok: true, user: { id: u.id, email: u.email } };
});

route('GET', '/api/admin/activations', async ({ req }) => {
  requireAdmin(req);
  return { activations: D.listActivations(300) };
});

route('POST', '/api/admin/activations/revoke', async ({ req, body }) => {
  requireAdmin(req);
  const row = D.revokeActivation(Number(body.id));
  if (!row) { const e = new Error('没找到这条授权'); e.status = 404; throw e; }
  D.log('activation_revoke', 'admin', clientIp(req), `${row.machine_id}`);
  return { ok: true };
});

// ------------------------------------------------------------------ 匹配
function match(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    if (r.pattern === pathname) return r;
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') {
    cors(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  const hit = match(req.method, pathname);
  if (!hit) return send(res, 404, { ok: false, error: '接口不存在' });

  try {
    cors(req, res);
    const body = req.method === 'POST' ? await readJson(req) : {};
    const out = await hit.handler({ req, res, body, url, pathname });
    if (hit.opts.raw) return; // 处理函数自己写了响应
    if (out === undefined) return send(res, 200, { ok: true });
    return send(res, 200, out);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[500]', req.method, pathname, err);
    return send(res, status, { ok: false, error: err.message || '服务异常' });
  }
});

server.listen(cfg.port, cfg.host, () => {
  let keyOk = false;
  try { keyOk = selfTest(); } catch (e) { console.error('[签名私钥] ' + e.message); }
  console.log('点游服务端已启动');
  console.log('  监听:   http://' + cfg.host + ':' + cfg.port);
  console.log('  数据库: ' + D.DB_PATH);
  console.log('  私钥:   ' + (keyOk ? '已加载，自检通过' : '不可用（激活接口会失败）'));
  console.log('  管理台: http://127.0.0.1:' + cfg.port + '/admin   口令: ' + cfg.adminToken);
});

module.exports = server;

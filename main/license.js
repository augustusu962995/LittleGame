'use strict';

/**
 * 免费开源版 · 授权兼容层
 * ------------------------------------------------------------------
 * 点游自 v1.20.23 起完全免费、开源，无需注册、无需激活码、无试用期限，
 * 赞助完全自愿（不赞助也能使用全部功能）。
 *
 * 这里保留旧版接口，仅用于：
 *  · 兼容老用户本机已有的 license.key（不做任何清理，不影响使用）；
 *  · 兼容 server/ 下历史授权服务端的回归测试。
 * FREE_MODE=true 时所有门禁判定直接放行，不再写试用槽、不再联网复核。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cloud = require('./cloud');

/** 免费开源版：所有授权门禁一律放行 */
const FREE_MODE = true;

// Electron 用的是 BoringSSL，crypto.verify() 验 Ed25519 会直接返回 false，
// 导致打包版永远判「未激活」。这里改用纯 JS 实现，签名与旧激活码完全兼容。
let nacl = null;
try { nacl = require('tweetnacl'); } catch { nacl = null; }

function deviceName() {
  try { return String(os.hostname() || '').slice(0, 60) || null; } catch { return null; }
}

// 注册表读写走 advapi32 原生 API（不调 reg.exe：更快，也不弹黑窗口）
let koffi = null;
try { koffi = require('koffi'); } catch { koffi = null; }

const HKLM = 0x80000002n;
const HKCU = 0x80000001n;
const RRf_RT_REG_SZ = 2;
const KEY_SET_VALUE = 0x0002;
const KEY_QUERY_VALUE = 0x0001;

let advapi = null;
let advapiFns = null;
function adv() {
  if (advapiFns) return advapiFns;
  if (!koffi || process.platform !== 'win32') return null;
  try {
    advapi = koffi.load('advapi32.dll');
    advapiFns = {
      get: advapi.func('long __stdcall RegGetValueW(uintptr_t hkey, const wchar_t *sub, const wchar_t *name, uint32_t flags, void *type, void *data, void *len)'),
      open: advapi.func('long __stdcall RegCreateKeyExW(uintptr_t hkey, const wchar_t *sub, uint32_t reserved, void *cls, uint32_t opts, uint32_t sam, void *sec, void *phk, void *disp)'),
      set: advapi.func('long __stdcall RegSetValueExW(uintptr_t hkey, const wchar_t *name, uint32_t reserved, uint32_t type, const wchar_t *data, uint32_t cb)'),
      close: advapi.func('long __stdcall RegCloseKey(uintptr_t hkey)')
    };
  } catch { advapiFns = null; }
  return advapiFns;
}

function regReadString(root, subKey, name) {
  const fns = adv();
  if (!fns) return '';
  try {
    const buf = Buffer.alloc(2048);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(buf.length, 0); // 输入：缓冲区字节容量
    const rc = fns.get(root, subKey, name, RRf_RT_REG_SZ, Buffer.alloc(4), buf, lenBuf);
    if (rc !== 0) return '';
    // 修复：RegGetValueW 把实际写入的字节数回填到 lenBuf，必须从这里读，
    // 而不是误用 buf.readUInt32LE(0)（那读的是字符串前两个字符的 UTF-16 字节）。
    const byteLen = lenBuf.readUInt32LE(0);
    return buf.toString('utf16le', 0, Math.max(0, byteLen - 2)); // 去掉结尾 \0
  } catch { return ''; }
}

function regWriteString(root, subKey, name, value) {
  const fns = adv();
  if (!fns) return false;
  try {
    const phk = Buffer.alloc(8);
    const rc = fns.open(root, subKey, 0, null, 0, KEY_SET_VALUE, null, phk, null);
    if (rc !== 0) return false;
    const hKey = phk.readBigUInt64LE(0);
    const w = Buffer.from(String(value) + '\0', 'utf16le');
    fns.set(hKey, name, 0, 1, String(value), w.length);
    fns.close(hKey);
    return true;
  } catch { return false; }
}

const TRIAL_MS = 24 * 60 * 60 * 1000; // 24 小时

// Ed25519 公钥分段乱序存放（提高直接改包的门槛；完整防线在字节码编译）
const PK_P = ['302a3005', '06032b65', '70032100'];
const PK_R = ['5f2048f0', 'e5b46642', 'e0c6c8c0', '15a9a26d'];
const PK_Q = ['bb0ad16b', 'fd433908', 'e28fe669', 'd2305f82'];

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}
function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest();
}

// ---------------------------------------------------------------- 机器码
function readRegMachineGuid() {
  return regReadString(HKLM, 'SOFTWARE\\Microsoft\\Cryptography', 'MachineGuid');
}

let machineIdCache = null;
function machineId() {
  if (machineIdCache) return machineIdCache;
  const parts = [readRegMachineGuid(), os.hostname(), os.platform()];
  machineIdCache = sha256(parts.join('|') + '|dianyou-mid-v1').toString('hex').slice(0, 24).toUpperCase();
  return machineIdCache;
}

// ---------------------------------------------------------------- 分布式试用存储
function obfKey() {
  // 混淆密钥与机器绑定：拷贝到别的机器读不出有效数据
  return sha256('lg-obf|' + machineId());
}
function encPayload(obj) {
  const key = obfKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return b64url(Buffer.concat([iv, cipher.getAuthTag(), data]));
}
function decPayload(s) {
  try {
    const raw = fromB64url(s);
    const key = obfKey();
    const iv = raw.subarray(0, 12), tag = raw.subarray(12, 28), data = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'));
  } catch { return null; }
}

/**
 * 试用状态分散写在多个位置，交叉校验：
 *   · firstRun 取所有副本里的最小值（删掉一部分不会让试用变长）
 *   · lastSeen 取所有副本里的最大值（把系统时间调回去也不会让试用变长）
 * 路径分段拼接，避免在打包产物里被直接搜出来批量删除。
 */
function trialSlots(dataDir) {
  // 自动化测试沙箱：只看当前 dataDir，避免和本机真实账号互相干扰（生产不会开）
  if (process.env.DIANYOU_SANDBOX === '1') {
    return { files: [path.join(dataDir, 'license' + '.dat')], regs: [] };
  }
  const appData = process.env.APPDATA || os.homedir();
  const local = process.env.LOCALAPPDATA || appData;
  const profile = os.homedir();
  const programData = process.env.PROGRAMDATA || path.join(profile, 'AppData', 'Local');
  const publicDir = process.env.PUBLIC || path.join(profile, 'AppData', 'Local');
  const tmp = os.tmpdir();
  const P = (...parts) => path.join(...parts);
  return {
    files: [
      P(dataDir, 'license' + '.dat'),
      P(appData, '.lg' + 'cache', 'lcache' + '.bin'),
      P(local, 'Dian' + 'You', 'state' + '.bin'),
      P(tmp, '.lg-' + 't', 't' + '.bin'),
      P(profile, '.dian' + 'you_state'),
      P(programData, 'Dian' + 'You', 'state' + '.bin'),
      // 公共目录：不随用户配置一起被清掉
      P(publicDir, 'Dian' + 'You', 's' + '.bin')
    ],
    regs: [
      [HKCU, 'Software\\LittleGame', 'Id'],
      [HKCU, 'Software\\LittleGame', 'M'],
      [HKCU, 'Software\\DianYouState', 'S']
    ]
  };
}

function writeTrialSlots(dataDir, st) {
  const blob = encPayload(st);
  const slots = trialSlots(dataDir);
  for (const p of slots.files) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, blob, 'utf8');
    } catch { /* 某个位置写不了就跳过，其余副本仍在 */ }
  }
  for (const [root, sub, name] of slots.regs) {
    try { regWriteString(root, sub, name, blob); } catch { /* 忽略 */ }
  }
}

function readTrialSlots(dataDir) {
  const slots = trialSlots(dataDir);
  const blobs = [];
  for (const p of slots.files) {
    try { blobs.push(fs.readFileSync(p, 'utf8')); } catch { /* 位置不存在 */ }
  }
  for (const [root, sub, name] of slots.regs) {
    const b = regReadString(root, sub, name);
    if (b) blobs.push(b);
  }
  let firstRun = null, lastSeen = 0, email = null, salt = null, pwdHash = null;
  for (const blob of blobs) {
    const st = decPayload(blob);
    if (!st) continue;
    if (Number.isFinite(st.firstRun)) {
      firstRun = firstRun === null ? st.firstRun : Math.min(firstRun, st.firstRun);
    }
    if (Number.isFinite(st.lastSeen)) lastSeen = Math.max(lastSeen, st.lastSeen);
    if (!email && st.email) email = st.email;
    if (!salt && st.salt) salt = st.salt;
    if (!pwdHash && st.pwdHash) pwdHash = st.pwdHash;
  }
  return { firstRun, lastSeen, email, salt, pwdHash };
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), Buffer.from(String(salt), 'hex'), 32).toString('hex');
}

// ---------------------------------------------------------------- 激活码
function derivePem() {
  const raw = PK_Q[0] + PK_Q[1] + PK_Q[2] + PK_Q[3] + PK_R[0] + PK_R[1] + PK_R[2] + PK_R[3];
  const full = PK_P[0] + PK_P[1] + PK_P[2] + raw;
  try {
    return crypto.createPublicKey({ key: Buffer.from(full, 'hex'), format: 'der', type: 'spki' });
  } catch { return null; }
}

/** SPKI 前缀 302a300506032b6570032100 之后的 32 字节就是原始公钥 */
function pubKeyRaw() {
  return Buffer.from(PK_Q.join('') + PK_R.join(''), 'hex');
}

/** Ed25519 验签：优先纯 JS，拿不到再退回 openssl 实现 */
function edVerify(msg, sig) {
  const m = Buffer.isBuffer(msg) ? msg : Buffer.from(msg);
  const g = Buffer.isBuffer(sig) ? sig : Buffer.from(sig);
  if (!m || !g || g.length !== 64) return false;
  if (nacl) {
    try {
      return nacl.sign.detached.verify(new Uint8Array(m), new Uint8Array(g), new Uint8Array(pubKeyRaw()));
    } catch { return false; }
  }
  const key = derivePem();
  if (!key) return false;
  try { return crypto.verify(null, m, key, g); } catch { return false; }
}

function verifyCode(code, email) {
  try {
    const [p64, s64] = String(code || '').trim().split('.');
    if (!p64 || !s64) return { ok: false, error: '激活码格式不对' };
    const payload = JSON.parse(fromB64url(p64).toString('utf8'));
    if (!payload || payload.v !== 1 || !payload.mid) return { ok: false, error: '激活码内容无效' };
    if (String(payload.mid).toUpperCase() !== machineId()) return { ok: false, error: '激活码与本机不匹配（机器码不一致）' };
    if (email && payload.email && String(payload.email).toLowerCase() !== String(email).toLowerCase()) {
      return { ok: false, error: '激活码与注册邮箱不一致' };
    }
    if (!edVerify(fromB64url(p64), fromB64url(s64))) {
      return { ok: false, error: '激活码签名无效（已篡改或伪造）' };
    }
    return { ok: true, email: payload.email || email, tier: payload.tier || 'full' };
  } catch (err) {
    return { ok: false, error: '激活码解析失败：' + err.message };
  }
}

// ---------------------------------------------------------------- 状态管理
const stateCache = { dataDir: null, state: null };

/** 完整性清单等内部签名复用同一把公钥 */
function verifyDetached(data, sig) {
  return edVerify(Buffer.from(data), Buffer.from(sig));
}

/**
 * 不信任任何内存里的布尔值：每次都拿激活码重新验签。
 * 好处是把 `licensed = true` 改成 true 没用——签名对不上照样锁；
 * 想绕过必须改签名校验本身，而它在字节码里。
 */
function verifyNow(dataDir) {
  if (FREE_MODE) return { ok: true, email: null };
  const st = state(dataDir);
  let code = null;
  let email = st.email;
  try {
    const lic = JSON.parse(fs.readFileSync(path.join(dataDir, 'license.key'), 'utf8'));
    if (lic && lic.code) { code = lic.code; email = lic.email || email; }
  } catch { /* 文件不在就看内存里的 */ }
  if (!code && st.savedCode) code = st.savedCode;
  if (!code) return { ok: false, email: null };
  const v = verifyCode(code, email);
  return { ok: v.ok, email: v.email || null };
}

function loadState(dataDir) {
  const saved = readTrialSlots(dataDir);
  const st = {
    firstRun: saved.firstRun,
    lastSeen: saved.lastSeen || 0,
    email: saved.email || null,
    salt: saved.salt || null,
    pwdHash: saved.pwdHash || null,
    licensed: false,
    licenseEmail: null,
    savedCode: null
  };
  // 已激活记录单独存（激活即永久）
  try {
    const lic = JSON.parse(fs.readFileSync(path.join(dataDir, 'license.key'), 'utf8'));
    if (lic && lic.code) {
      const v = verifyCode(lic.code, lic.email || st.email);
      if (v.ok) { st.licensed = true; st.licenseEmail = v.email; st.savedCode = lic.code; }
    }
  } catch { /* 未激活 */ }
  return st;
}

function state(dataDir) {
  if (stateCache.dataDir === dataDir && stateCache.state) return stateCache.state;
  const st = loadState(dataDir);
  stateCache.dataDir = dataDir;
  stateCache.state = st;
  return st;
}

function persist(dataDir, st) {
  writeTrialSlots(dataDir, {
    firstRun: st.firstRun,
    lastSeen: Math.max(Number(st.lastSeen) || 0, Date.now()),
    email: st.email,
    salt: st.salt,
    pwdHash: st.pwdHash
  });
  if (st.licensed) {
    try {
      fs.writeFileSync(path.join(dataDir, 'license.key'),
        JSON.stringify({ email: st.licenseEmail, code: st.savedCode || '' }), 'utf8');
    } catch { /* ignore */ }
  }
  stateCache.dataDir = dataDir;
  stateCache.state = st;
  return st;
}

function saveState(dataDir, patch) {
  return persist(dataDir, Object.assign(state(dataDir), patch));
}

/**
 * 计算「现在」：取系统时间与历史最大已见时间的较大者。
 * 即使把系统时钟调回注册当天，试用也不会被延长。
 */
function effectiveNow(st) {
  return Math.max(Date.now(), Number(st && st.lastSeen) || 0);
}

/** 心跳：持续记录最大已见时间，防止改系统时间绕过试用 */
function touch(dataDir) {
  if (FREE_MODE) return Date.now();
  const st = state(dataDir);
  const now = effectiveNow(st);
  if (now > (Number(st.lastSeen) || 0)) {
    st.lastSeen = now;
    persist(dataDir, st);
  }
  return now;
}

/** @returns {'licensed'|'trial'|'locked'} 免费版恒为 licensed */
function mode(dataDir) {
  if (FREE_MODE) return 'licensed';
  // 测试用：本地开发验证 UI 时跳过试用锁（只在明确设置该变量时生效）
  if (process.env.DIANYOU_TEST_UI) return 'licensed';
  const st = state(dataDir);
  // 已激活：每次都重新验签，不认内存里的 licensed 标志
  if (st.licensed && verifyNow(dataDir).ok) return 'licensed';
  if (st.firstRun && effectiveNow(st) - st.firstRun < TRIAL_MS) return 'trial';
  return 'locked';
}

function remainingMs(dataDir) {
  if (FREE_MODE) return 0;
  const st = state(dataDir);
  if (st.licensed || !st.firstRun) return 0;
  return Math.max(0, TRIAL_MS - (effectiveNow(st) - st.firstRun));
}

// ------------------------------------------------------------ 本机账号（离线兜底）
function localRegister(dataDir, email, password) {
  email = String(email || '').trim().toLowerCase();
  const st = state(dataDir);
  if (st.email && st.email !== email) {
    return { ok: false, error: '本机已注册过账号（' + st.email + '），请用原账号登录' };
  }
  // 已注册过同一邮箱时必须验证原密码，防止换个密码重复注册重置试用
  if (st.pwdHash && hashPassword(password, st.salt) !== st.pwdHash) {
    return { ok: false, error: '密码不正确，请用原密码登录' };
  }
  const salt = st.salt || crypto.randomBytes(16).toString('hex');
  saveState(dataDir, {
    email,
    firstRun: st.firstRun || Date.now(),
    lastSeen: Math.max(Number(st.lastSeen) || 0, Date.now()),
    salt,
    pwdHash: hashPassword(password, salt)
  });
  return { ok: true, mode: mode(dataDir), remainingMs: remainingMs(dataDir) };
}

/**
 * 注册：先走云端（账号是全平台统一的），云端连不上才退回本机注册。
 * 这样断网用户也能开始 24 小时试用，不会卡在门口。
 */
async function register(dataDir, email, password) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: '邮箱格式不正确' };
  if (!password || String(password).length < 6) return { ok: false, error: '密码至少 6 位' };

  // 先做本机校验：本机已注册过别的邮箱就直接拒绝，别在服务端留下孤儿账号
  const st0 = state(dataDir);
  if (st0.email && st0.email !== email) {
    return { ok: false, error: '本机已注册过账号（' + st0.email + '），请用原账号登录' };
  }
  if (st0.pwdHash && hashPassword(password, st0.salt) !== st0.pwdHash) {
    return { ok: false, error: '密码不正确，请用原密码登录' };
  }

  let online = false;
  try {
    const r = await cloud.register(dataDir, email, password, machineId(), deviceName());
    cloud.saveSession(dataDir, r.token, r.user.email);
    online = true;
  } catch (err) {
    if (!err.offline) return { ok: false, error: err.message };
  }

  const local = localRegister(dataDir, email, password);
  if (!local.ok) return local;
  return Object.assign(local, { online });
}

/** 登录：云端优先，断网时回退本机校验 */
async function login(dataDir, email, password) {
  email = String(email || '').trim().toLowerCase();
  if (!email || !password) return { ok: false, error: '请填写邮箱和密码' };

  let online = false;
  let cloudReason = null;
  try {
    const r = await cloud.login(dataDir, email, password, machineId(), deviceName());
    cloud.saveSession(dataDir, r.token, r.user.email);
    const st = state(dataDir);
    // 换机登录：本地没有注册记录时，用云端账号把本机账号补上（试用起点按云端账号算）
    if (!st.email || st.email !== email) {
      const salt = st.salt || crypto.randomBytes(16).toString('hex');
      saveState(dataDir, {
        email,
        salt,
        pwdHash: st.pwdHash || hashPassword(password, salt),
        firstRun: st.firstRun || Date.now(),
        lastSeen: Math.max(Number(st.lastSeen) || 0, Date.now())
      });
    }
    online = true;
    return { ok: true, email, mode: mode(dataDir), remainingMs: remainingMs(dataDir), online };
  } catch (err) {
    // 网络问题或服务端不认这个账号（老版本在本机注册过、服务端还没同步）→ 都走本机兜底
    if (!err.offline && err.status !== 401) return { ok: false, error: err.message };
    cloudReason = err.message;
  }

  const st = state(dataDir);
  if (!st.email) return { ok: false, error: cloudReason || '连不上服务器，且本机没有注册过账号' };
  if (email !== st.email) return { ok: false, error: '账号不正确' };
  if (!st.pwdHash || !st.salt || hashPassword(password, st.salt) !== st.pwdHash) {
    return { ok: false, error: '密码不正确' };
  }
  return {
    ok: true,
    email: st.email,
    mode: mode(dataDir),
    remainingMs: remainingMs(dataDir),
    online,
    // 本机校验通过但服务端不认：提示用户联网后重新注册/联系客服重置，不影响当前使用
    needsCloudSync: !!cloudReason
  };
}

function storeLicense(dataDir, code, email, tier) {
  const st = state(dataDir);
  const v = verifyCode(code, email);
  if (!v.ok) return v;
  st.licensed = true;
  st.licenseEmail = v.email || email;
  st.savedCode = String(code || '').trim();
  const patch = {};
  if (!st.email && email) patch.email = String(email).toLowerCase();
  saveState(dataDir, patch);
  if (tier) st.tier = tier;
  return { ok: true, email: st.licenseEmail, tier };
}

/**
 * 激活：
 *  · 带「.」的是旧版离线激活码（直接本地验签，不需要联网）；
 *  · 其他的是兑换码（DY-XXXX-XXXX-XXXX），需要已登录账号 + 联网核销，
 *    服务端按本机机器码动态签发激活码，签完存本地，之后断网照样能用。
 */
async function activate(dataDir, code) {
  const raw = String(code || '').trim();
  if (!raw) return { ok: false, error: '请填写兑换码或激活码' };

  if (raw.includes('.')) {
    const st = state(dataDir);
    const r = storeLicense(dataDir, raw, st.email, null);
    if (r.ok) r.online = false;
    return r;
  }

  const sess = cloud.getSession(dataDir);
  if (!sess || !sess.token) {
    return { ok: false, error: '兑换码需要先登录账号再核销，请点上面的「用密码登录」' };
  }

  try {
    const r = await cloud.activate(dataDir, sess.token, raw, machineId(), deviceName());
    const saved = storeLicense(dataDir, r.licenseCode, r.email || sess.email, r.tier);
    if (!saved.ok) return { ok: false, error: '服务端返回的激活码验证失败：' + saved.error };
    return { ok: true, email: saved.email, tier: r.tier, online: true, reused: !!r.reused };
  } catch (err) {
    if (err.offline) {
      // 断网：本地已有有效授权就按已激活处理，不折腾用户
      if (verifyNow(dataDir).ok) return { ok: true, email: state(dataDir).licenseEmail, online: false };
      return { ok: false, error: '兑换码需要联网核销，请连上网后重试' };
    }
    if (err.status === 401) cloud.clearSession(dataDir);
    return { ok: false, error: err.message };
  }
}

/**
 * 在线复核：登录态存在时向服务端确认这台机器还有效。
 * 服务端明确说没有授权（退款/作废/解绑）→ 清掉本地授权；
 * 连不上 → 什么都不做，绝不影响已激活用户。
 */
async function revalidate(dataDir) {
  if (FREE_MODE) return { ok: true, skipped: '免费版' };
  const sess = cloud.getSession(dataDir);
  if (!sess || !sess.token) return { ok: true, skipped: '未登录' };
  if (!verifyNow(dataDir).ok) return { ok: true, skipped: '本机未激活' };
  try {
    const r = await cloud.licenseOf(dataDir, sess.token, machineId());
    if (r.activated === false) {
      const st = state(dataDir);
      st.licensed = false;
      st.savedCode = null;
      st.licenseEmail = null;
      try { fs.unlinkSync(path.join(dataDir, 'license.key')); } catch { /* 没有就算了 */ }
      saveState(dataDir, {});
      return { ok: true, revoked: true };
    }
    return { ok: true, activated: true };
  } catch (err) {
    if (err.status === 401) cloud.clearSession(dataDir);
    return { ok: true, skipped: err.message };
  }
}

/** 换机恢复：账号买过，但本机没授权 → 自动补签 */
async function restoreOnThisMachine(dataDir) {
  if (FREE_MODE) return { ok: true, free: true };
  const sess = cloud.getSession(dataDir);
  if (!sess || !sess.token) return { ok: false, error: '请先登录账号' };
  try {
    const r = await cloud.rebind(dataDir, sess.token, machineId(), deviceName());
    const saved = storeLicense(dataDir, r.licenseCode, r.email || sess.email, r.tier);
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, email: saved.email, tier: r.tier };
  } catch (err) {
    return { ok: false, error: err.message, offline: !!err.offline };
  }
}

function cloudInfo(dataDir) {
  const sess = cloud.getSession(dataDir);
  return {
    api: cloud.baseUrl(dataDir),
    loggedIn: !!(sess && sess.token),
    email: sess ? sess.email : null
  };
}

module.exports = {
  FREE_MODE, machineId, register, login, activate, touch, state, mode, remainingMs, TRIAL_MS,
  verifyNow, verifyDetached, revalidate, restoreOnThisMachine, cloudInfo
};

/**
 * 云端接口客户端（账号 / 兑换码激活 / 设备绑定）
 * ------------------------------------------------------------------
 * 设计原则：服务端只做「在线核销 + 动态签码」，签发出来的激活码
 * 仍然由客户端本地验签，所以断网、服务端临时挂掉都不影响已激活用户。
 *
 * 服务端地址优先级：环境变量 DIANYOU_API > data/cloud.json 里的 api > 默认本地。
 * 上线时把 DEFAULT_BASE 换成你的域名即可。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_BASE = 'http://127.0.0.1:8787';

function readConf(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, 'cloud.json'), 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeConf(dataDir, patch) {
  const next = Object.assign(readConf(dataDir), patch);
  try {
    fs.writeFileSync(path.join(dataDir, 'cloud.json'), JSON.stringify(next, null, 2), 'utf8');
  } catch { /* 只读目录忽略 */ }
  return next;
}

function baseUrl(dataDir) {
  if (process.env.DIANYOU_API) return String(process.env.DIANYOU_API).replace(/\/+$/, '');
  const c = readConf(dataDir);
  return String(c.api || DEFAULT_BASE).replace(/\/+$/, '');
}

function getSession(dataDir) {
  const c = readConf(dataDir);
  if (!c.token) return null;
  // token 过期时间在 JWT 里，这里只做简单的 30 天兜底
  if (c.at && Date.now() - c.at > 30 * 24 * 3600 * 1000) return null;
  return { token: c.token, email: c.email || null, at: c.at || 0 };
}

function saveSession(dataDir, token, email) {
  writeConf(dataDir, { token, email, at: Date.now() });
}

function clearSession(dataDir) {
  const c = readConf(dataDir);
  delete c.token;
  delete c.email;
  delete c.at;
  try {
    fs.writeFileSync(path.join(dataDir, 'cloud.json'), JSON.stringify(c, null, 2), 'utf8');
  } catch { /* ignore */ }
}

class CloudError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'CloudError';
    this.status = status || 0;
    this.offline = status === 0;
  }
}

async function request(dataDir, pathname, opts) {
  const o = opts || {};
  const url = baseUrl(dataDir) + pathname;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs || 9000);
  try {
    const r = await fetch(url, {
      method: o.method || 'GET',
      headers: Object.assign(
        { 'content-type': 'application/json' },
        o.token ? { authorization: 'Bearer ' + o.token } : {}
      ),
      body: o.body ? JSON.stringify(o.body) : undefined,
      signal: ctrl.signal
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) {
      throw new CloudError(data.error || ('服务返回 HTTP ' + r.status), r.status);
    }
    return data;
  } catch (err) {
    if (err instanceof CloudError) throw err;
    // 网络层错误：超时 / 连不上 / DNS / TLS
    throw new CloudError('连不上激活服务器，请检查网络后重试', 0);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  CloudError,
  baseUrl,
  getSession,
  saveSession,
  clearSession,

  health: (dataDir) => request(dataDir, '/api/v1/health', { timeoutMs: 4000 }),

  register: (dataDir, email, password, machineId, deviceName) =>
    request(dataDir, '/api/v1/auth/register', {
      method: 'POST',
      body: { email, password, machineId, deviceName }
    }),

  login: (dataDir, email, password, machineId, deviceName) =>
    request(dataDir, '/api/v1/auth/login', {
      method: 'POST',
      body: { email, password, machineId, deviceName }
    }),

  me: (dataDir, token) => request(dataDir, '/api/v1/me', { token }),

  /** 兑换码激活：服务端校验名额并签发绑定本机的激活码 */
  activate: (dataDir, token, code, machineId, deviceName) =>
    request(dataDir, '/api/v1/activate', {
      method: 'POST',
      token,
      body: { code, machineId, deviceName }
    }),

  /** 换机恢复：账号里已有授权，给新机器补签 */
  rebind: (dataDir, token, machineId, deviceName) =>
    request(dataDir, '/api/v1/license/rebind', {
      method: 'POST',
      token,
      body: { machineId, deviceName }
    }),

  licenseOf: (dataDir, token, machineId) =>
    request(dataDir, '/api/v1/license?machineId=' + encodeURIComponent(machineId || ''), { token, timeoutMs: 6000 }),

  devices: (dataDir, token) => request(dataDir, '/api/v1/devices', { token }),
  revokeDevice: (dataDir, token, deviceId) =>
    request(dataDir, '/api/v1/devices/revoke', { method: 'POST', token, body: { deviceId } }),

  setApi: (dataDir, api) => writeConf(dataDir, { api })
};

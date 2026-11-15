'use strict';

/**
 * 平台连接器公共工具。
 * 原则：只读本机文件 / 官方公开 API，不登录账号、不读取凭据、不访问破解站、
 *       也不调用注册表查询程序（在部分安全策略下会被拦截）。
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}
function dirExists(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}
function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}
function listDir(p) {
  try { return fs.readdirSync(p); } catch { return []; }
}

/** Windows 自带 curl，避免 Node https 在代理/TLS 环境下卡住 */
function curlPath() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const full = path.join(root, 'System32', 'curl.exe');
  return fileExists(full) ? full : 'curl.exe';
}

function curlArgs(url, timeoutMs) {
  return ['-sS', '-L', '--ssl-no-revoke', '--max-time', String(Math.ceil(timeoutMs / 1000)),
    '-A', UA, url];
}
const UA = 'LittleGame/1.9 (+local library indexer)';

function curlGet(url, timeoutMs, encoding) {
  try {
    return spawnSync(curlPath(), curlArgs(url, timeoutMs), {
      encoding, windowsHide: true,
      timeout: timeoutMs + 4000, maxBuffer: 24 * 1024 * 1024
    });
  } catch { return null; }
}

/** 异步 GET：网络请求绝不阻塞 Electron 主线程 */
function curlGetAsync(url, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let child;
    const finish = (buf) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(buf);
    };
    const timer = setTimeout(() => {
      try { if (child) child.kill(); } catch { /* noop */ }
      finish(null);
    }, timeoutMs + 4000);
    try {
      child = spawn(curlPath(), curlArgs(url, timeoutMs), { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks = [];
      child.stdout.on('data', (d) => chunks.push(d));
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(code === 0 ? Buffer.concat(chunks) : null));
    } catch { finish(null); }
  });
}

async function curlJsonAsync(url, timeoutMs = 15000) {
  const buf = await curlGetAsync(url, timeoutMs);
  if (!buf || !buf.length) return null;
  try { return JSON.parse(buf.toString('utf8')); } catch { return null; }
}

async function curlBufferAsync(url, timeoutMs = 20000) {
  const buf = await curlGetAsync(url, timeoutMs);
  return buf && buf.length > 800 ? buf : null;
}

/** GET JSON（官方公开 API），失败返回 null */
function curlJson(url, timeoutMs = 15000) {
  const r = curlGet(url, timeoutMs, 'utf8');
  if (!r || r.status !== 0 || !r.stdout) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

/** GET 二进制（官方封面图），失败返回 null */
function curlBuffer(url, timeoutMs = 20000) {
  const r = curlGet(url, timeoutMs, 'buffer');
  if (!r || r.status !== 0 || !r.stdout || r.stdout.length < 800) return null;
  return r.stdout;
}

/** 从安装目录里猜主程序：体积最大的 exe，排除安装器/崩溃上报等 */
function findMainExe(dir, hint = '') {
  if (!dirExists(dir)) return '';
  const candidates = [];
  const scan = (d, depth) => {
    if (depth > 2) return;
    for (const name of listDir(d)) {
      const full = path.join(d, name);
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (st.isDirectory()) { scan(full, depth + 1); continue; }
      if (!/\.exe$/i.test(name)) continue;
      if (/unins|setup|crash|report|vcredist|dxsetup|redist|launcher|helper|updater|prereq|dotnet/i.test(name)) continue;
      candidates.push({ path: full, size: st.size, name });
    }
  };
  scan(dir, 0);
  if (!candidates.length) return '';
  candidates.sort((a, b) => b.size - a.size);
  if (hint) {
    const h = hint.toLowerCase().replace(/[^a-z0-9]/g, '');
    const hit = candidates.find((c) => c.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(h));
    if (hit) return hit.path;
  }
  return candidates[0].path;
}

let topCache = null;
/** 常见装机根目录的一级子目录（进程内缓存 60 秒，避免 6 个连接器重复枚举磁盘） */
function topLevelDirs(force = false) {
  if (topCache && !force && Date.now() - topCache.at < 60000) return topCache.list;
  const roots = [
    'C:\\Program Files', 'C:\\Program Files (x86)',
    process.env.ProgramData || 'C:\\ProgramData'
  ];
  for (const drive of ['D', 'E', 'F', 'G']) roots.push(`${drive}:\\`);
  const out = [];
  for (const root of roots) {
    if (!dirExists(root)) continue;
    for (const name of listDir(root)) {
      const full = path.join(root, name);
      if (dirExists(full)) out.push(full);
    }
  }
  topCache = { at: Date.now(), list: out };
  return out;
}

function cleanTitle(name) {
  return String(name || '')
    .replace(/\s*\((GOG|Epic|Steam|Origin|EA Play|Ubisoft Connect|Battle\.net)\)\s*$/i, '')
    .replace(/\s+(version|ver\.?)\s+[\d.]+$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeGame(o) {
  return Object.assign({
    title: '', nativeId: '', installed: false, size: 0,
    launch: null, appid: '', note: '', path: '', extra: {}
  }, o);
}

module.exports = {
  fileExists, dirExists, readJson, readText, listDir,
  curlJson, curlBuffer, curlJsonAsync, curlBufferAsync, curlPath,
  findMainExe, topLevelDirs, cleanTitle, makeGame
};

'use strict';

/**
 * 文件完整性守卫（开源版：仅保留自检能力，不再锁定功能）
 * ------------------------------------------------------------------
 * 商业版曾用它防止破解；点游开源后，用户有权修改、调试和二次开发源码，
 * 因此 verdict() 恒为放行、init()/watch() 不再启用任何锁定。
 * deepCheck() / verifyAt() 保留，供构建脚本自检 integrity.json 使用。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const license = require('./license');

const ALLOW_PLAIN = new Set(['preload.js', 'source-worker.js']);

const state = {
  dev: true,
  resDir: null,
  tamper: null,
  strikes: 0,
  checkedAt: 0,
  round: 0,
  files: null,
  timer: null
};

const MSG = '程序文件校验未通过，功能已停止。请删除整个文件夹后重新下载安装包。';

function resourceDir() {
  if (state.resDir) return state.resDir;
  return process.resourcesPath || path.join(__dirname, '..');
}

function appRoot() {
  if (state.dev && !state.resDir) return path.join(__dirname, '..');
  return path.join(resourceDir(), 'app');
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function fromB64(s) {
  try { return Buffer.from(String(s || ''), 'base64'); } catch { return Buffer.alloc(0); }
}

function mark(reason, hard) {
  if (hard) {
    state.tamper = reason;
  } else {
    state.strikes++;
    // 偶发读写冲突不立刻判死，连续两次才认定
    if (state.strikes >= 2) state.tamper = reason;
  }
  return { ok: !state.tamper, reason: state.tamper || null };
}

/** 运行环境检查：调试参数一律拒绝 */
function runtimeCheck() {
  const argv = process.argv.join(' ');
  const bad = ['--inspect', '--inspect-brk', '--remote-debugging-port', '--remote-debugging-pipe'];
  for (const flag of bad) {
    if (argv.includes(flag)) return mark('debug-flag ' + flag, true);
  }
  if (!process.resourcesPath && !state.resDir) return mark('no-resources', true);
  return { ok: true, reason: null };
}

/** 明文模块遮蔽检查 */
function shadowCheck(root) {
  const bad = [];
  try {
    for (const name of fs.readdirSync(path.join(root, 'main'))) {
      if (name.endsWith('.js') && !ALLOW_PLAIN.has(name)) bad.push('main/' + name);
    }
  } catch { /* 目录读不到交给哈希检查报告 */ }
  return bad;
}

/** 全量校验：签名 -> 逐文件哈希 -> 明文遮蔽 */
function deepCheck(hard) {
  if (state.dev && !state.resDir) return { ok: true, reason: null, dev: true };
  state.round++;

  const resDir = resourceDir();
  const mf = path.join(resDir, 'integrity.json');
  if (!fs.existsSync(mf)) return mark('manifest-missing', hard);

  let doc;
  try { doc = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { return mark('manifest-broken', hard); }

  const payload = fromB64(doc && doc.p);
  if (!payload.length) return mark('manifest-empty', hard);
  if (!license.verifyDetached(payload, fromB64(doc.s))) return mark('manifest-signature', hard);

  let list;
  try { list = JSON.parse(payload.toString('utf8')); } catch { return mark('manifest-payload', hard); }
  if (!list || list.v !== 1 || !list.files || typeof list.files !== 'object') {
    return mark('manifest-version', hard);
  }

  const root = appRoot();
  const bad = [];
  for (const rel of Object.keys(list.files)) {
    let hash;
    try { hash = sha256File(path.join(root, rel)); } catch { bad.push(rel + ':missing'); continue; }
    if (hash !== list.files[rel]) bad.push(rel);
  }
  bad.push(...shadowCheck(root));

  state.files = list.files;
  state.checkedAt = Date.now();
  if (bad.length) return mark('files ' + bad.slice(0, 4).join(','), hard);
  state.strikes = 0;
  return { ok: true, reason: null };
}

/** 抽检：随机挑几个文件比对，成本低，适合高频跑 */
function spotCheck() {
  if (!state.files) return deepCheck(false);
  const keys = Object.keys(state.files);
  if (!keys.length) return { ok: true, reason: null };
  const root = appRoot();
  const pick = 6;
  const bad = [];
  for (let i = 0; i < pick; i++) {
    const rel = keys[crypto.randomInt(keys.length)];
    let hash;
    try { hash = sha256File(path.join(root, rel)); } catch { bad.push(rel + ':missing'); continue; }
    if (hash !== state.files[rel]) bad.push(rel);
  }
  const shadow = shadowCheck(root);
  if (shadow.length) bad.push(...shadow);
  if (bad.length) return mark('spot ' + bad.slice(0, 3).join(','), false);
  state.strikes = 0;
  return { ok: true, reason: null };
}

/** 开源版：永远放行，不因文件改动锁定功能 */
function verdict() {
  return { ok: true, reason: null };
}

function message() {
  return MSG;
}

/**
 * 初始化。dev 模式（未打包 / --dev）只跳过程序集检查，其余逻辑照常可测。
 * hard=true 时首次失败立即锁定。
 */
function init(opts) {
  const o = opts || {};
  state.dev = true;
  if (o.resources) state.resDir = o.resources;
  return { ok: true, dev: true, free: true };
}

/** 测试用：对指定 resources 目录跑一次完整校验 */
function verifyAt(resDir) {
  const savedDev = state.dev;
  const savedRes = state.resDir;
  state.dev = false;
  state.resDir = resDir;
  state.tamper = null;
  state.strikes = 0;
  const r = deepCheck(true);
  state.dev = savedDev;
  state.resDir = savedRes;
  state.tamper = null;
  state.strikes = 0;
  return r;
}

/** 后台巡检：60~150 秒随机一次，每 5 次做一次全量 */
function watch() {
  // 开源版不巡检锁定
  return;
  const tick = () => {
    try {
      if (state.round > 0 && state.round % 5 === 0) deepCheck(false);
      else spotCheck();
    } catch { /* 巡检异常不打断主流程 */ }
    state.timer = setTimeout(tick, 60000 + crypto.randomInt(90000));
    if (state.timer.unref) state.timer.unref();
  };
  state.timer = setTimeout(tick, 60000 + crypto.randomInt(60000));
  if (state.timer.unref) state.timer.unref();
}

function status() {
  return {
    armed: !state.dev && !state.tamper,
    dev: state.dev,
    tamper: state.tamper,
    checkedAt: state.checkedAt,
    files: state.files ? Object.keys(state.files).length : 0
  };
}

module.exports = { init, watch, verdict, message, deepCheck, spotCheck, status, verifyAt, MSG };

'use strict';

/**
 * 模拟器性能配置（目前针对 Ryujinx 的 Switch 游戏）
 *
 * 为什么需要这一层：
 *   Ryujinx 默认按「原生分辨率 × 2」渲染，还会把 Guest 调用、Stub 调用全部写进日志文件。
 *   这两项叠加起来，在 2K / 4K 屏幕上玩 Switch 游戏就是持续的低帧与周期性的卡顿。
 *   这里只改和性能直接相关的几个键，其余（按键、存档、账号、图形后端）一概不动。
 *
 * 安全策略：
 *   - 第一次修改前，把原始配置原样备份成 Config.json.dianyou.bak；
 *   - 之后的修改都基于备份，不会把「已经被改过」的版本再当原始版本；
 *   - 随时可以一键还原。
 */

const fs = require('fs');
const path = require('path');

const BACKUP_SUFFIX = '.dianyou.bak';

/** 三档预设：只覆盖性能相关键 */
const PRESETS = {
  smooth: {
    label: '流畅优先',
    desc: '原生分辨率渲染，帧数最高，画面略软',
    patch: { res_scale: 1 }
  },
  balanced: {
    label: '均衡',
    desc: '2 倍分辨率，画面清晰，主流显卡够用',
    patch: { res_scale: 2 }
  },
  quality: {
    label: '高清优先',
    desc: '3 倍分辨率，最清晰，对显卡要求最高',
    patch: { res_scale: 3 }
  }
};

/**
 * 所有预设都会关掉的东西：
 *   enable_file_log          —— 每个事件都同步写日志文件，玩久了会周期性卡一下
 *   logging_enable_guest     —— 游戏内部调用逐条记录，量非常大
 *   logging_enable_stub      —— 未实现的系统调用逐条记录
 *   show_console             —— 额外开一个控制台窗口，白占资源
 */
const COMMON_PATCH = {
  enable_file_log: false,
  logging_enable_guest: false,
  logging_enable_stub: false,
  logging_enable_info: true,
  logging_enable_warn: true,
  logging_enable_error: true,
  logging_enable_trace: false,
  logging_enable_debug: false,
  show_console: false,
  enable_shader_cache: true,
  enable_ptc: true
};

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function dirExists(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

// 找到所有 Ryujinx 的配置文件：
// 模拟器根目录下的 Ryujinx、RyujinxGreemdev 等文件夹，取各自 portable/Config.json
function findConfigs(emulatorRoot, detected = {}) {
  const out = [];
  const seen = new Set();

  const push = (exe) => {
    if (!exe) return;
    const dir = path.dirname(exe);
    const file = path.join(dir, 'portable', 'Config.json');
    if (!fileExists(file)) return;
    const key = path.resolve(file).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      key: 'ryujinx:' + path.basename(dir),
      label: path.basename(dir),
      kind: 'ryujinx',
      exe,
      file
    });
  };

  push(detected.ryujinx);

  if (emulatorRoot && dirExists(emulatorRoot)) {
    let names = [];
    try { names = fs.readdirSync(emulatorRoot); } catch { names = []; }
    for (const name of names) {
      if (!/ryujinx/i.test(name)) continue;
      const dir = path.join(emulatorRoot, name);
      if (!dirExists(dir)) continue;
      // 优先找 Ryujinx.exe，其次任意 exe
      let exe = path.join(dir, 'Ryujinx.exe');
      if (!fileExists(exe)) {
        try {
          const hit = fs.readdirSync(dir).find((f) => /^Ryujinx.*\.exe$/i.test(f));
          if (hit) exe = path.join(dir, hit);
        } catch { /* noop */ }
      }
      push(exe);
    }
  }

  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
}

function backupPath(file) {
  return file + BACKUP_SUFFIX;
}

/** 读取当前状态，供设置页展示 */
function status(emulatorRoot, detected) {
  const items = findConfigs(emulatorRoot, detected).map((cfg) => {
    const data = readJson(cfg.file);
    if (!data) {
      return Object.assign({}, cfg, { ok: false, error: '配置文件读不出来', preset: null });
    }
    return {
      key: cfg.key,
      label: cfg.label,
      kind: cfg.kind,
      file: cfg.file,
      ok: true,
      hasBackup: fileExists(backupPath(cfg.file)),
      preset: detectPreset(data),
      current: {
        resScale: Number(data.res_scale) || 1,
        fileLog: data.enable_file_log !== false,
        guestLog: data.logging_enable_guest !== false,
        stubLog: data.logging_enable_stub !== false,
        console: data.show_console !== false,
        vsync: data.enable_vsync !== false,
        shaderCache: data.enable_shader_cache !== false,
        ptc: data.enable_ptc !== false,
        backend: data.graphics_backend || 'Vulkan',
        aspect: data.aspect_ratio || 'Fixed16x9'
      }
    };
  });
  return { items, presets: Object.entries(PRESETS).map(([k, v]) => ({ key: k, label: v.label, desc: v.desc })) };
}

function detectPreset(data) {
  const scale = Number(data.res_scale) || 1;
  const quiet = data.enable_file_log === false
    && data.logging_enable_guest === false
    && data.logging_enable_stub === false;
  if (!quiet) return 'custom';
  if (scale <= 1) return 'smooth';
  if (scale === 2) return 'balanced';
  return 'quality';
}

/** 写文件：先写临时文件再改名，避免模拟器读到半截 JSON */
function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 应用某档预设
 * @returns {{ok:boolean, changed?:object, backup?:string, error?:string}}
 */
function apply(entry, presetKey) {
  const preset = PRESETS[presetKey];
  if (!preset) return { ok: false, error: '未知的画质档位' };

  const file = entry.file;
  if (!fileExists(file)) return { ok: false, error: '找不到 Ryujinx 配置文件' };

  // 备份只做一次，永远保留最初那份
  const bak = backupPath(file);
  if (!fileExists(bak)) {
    try { fs.copyFileSync(file, bak); } catch (err) {
      return { ok: false, error: '备份原配置失败：' + err.message };
    }
  }

  // 以备份为基线，保证反复切换不会累积奇怪的改动
  const base = readJson(bak) || readJson(file);
  if (!base) return { ok: false, error: '配置内容解析失败' };

  const before = {
    resScale: base.res_scale,
    fileLog: base.enable_file_log,
    guestLog: base.logging_enable_guest,
    stubLog: base.logging_enable_stub,
    console: base.show_console
  };

  const next = Object.assign({}, base, COMMON_PATCH, preset.patch);
  // 手柄、按键、存档、图形后端等保持用户原样
  try {
    writeJsonAtomic(file, next);
  } catch (err) {
    return { ok: false, error: '写入配置失败：' + err.message };
  }

  return {
    ok: true,
    preset: presetKey,
    backup: bak,
    before,
    after: {
      resScale: next.res_scale,
      fileLog: next.enable_file_log,
      guestLog: next.logging_enable_guest,
      stubLog: next.logging_enable_stub,
      console: next.show_console
    }
  };
}

/** 从备份还原 */
function restore(entry) {
  const file = entry.file;
  const bak = backupPath(file);
  if (!fileExists(bak)) return { ok: false, error: '没有找到备份，无法还原' };
  try {
    fs.copyFileSync(bak, file);
  } catch (err) {
    return { ok: false, error: '还原失败：' + err.message };
  }
  const data = readJson(file) || {};
  return { ok: true, preset: detectPreset(data), resScale: data.res_scale };
}

module.exports = {
  PRESETS, COMMON_PATCH, findConfigs, status, apply, restore, detectPreset
};

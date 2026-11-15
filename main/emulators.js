'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { shell } = require('electron');
const { getPlatform } = require('./platforms');

/** 每个模拟器的候选相对路径（相对模拟器根目录） */
const EMULATOR_PROBES = {
  retroarch: ['RetroArch/retroarch.exe', 'RetroArch/retroarch_x64.exe'],
  duckstation: [
    'DuckStation/duckstation-qt-x64-ReleaseLTCG.exe',
    'DuckStation/duckstation-qt-x64-ReleaseAVX2.exe',
    'DuckStation/duckstation-nogui-x64-ReleaseLTCG.exe',
    'DuckStation/duckstation-qt-x64-Release.exe',
    'DuckStation/duckstation-qt-x64-ReleaseSSE4.exe'
  ],
  pcsx2: ['pcsx2/pcsx2-qt.exe', 'pcsx2/pcsx2.exe'],
  ppsspp: ['ppsspp/PPSSPPWindows64.exe', 'ppsspp/PPSSPPWindows.exe'],
  rpcs3: ['rpcs3/rpcs3.exe'],
  cemu: ['Cemu/Cemu.exe'],
  ryujinx: ['Ryujinx/Ryujinx.exe', 'RyujinxGreemdev132/Ryujinx.exe'],
  azahar: ['azaharplus2132/azahar.exe'],
  citra: ['citra/citra-qt.exe'],
  yuzu: ['yuzu/yuzu.exe', 'yuzu4176/yuzu.exe'],
  eden: ['eden/eden.exe'],
  citron: ['Citron07/citron.exe']
};

const EMULATOR_LABELS = {
  retroarch: 'RetroArch',
  duckstation: 'DuckStation',
  pcsx2: 'PCSX2',
  ppsspp: 'PPSSPP',
  rpcs3: 'RPCS3',
  cemu: 'Cemu',
  ryujinx: 'Ryujinx',
  azahar: 'Azahar',
  citra: 'Citra',
  yuzu: 'yuzu',
  eden: 'Eden',
  citron: 'Citron',
  launcher: '平台客户端',
  direct: '直接启动'
};

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function dirExists(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** 探测某一模拟器根目录下所有可用模拟器 */
function detectEmulators(root) {
  const found = {};
  if (!root || !dirExists(root)) return found;
  for (const [key, probes] of Object.entries(EMULATOR_PROBES)) {
    for (const rel of probes) {
      const full = path.join(root, rel);
      if (fileExists(full)) { found[key] = full; break; }
    }
  }
  return found;
}

function listCores(emulators) {
  const ra = emulators.retroarch;
  if (!ra) return [];
  const coreDir = path.join(path.dirname(ra), 'cores');
  try {
    return fs.readdirSync(coreDir)
      .filter((f) => f.toLowerCase().endsWith('_libretro.dll'))
      .map((f) => path.join(coreDir, f));
  } catch { return []; }
}

/** 依据平台优先列表挑选一个存在的核心 */
function pickCore(platform, cores, preferred) {
  const byName = new Map(cores.map((c) => [path.basename(c).replace(/_libretro\.dll$/i, '').toLowerCase(), c]));
  if (preferred) {
    const p = String(preferred).replace(/_libretro\.dll$/i, '').toLowerCase();
    if (byName.has(p)) return byName.get(p);
  }
  for (const want of platform.cores || []) {
    if (byName.has(want.toLowerCase())) return byName.get(want.toLowerCase());
  }
  return null;
}

/**
 * 计算启动命令
 * @returns {{kind:'spawn'|'shell', cmd?:string, args?:string[], cwd?:string, target?:string, emulator?:string, core?:string, error?:string}}
 */
function buildLaunch(game, settings) {
  const platform = getPlatform(game.platform);
  if (!platform) return { error: '未知平台：' + game.platform };

  // 官方游戏目录条目（未安装）：PC 打开 Steam 官方商店页，主机条目明确提示需自备文件
  if (game.sourceKey === 'catalog' && game.installed === false) {
    const l = game.launch || {};
    if (l.kind === 'url' && l.url) return { kind: 'url', target: l.url, emulator: 'catalog' };
    return {
      error: `《${game.title}》是游戏目录条目，尚未安装。请准备游戏文件放进对应平台目录，再点「重新扫描」。`,
      emulator: 'catalog'
    };
  }

  const emulators = Object.assign({}, settings.detectedEmulators || {}, settings.emulators || {});
  const emuRoot = settings.emulatorRoot || '';
  const cores = settings.availableCores && settings.availableCores.length
    ? settings.availableCores
    : listCores(emulators);

  // Steam：走 steam:// 协议启动
  if (platform.emulator === 'steam') {
    const appid = game.appid || (String(game.path).match(/rungameid\/(\d+)/) || [])[1];
    if (!appid) return { error: '缺少 Steam AppID' };
    return { kind: 'url', target: `steam://rungameid/${appid}`, emulator: 'steam' };
  }

  // PC 游戏：直接运行
  if (platform.emulator === 'direct') {
    const ext = path.extname(game.path).toLowerCase();
    if (['.lnk', '.url'].includes(ext)) {
      return { kind: 'shell', target: game.path, emulator: 'direct' };
    }
    return { kind: 'spawn', cmd: game.path, args: [], cwd: path.dirname(game.path), emulator: 'direct' };
  }

  // 平台客户端游戏：能直接找到 exe 就直接启动（还能被窗口接管），否则走平台协议
  if (platform.emulator === 'launcher') {
    if (game.installed === false) {
      return { error: `《${game.title}》尚未安装，请先到 ${platform.label} 客户端下载`, emulator: 'launcher' };
    }
    const l = game.launch || {};
    if (l.kind === 'spawn' && l.cmd && fileExists(l.cmd)) {
      return { kind: 'spawn', cmd: l.cmd, args: l.args || [], cwd: l.cwd || path.dirname(l.cmd), emulator: 'launcher' };
    }
    if (l.kind === 'url' && l.url) return { kind: 'url', target: l.url, emulator: 'launcher' };
    if (l.kind === 'shell' && l.target) return { kind: 'shell', target: l.target, emulator: 'launcher' };
    if (game.path && /\.exe$/i.test(game.path) && fileExists(game.path)) {
      return { kind: 'spawn', cmd: game.path, args: [], cwd: path.dirname(game.path), emulator: 'launcher' };
    }
    return { error: `未找到启动方式，请在 ${platform.label} 客户端中启动`, emulator: 'launcher' };
  }

  const emuKey = (settings.platformEmulator && settings.platformEmulator[platform.key]) || platform.emulator;
  const exe = emulators[emuKey];

  if (!exe) {
    return {
      error: `没有找到 ${EMULATOR_LABELS[emuKey] || emuKey}，请在设置里指定模拟器路径`,
      emulator: emuKey
    };
  }

  const customArgs = (settings.platformArgs && settings.platformArgs[platform.key]) || '';

  if (emuKey === 'retroarch') {
    const corePref = (settings.platformCore && settings.platformCore[platform.key]) || null;
    const core = pickCore(platform, cores, corePref);
    if (!core) {
      return {
        error: `${platform.label} 缺少 RetroArch 核心，请在设置里选择核心`,
        emulator: emuKey
      };
    }
    const args = [];
    const embedCfg = ensureEmbedConfig(exe);
    if (embedCfg) args.push('-c', embedCfg);
    args.push('-L', core);
    if (customArgs) args.push(...customArgs.split(/\s+/).filter(Boolean));
    args.push(game.path);
    return { kind: 'spawn', cmd: exe, args, cwd: path.dirname(exe), emulator: emuKey, core };
  }

  // RPCS3 传包含 PS3_GAME 的目录更稳
  if (emuKey === 'rpcs3') {
    let target = game.path;
    if (/EBOOT\.BIN$/i.test(target)) {
      const parts = target.split(/[\\/]/);
      const idx = parts.findIndex((x) => x.toUpperCase() === 'PS3_GAME');
      if (idx > 1) target = parts.slice(0, idx).join('\\');
    }
    return { kind: 'spawn', cmd: exe, args: [target], cwd: path.dirname(exe), emulator: emuKey };
  }

  // Cemu 需要 -g 参数
  if (emuKey === 'cemu') {
    const target = game.entry || game.path;
    return { kind: 'spawn', cmd: exe, args: ['-g', target], cwd: path.dirname(exe), emulator: emuKey };
  }

  const args = customArgs
    ? customArgs.split(/\s+/).filter(Boolean).map((a) => a.replace(/\{rom\}/g, game.path))
    : [game.path];

  return { kind: 'spawn', cmd: exe, args, cwd: path.dirname(exe), emulator: emuKey };
}

/**
 * 给点游生成的 RetroArch 专用配置。
 * 用户原来的 retroarch.cfg 里常常记着「窗口化全屏」的尺寸（比如 2560x1349），
 * 这样的窗口 SetParent 进客户端后会自己撑满屏幕、盖住返回栏，Vulkan 交换链
 * 在反复改尺寸时还容易黑屏。这里复制一份配置，只把窗口相关项改成普通窗口，
 * 原 retroarch.cfg 一个字节都不动。
 */
function ensureEmbedConfig(raExe) {
  const dir = path.dirname(raExe);
  const src = path.join(dir, 'retroarch.cfg');
  const dst = path.join(dir, 'retroarch.dianyou.cfg');
  if (!fileExists(src)) return null;

  const patch = {
    video_fullscreen: 'false',
    video_windowed_fullscreen: 'false',
    video_window_save_positions: 'false',
    video_window_custom_size_enable: 'false',
    video_windowed_position_width: '960',
    video_windowed_position_height: '720',
    video_windowed_position_x: '160',
    video_windowed_position_y: '120',
    pause_nonactive: 'false',
    // 金手指：加载内容后立即生效（用户配置里是 false，需要手动开）
    apply_cheats_after_load: 'true'
  };

  try {
    // latin1：按字节读入读出，非 ASCII 注释不会被改写
    let text = fs.readFileSync(src, 'latin1');
    for (const [key, value] of Object.entries(patch)) {
      const re = new RegExp('^' + key + '\\s*=\\s*"[^"]*"', 'gm');
      if (re.test(text)) {
        text = text.replace(re, key + ' = "' + value + '"');
      } else {
        text += '\n' + key + ' = "' + value + '"\n';
      }
    }
    fs.writeFileSync(dst, text, 'latin1');
    return dst;
  } catch (err) {
    console.warn('[emulators] 生成 RetroArch 嵌入配置失败：' + err.message);
    return null;
  }
}

/** 启动游戏，返回 {child} 或 {error} */
async function launchGame(game, settings) {
  const plan = buildLaunch(game, settings);
  if (plan.error) return plan;

  if (plan.kind === 'url') {
    await shell.openExternal(plan.target);
    return { plan, pid: 0 };
  }

  if (plan.kind === 'shell') {
    const err = await shell.openPath(plan.target);
    if (err) return { error: err };
    return { plan, pid: 0 };
  }

  try {
    // 两个 Windows 启动标志必须保持这样，否则模拟器会崩或窗口看不见：
    //   detached:true  -> DETACHED_PROCESS，子进程没有控制台句柄。Ryujinx 等 .NET 模拟器
    //                    在 Program.Initialize 里调用 Console.Title 会抛 IOException
    //                    「句柄无效」(0xe0434352)，在出现任何窗口前就崩溃。
    //   windowsHide:true -> 把 SW_HIDE 传给子进程，部分模拟器（Ryujinx）会据此隐藏主窗口，
    //                    结果游戏在跑但画面全黑、也捕捉不到窗口。
    // detached:false 不影响游戏生命周期：child.unref() 后关掉点游不会带走模拟器进程。
    const child = spawn(plan.cmd, plan.args, {
      cwd: plan.cwd,
      detached: false,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
    return { plan, pid: child.pid, child };
  } catch (err) {
    return { error: err.message };
  }
}

module.exports = {
  EMULATOR_LABELS,
  detectEmulators,
  listCores,
  pickCore,
  buildLaunch,
  launchGame
};

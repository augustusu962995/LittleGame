'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PLATFORMS, getPlatform, resolvePlatformKey } = require('./platforms');

const MEDIA_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];
const ART_NAMES = ['cover', 'boxart', 'folder', 'poster', 'front', '盒面', '封面'];

function hashId(input) {
  return crypto.createHash('md5').update(input).digest('hex').slice(0, 14);
}

function cleanTitle(name) {
  let t = String(name || '').trim();
  t = t.replace(/\s*-\s*快捷方式$/i, '');
  t = t.replace(/\.(lnk|url|exe|bat|cmd)$/i, '');
  t = t.replace(/\s*-\s*快捷方式$/i, '');
  t = t.replace(/_+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return t;
}

function statSafe(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function findArt(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const cands = entries.filter((e) => e.isFile() && MEDIA_EXT.includes(path.extname(e.name).toLowerCase()));
  if (!cands.length) return null;
  for (const wanted of ART_NAMES) {
    const hit = cands.find((e) => path.basename(e.name, path.extname(e.name)).toLowerCase() === wanted);
    if (hit) return path.join(dir, hit.name);
  }
  return null;
}

/** 文件夹形式的游戏：在内部有限深度查找入口文件 */
function resolveFolderEntry(dir, platform, depth = 0) {
  if (depth > 3) return null;
  // Windows 游戏目录：不取「第一个 exe」，而是按名字/位置/体积挑真正的主程序，
  // 否则会把 unins000.exe、UnityCrashHandler64.exe 这类当成游戏入口。
  if (platform && platform.key === 'windows') {
    const m = detectMainExe(dir);
    return m ? m.path : null;
  }
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }

  const want = (platform.folder || []).map((x) => x.toLowerCase());
  // 精确文件名（如 EBOOT.BIN）
  const exact = entries.find((e) => e.isFile() && want.includes(e.name.toLowerCase()));
  if (exact) return path.join(dir, exact.name);

  const files = entries.filter((e) => e.isFile());
  for (const w of want) {
    if (!w.startsWith('.')) continue;
    const hit = files.find((e) => path.extname(e.name).toLowerCase() === w);
    if (hit) return path.join(dir, hit.name);
  }

  // 独占一张盘的情况：任意一个支持的镜像文件
  const media = files
    .filter((e) => (platform.exts || []).includes(path.extname(e.name).toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (media.length) return path.join(dir, media[0].name);

  // 向下递归子目录（PS3_GAME / code / 等）
  const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  for (const d of dirs) {
    const found = resolveFolderEntry(path.join(dir, d.name), platform, depth + 1);
    if (found) return found;
  }
  return null;
}

function gameSize(target) {
  const st = statSafe(target);
  if (!st) return 0;
  if (st.isFile()) return st.size;
  let total = 0;
  let seen = 0;
  const walk = (dir, d = 0) => {
    if (d > 4 || seen > 20000) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (seen++ > 20000) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, d + 1);
      else {
        const s = statSafe(p);
        if (s) total += s.size;
      }
    }
  };
  walk(target);
  return total;
}

/**
 * 扫描游戏根目录
 * @param {string[]} roots
 * @param {(msg:string)=>void} onProgress
 */
function scanLibrary(roots, onProgress = () => {}) {
  const games = [];
  const seen = new Set();

  for (const root of roots) {
    if (!root || !statSafe(root)) continue;
    let platformDirs;
    try { platformDirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }

    for (const pd of platformDirs) {
      if (!pd.isDirectory() || pd.name.startsWith('.')) continue;
      const platformKey = resolvePlatformKey(pd.name);
      if (!platformKey) continue;
      const platform = getPlatform(platformKey);
      const platformDir = path.join(root, pd.name);
      let entries;
      try { entries = fs.readdirSync(platformDir, { withFileTypes: true }); } catch { continue; }

      // 只有一个平台目录超大时，进度提示
      onProgress(`正在扫描 ${pd.name} …`);

      for (const ent of entries) {
        if (ent.name.startsWith('.') || ent.name.toLowerCase() === 'desktop.ini') continue;
        const full = path.join(platformDir, ent.name);
        let target = null;
        let title = cleanTitle(ent.name);

        if (ent.isDirectory()) {
          target = resolveFolderEntry(full, platform);
          if (!target) continue;
          title = cleanTitle(ent.name);
        } else if (ent.isFile()) {
          const ext = path.extname(ent.name).toLowerCase();
          if (!(platform.exts || []).includes(ext)) continue;
          // exe/bat 里跳过安装器、运行库、崩溃上报这类，别让它们变成游戏条目
          if ((ext === '.exe' || ext === '.bat' || ext === '.cmd') && isJunkExeName(path.basename(ent.name, ext))) continue;
          target = full;
          title = cleanTitle(path.basename(ent.name, ext));
        }
        if (!target) continue;

        const key = platform.key + '|' + target.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);

        const art = ent.isDirectory() ? findArt(full) : findArt(platformDir);

        games.push({
          id: hashId(key),
          title,
          sortTitle: title,
          platform: platform.key,
          path: target,
          entry: ent.isDirectory() ? full : null,
          size: gameSize(ent.isDirectory() ? full : target),
          added: Date.now(),
          playtime: 0,
          playCount: 0,
          lastPlayed: 0,
          favorite: false,
          hidden: false,
          cover: null,
          localCover: art || null,
          source: root
        });
      }
    }
  }

  return games;
}

/* ------------------------------------------------------------------ *
 * 本地游戏：识别「启动程序」，而不是把文件夹里的每个文件都当游戏
 *   · 单个游戏目录 → 只挑一个主程序（跳过安装/卸载/运行库/配置/崩溃上报）
 *   · 平台目录（FC / Switch / PS1 …）→ 每个 ROM / 镜像算一款
 *   · 合集目录（里面还有多个游戏文件夹或多个独立程序）→ 逐个识别
 * ------------------------------------------------------------------ */

// 名字一看就不是游戏主程序的可执行文件
const EXE_JUNK = [
  /^unins/, /uninstall/i, /uninst/i, /setup/i, /installer/i, /^install/i,
  /^dxsetup/i, /dxwebsetup/i, /^dxdiag/i, /directx/i, /^d3d/i, /^opengl/i, /^vulkan/i,
  /vcredist/i, /vc_?redist/i, /redist/i, /dotnet/i, /^oalinst/i, /physx/i, /prereq/i,
  /easyanticheat/i, /battleye/i, /anticheat/i,
  /crashhandler/i, /crashreport/i, /bugreport/i, /^werfault/i, /^crashpad/i,
  /^config/i, /config$/i, /^settings/i, /^options$/i, /launcher_?config/i,
  /^update/i, /updater/i, /^patch/i, /^repair/i, /^regsvr/i, /^activate/i, /^activation/i,
  /^service$/i, /^helper$/i, /^tools?$/i, /^editor$/i, /leveleditor/i, /^benchmark/i,
  /^sdk/i, /^server$/i, /dedicated/i, /^readme/i, /^eula/i, /^licen[cs]e/i,
  /^manual/i, /^docs?$/i, /^help$/i, /^quit$/i, /^exit$/i,
  /^steam_api/i, /^galaxyclient/i, /^touchup/i, /^cleanup/i,
  // 分卷安装包 / 版本号打头的载荷：v1.0.6.2087.part1.exe、1.0.0.exe
  /(^|[^a-z])part\d/i, /^v?\d+(\.\d+){2,}/
];

// 找主程序时不必进去翻的目录（运行库、存档、日志、反作弊…）
const EXE_JUNK_DIRS = new Set([
  'redist', '_commonredist', 'commonredist', 'directx', 'vcredist', 'dotnet', 'dotnetfx',
  'support', 'installer', 'installers', 'prerequisites', 'prereq', '__installer', '_installer',
  'docs', 'doc', 'manual', 'saves', 'save', 'savedata', 'savegame', 'cache', 'temp', 'tmp',
  'logs', 'log', 'crashdumps', 'crashreport', 'easyanticheat', 'battleye', 'anticheat',
  'tools', 'tool', 'sdk', 'editor', 'tests', 'test', 'benchmark', 'backup', 'steam_api'
]);

const SKIP_NAMES = new Set([
  'desktop.ini', 'thumbs.db', '.ds_store', 'system volume information', '$recycle.bin', '.git'
]);

const LINK_EXT = new Set(['.lnk', '.url']);

// 根目录里可以直接当作「一款游戏」的 ROM / 镜像扩展名
// （zip/7z 太模糊，一个 PC 游戏目录里常有资源压缩包，所以不参与根目录单款判定）
const ROM_EXTS = new Set();
for (const p of PLATFORMS) {
  for (const e of (p.exts || [])) {
    if (['.lnk', '.url', '.exe', '.bat', '.cmd', '.zip', '.7z'].includes(e)) continue;
    ROM_EXTS.add(e);
  }
}

const MIN_EXE_SCORE = 20;

// 「可能是 ROM，也可能是别的东西」的扩展名：
//   .md 多半是 Markdown 说明文档（世嘉 MD 的 ROM 也是 .md）
//   .bin/.img 常见于安装包分卷、光盘镜像
//   .zip/.7z 是压缩包，下载目录里到处都是
// 这些只在「平台名目录」里（FC / MD / JIEJI…）才算游戏，
// 根目录「单款判定」不认，否则一个下载目录会被塞进一堆假游戏。
const AMBIGUOUS_EXTS = new Set(['.md', '.bin', '.img', '.zip', '.7z', '.dat']);

// 根目录「单款判定」用的扩展名
const ROOT_ROM_EXTS = new Set([...ROM_EXTS].filter((e) => !AMBIGUOUS_EXTS.has(e)));

function normName(s) {
  return String(s || '').toLowerCase().replace(/[\s_\-\.·（）()\[\]【】+]+/g, '');
}

function commonPrefixLen(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

function isJunkExeName(name) {
  const low = String(name || '').toLowerCase();
  return EXE_JUNK.some((re) => re.test(low));
}

/** 给一个 exe 打分：越像「这款游戏的主程序」分越高，明显是配件的直接 -999 */
function scoreExe(exePath, rootName, depth) {
  const base = path.basename(exePath, path.extname(exePath));
  const low = base.toLowerCase();
  if (isJunkExeName(low)) return -999;

  let score = 30 - depth * 14;
  const a = normName(low);
  const b = normName(rootName);
  if (a && b) {
    if (a === b) score += 90;
    else if (a.length >= 4 && b.length >= 4 && (b.includes(a) || a.includes(b))) score += 55;
    else if (commonPrefixLen(a, b) >= 5) score += 22;
  }
  if (/(win64|win32)[-_]shipping$/i.test(low)) score += 18;
  if (/^(game|main|app|start|play|run|launch|launcher)$/i.test(low)) score += 22;
  if (/launcher|launch|start|play/i.test(low)) score += 10;
  if (/^(x86|x64|win32|win64)$/i.test(low)) score -= 12;

  const st = statSafe(exePath);
  if (st) {
    if (st.size < 60 * 1024) score -= 32;
    else if (st.size < 200 * 1024) score -= 12;
    else if (st.size > 1.5 * 1024 * 1024) score += 12;
  }
  return score;
}

/** 在目录（有限深度）里收集所有 exe 候选，按可信度排序 */
function collectExes(dir, maxDepth = 3) {
  const rootName = path.basename(dir);
  const out = [];
  const walk = (d, depth) => {
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth >= maxDepth) continue;
        if (EXE_JUNK_DIRS.has(e.name.toLowerCase())) continue;
        walk(full, depth + 1);
      } else if (/\.exe$/i.test(e.name)) {
        const score = scoreExe(full, rootName, depth);
        if (score > -100) out.push({ path: full, name: e.name, depth, score });
      }
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => b.score - a.score || a.depth - b.depth || a.name.localeCompare(b.name));
}

/**
 * 「这个文件夹里放了几款独立游戏」还是「一款游戏配了几个 exe」？
 * 只有体积都不小、且名字明显无关时才判成合集。
 */
const MB = 1024 * 1024;
function exeSize(p) { const s = statSafe(p); return s ? s.size : 0; }
function stripGeneric(n) {
  return String(n || '').replace(/(setup|install|launcher|launch|start|play|game|win32|win64|x86|x64|shipping|client)/g, '');
}
function looksLikeCollection(top) {
  const a = top[0];
  const b = top[1];
  if (!a || !b) return false;
  const sa = exeSize(a.path);
  const sb = exeSize(b.path);
  if (sa < 1.5 * MB || sb < 1.5 * MB) return false;
  if (Math.max(sa, sb) >= Math.min(sa, sb) * 2.5) return false;
  const na = stripGeneric(normName(path.basename(a.path, path.extname(a.path))));
  const nb = stripGeneric(normName(path.basename(b.path, path.extname(b.path))));
  if (na && nb) {
    if (na === nb || na.includes(nb) || nb.includes(na)) return false;
    if (commonPrefixLen(na, nb) >= 4) return false;
  }
  return true;
}

/**
 * 判断这个目录是不是「一款游戏」，返回主程序。
 * @param {string} dir
 * @param {{loose?:boolean}} opts loose=true 时（目录里的一层子文件夹）总是挑最像的那个，
 *        不再把「多个 exe」理解成合集——避免游戏目录里带个启动器就被拆成两款。
 * 返回 null 表示：不像单款游戏（可能是合集目录），或根本没有可启动程序。
 */
// 组件目录：里面的 exe 是游戏的一部分，不代表另一个游戏
const COMPONENT_DIRS = /^(bin|binaries|engine|data|content|assets|assetbundles|system|modules|plugins|paks|build|runtime|lib|libs|redist|_commonredist|support|tools|saves?|savegame|config|logs?|cache|crashdumps|anticheat|easyanticheat|battleye)$/i;

function detectMainExe(dir, opts = {}) {
  const loose = !!opts.loose;
  const all = collectExes(dir);
  const strong = all.filter((x) => x.score >= MIN_EXE_SCORE);
  if (!strong.length) return null;

  const firstDir = (x) => path.relative(dir, path.dirname(x.path)).split(/[\\/]/)[0] || '';
  const top = strong.filter((x) => x.depth === 0);
  if (top.length >= 2) {
    if (!loose && looksLikeCollection(top)) return null;
    return top[0];
  }
  if (top.length === 1) {
    // 顶层一个 exe + 一个正常命名的子文件夹里也有主程序 → 这是「合集目录」，
    // 例如 D:\某目录\ 里放着 驱动总裁.exe 和 空洞骑士\ 文件夹
    const generic = /^(launch|launcher|start|play|run|game|main|app)$/i;
    const deep = strong.filter((x) => x.depth > 0
      && !COMPONENT_DIRS.test(firstDir(x))
      && !generic.test(path.basename(x.name, path.extname(x.name))));
    if (!loose && deep.length) return null;
    return top[0];
  }

  // 顶层没有：看子目录。分布在多个不同子目录里 → 合集目录，交给上层逐个处理
  const groups = new Set(strong.map(firstDir));
  if (groups.size >= 2) return null;
  return strong[0];
}

/** .cue 的伴生 .bin 不算独立游戏 */
function isSatelliteFile(dir, name) {
  const ext = path.extname(name).toLowerCase();
  if (ext !== '.bin' && ext !== '.img') return false;
  const base = path.basename(name, path.extname(name));
  try {
    const siblings = fs.readdirSync(dir);
    return siblings.some((n) => n.toLowerCase() === (base + '.cue').toLowerCase());
  } catch { return false; }
}

function platformByExt(ext) {
  for (const p of PLATFORMS) {
    if ((p.exts || []).includes(ext)) return p;
  }
  return null;
}

function listEntries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

/**
 * 判定目录本身是否就是一款游戏。
 * @returns {{target:string, platform:object}|null}
 */
function detectRootGame(dir, entries, opts = {}) {
  // 1) 主程序
  const main = detectMainExe(dir, opts);
  if (main) return { target: main.path, platform: getPlatform('windows') };

  const files = entries.filter((e) => e.isFile() && !e.name.startsWith('.') && !SKIP_NAMES.has(e.name.toLowerCase()));

  // 2) 顶层唯一一个 ROM / 镜像 → 这款游戏
  const roms = files.filter((e) => ROOT_ROM_EXTS.has(path.extname(e.name).toLowerCase()) && !isSatelliteFile(dir, e.name));
  if (roms.length === 1) {
    const pl = platformByExt(path.extname(roms[0].name).toLowerCase());
    if (pl) return { target: path.join(dir, roms[0].name), platform: pl };
  }
  if (roms.length > 1) return null; // 多个镜像 → 里面好几款，按合集处理

  // 3) 平台目录规则里的固定入口名（EBOOT.BIN / .rpx 等）
  for (const pl of PLATFORMS) {
    if (pl.key === 'windows') continue;
    const names = (pl.folder || []).filter((x) => !x.startsWith('.')).map((x) => x.toLowerCase());
    if (!names.length) continue;
    const hit = files.find((e) => names.includes(e.name.toLowerCase()));
    if (hit) return { target: path.join(dir, hit.name), platform: pl };
  }
  return null;
}

/** 平台目录：里面每个 ROM / 镜像是一款游戏，子文件夹再各自识别 */
function expandPlatformDir(dir, platform, push, depth = 0) {
  if (!platform) return;
  const entries = listEntries(dir);
  const exts = platform.exts || [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (ent.name.startsWith('.') || SKIP_NAMES.has(ent.name.toLowerCase())) continue;
    if (!exts.includes(path.extname(ent.name).toLowerCase())) continue;
    if (isSatelliteFile(dir, ent.name)) continue;
    push(makeLocalGame(dir, platform, path.join(dir, ent.name), cleanTitle(path.basename(ent.name, path.extname(ent.name))), null));
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.') || SKIP_NAMES.has(ent.name.toLowerCase())) continue;
    const full = path.join(dir, ent.name);
    const subPk = resolvePlatformKey(ent.name);
    if (subPk && subPk !== 'windows' && depth < 1) {
      expandPlatformDir(full, getPlatform(subPk), push, depth + 1);
      continue;
    }
    const target = resolveFolderEntry(full, platform);
    if (target) {
      push(makeLocalGame(dir, platform, target, cleanTitle(ent.name), full));
    } else if (depth < 1) {
      expandPlatformDir(full, platform, push, depth + 1);
    }
  }
}

function makeLocalGame(sourceDir, platform, target, title, folder) {
  const isFolder = !!folder;
  const key = 'local|' + platform.key + '|' + String(target).toLowerCase();
  return {
    id: hashId(key),
    title,
    sortTitle: title,
    platform: platform.key,
    path: target,
    entry: isFolder ? folder : null,
    size: gameSize(isFolder ? folder : target),
    added: Date.now(), playtime: 0, playCount: 0, lastPlayed: 0,
    favorite: false, hidden: false,
    cover: null,
    localCover: isFolder ? findArt(folder) : findArt(path.dirname(target)),
    source: sourceDir,
    external: 'local'
  };
}

/**
 * 扫描用户手动选择的文件夹。
 * 一个游戏目录只会产生一条记录（指向真正的启动程序），
 * 只有平台 ROM 目录 / 明显是合集目录时才会展开成多条。
 */
function scanLocalFolder(dir, onProgress = () => {}) {
  const games = [];
  if (!dir || !statSafe(dir)) return games;

  const seen = new Set();
  const push = (g) => {
    if (!g || !g.path) return;
    const key = String(g.path).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    games.push(g);
  };

  const entries = listEntries(dir);
  const rootName = path.basename(dir);
  const rootPk = resolvePlatformKey(rootName);

  // A. 用户直接选了平台目录（FC / Switch / PS1 …）→ 每个 ROM 都是一款
  if (rootPk && rootPk !== 'windows') {
    onProgress(`正在读取 ${rootName} …`);
    expandPlatformDir(dir, getPlatform(rootPk), push, 0);
    if (games.length) return games;
  }

  // B. 整个文件夹就是一款游戏 → 只加一条，指向主程序
  const single = detectRootGame(dir, entries);
  if (single) {
    onProgress(`已识别启动程序：${path.basename(single.target)}`);
    push(makeLocalGame(dir, single.platform, single.target, cleanTitle(rootName), dir));
    return games;
  }

  // C. 合集目录：逐个识别
  for (const ent of entries) {
    if (ent.name.startsWith('.') || SKIP_NAMES.has(ent.name.toLowerCase())) continue;
    const full = path.join(dir, ent.name);
    const ext = path.extname(ent.name).toLowerCase();

    if (ent.isDirectory()) {
      onProgress(`正在识别 ${ent.name} …`);
      const pk = resolvePlatformKey(ent.name);
      if (pk && pk !== 'windows') {
        const before = games.length;
        expandPlatformDir(full, getPlatform(pk), push, 0);
        if (games.length > before) continue;
      }
      const sub = detectRootGame(full, listEntries(full), { loose: true });
      if (sub) {
        push(makeLocalGame(full, sub.platform, sub.target, cleanTitle(ent.name), full));
        continue;
      }
      // 名字不像平台，但里面是一堆同平台 ROM → 按 ROM 目录展开
      const subs = listEntries(full);
      const byPlat = new Map();
      for (const s of subs) {
        if (!s.isFile()) continue;
        const e2 = path.extname(s.name).toLowerCase();
        if (!ROOT_ROM_EXTS.has(e2)) continue;
        const pl = platformByExt(e2);
        if (!pl) continue;
        if (!byPlat.has(pl.key)) byPlat.set(pl.key, pl);
      }
      if (byPlat.size === 1) {
        expandPlatformDir(full, [...byPlat.values()][0], push, 0);
      }
      continue;
    }

    // 快捷方式：每个都是一款
    if (LINK_EXT.has(ext)) {
      push(makeLocalGame(dir, getPlatform('windows'), full, cleanTitle(path.basename(ent.name, ext)), null));
      continue;
    }
    // ROM / 镜像文件
    if (ROOT_ROM_EXTS.has(ext) && !isSatelliteFile(dir, ent.name)) {
      const pl = platformByExt(ext);
      if (pl) push(makeLocalGame(dir, pl, full, cleanTitle(path.basename(ent.name, ext)), null));
      continue;
    }
    // 散落在合集根目录的 exe：只收「像游戏」的，跳过安装器/组件
    if (ext === '.exe' || ext === '.bat' || ext === '.cmd') {
      const base = path.basename(ent.name, ext);
      const st = statSafe(full);
      const score = scoreExe(full, base, 0);
      if (score >= MIN_EXE_SCORE && st && st.size >= 120 * 1024) {
        push(makeLocalGame(dir, getPlatform('windows'), full, cleanTitle(base), null));
      }
    }
  }
  return games;
}

module.exports = {
  scanLibrary, scanLocalFolder, hashId, cleanTitle, findArt,
  detectMainExe, detectRootGame, scoreExe
};

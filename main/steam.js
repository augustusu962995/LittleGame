'use strict';

/**
 * 读取本机 Steam 已安装游戏（只读，不修改 Steam 任何文件）
 * 数据来源：steamapps/libraryfolders.vdf + appmanifest_*.acf
 */

const fs = require('fs');
const path = require('path');

const SKIP_APPIDS = new Set([
  '228980', // Steamworks Common Redistributables
  '1070560', // Steam Linux Runtime
  '1391110', // Steam Linux Runtime - Soldier
  '1628350', // Steam Linux Runtime - Sniper
  '1493710', // Proton Experimental
  '2348590' // Proton Hotfix
]);

const ROOT_CANDIDATES = [
  'C:\\Program Files (x86)\\Steam',
  'C:\\Program Files\\Steam',
  'D:\\Steam',
  'D:\\steam',
  'E:\\Steam',
  'E:\\steam',
  'F:\\Steam',
  'F:\\steam'
];

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function readVdfValue(text, key) {
  const m = text.match(new RegExp(`"${key}"\\s+"([^"]*)"`, 'i'));
  return m ? m[1] : '';
}

/** 解析 libraryfolders.vdf 中的库路径 */
function readLibraryPaths(steamRoot) {
  const vdf = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');
  const paths = new Set([steamRoot]);
  try {
    const text = fs.readFileSync(vdf, 'utf8');
    const re = /"path"\s+"([^"]+)"/g;
    let m;
    while ((m = re.exec(text))) {
      const p = m[1].replace(/\\\\/g, '\\');
      if (p) paths.add(p);
    }
  } catch { /* 忽略 */ }
  return [...paths];
}

function readAppManifests(libraryRoot) {
  const dir = path.join(libraryRoot, 'steamapps');
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }

  const out = [];
  for (const f of files) {
    if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
    try {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      const appid = readVdfValue(text, 'appid');
      const name = readVdfValue(text, 'name');
      const installdir = readVdfValue(text, 'installdir');
      const size = Number(readVdfValue(text, 'SizeOnDisk') || 0);
      if (!appid || !name) continue;
      if (SKIP_APPIDS.has(appid)) continue;
      if (/redistributable/i.test(name)) continue;
      out.push({
        appid,
        name,
        installdir,
        library: libraryRoot,
        size,
        installed: !!(installdir && fs.existsSync(path.join(libraryRoot, 'steamapps', 'common', installdir)))
      });
    } catch { /* 忽略单个损坏文件 */ }
  }
  return out;
}

/** 返回本机 Steam 游戏列表 */
function scanSteamGames() {
  const roots = new Set();
  for (const candidate of ROOT_CANDIDATES) {
    if (fileExists(path.join(candidate, 'steam.exe'))) roots.add(candidate);
  }
  if (!roots.size) return { steamRoot: null, games: [] };

  const libraries = new Set();
  for (const root of roots) {
    for (const lib of readLibraryPaths(root)) libraries.add(lib);
  }

  const seen = new Set();
  const games = [];
  for (const lib of libraries) {
    for (const g of readAppManifests(lib)) {
      if (seen.has(g.appid)) continue;
      seen.add(g.appid);
      games.push(g);
    }
  }
  games.sort((a, b) => a.name.localeCompare(b.name));
  return { steamRoot: [...roots][0], games };
}

module.exports = { scanSteamGames };

'use strict';

/**
 * GOG / EA(Origin) / Battle.net / Ubisoft Connect 连接器。
 * 只读：平台安装清单文件、常见安装目录、平台缓存配置；不读注册表、不登录。
 * 未安装部分需要各平台账号授权接口，这里用「导入游戏清单」纳入。
 */
const fs = require('fs');
const path = require('path');
const {
  dirExists, listDir, findMainExe, topLevelDirs, cleanTitle, makeGame
} = require('./common');

const BN_CODES = [
  [/world of warcraft|\bwow\b/i, 'WOW'], [/diablo\s*(iv|4)/i, 'OSI'],
  [/diablo\s*(iii|3)/i, 'D3'], [/starcraft\s*(ii|2)/i, 'S2'],
  [/overwatch/i, 'Pro'], [/hearthstone/i, 'WTCG'],
  [/heroes of the storm/i, 'Hero'], [/call of duty/i, 'AUKS']
];

const DEFS = {
  gog: {
    label: 'GOG', platform: 'GOG',
    containerRe: /gog/i,
    dirs: ['C:\\Program Files (x86)\\GOG Galaxy\\Games', 'C:\\Program Files\\GOG Games',
      'D:\\GOG Games', 'D:\\Games\\GOG'],
    skipNames: /^(GOG Galaxy|Games|Common|Support|DOSBOX|Cloud Saves)$/i,
    uri: (g) => g.extra.gameId ? `goggalaxy://openGameView/${g.extra.gameId}` : ''
  },
  ea: {
    label: 'EA / Origin', platform: 'EA',
    containerRe: /origin games|ea games|ea desktop|electronic arts/i,
    dirs: ['C:\\Program Files\\EA Games', 'C:\\Program Files (x86)\\Origin Games',
      'D:\\Origin Games', 'D:\\EA Games'],
    skipNames: /^(Origin Games|EA Games|EA Desktop|Electronic Arts|__Installer|Support)$/i,
    uri: () => ''
  },
  battlenet: {
    label: 'Battle.net', platform: 'BATTLENET',
    containerRe: /world of warcraft|diablo|starcraft|overwatch|hearthstone|heroes of the storm|call of duty|battle\.net|blizzard/i,
    dirs: ['C:\\Program Files (x86)\\World of Warcraft', 'C:\\Program Files (x86)\\Diablo III',
      'C:\\Program Files (x86)\\Diablo IV', 'C:\\Program Files (x86)\\StarCraft II',
      'C:\\Program Files (x86)\\Overwatch', 'C:\\Program Files (x86)\\Hearthstone',
      'C:\\Program Files (x86)\\Heroes of the Storm', 'C:\\Program Files (x86)\\Call of Duty'],
    skipNames: /^(Battle\.net|Battle.net|Blizzard Entertainment|Cache|Logs)$/i,
    uri: (g) => {
      for (const [re, code] of BN_CODES) if (re.test(g.title)) return `battlenet://${code}`;
      return '';
    }
  },
  ubisoft: {
    label: 'Ubisoft Connect', platform: 'UBISOFT',
    containerRe: /ubisoft|uplay/i,
    dirs: ['C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games',
      'C:\\Program Files\\Ubisoft\\Ubisoft Game Launcher\\games',
      'D:\\Ubisoft Game Launcher\\games'],
    skipNames: /^(games|Ubisoft Game Launcher|Uplay|cache|savegames)$/i,
    uri: (g) => /^\d+$/.test(g.extra.gameId || '') ? `uplay://launch/${g.extra.gameId}/0` : ''
  }
};

function spawnPlan(exe) {
  return { kind: 'spawn', cmd: exe, args: [], cwd: path.dirname(exe) };
}

function looksLikeGameExe(p) {
  try { return fs.statSync(p).size > 2 * 1024 * 1024; } catch { return false; }
}

function gameFromDir(def, dir, titleOverride) {
  if (!dirExists(dir)) return null;
  const name = path.basename(dir);
  if (def.skipNames.test(name)) return null;
  const exe = findMainExe(dir, cleanTitle(titleOverride || name));
  if (!exe || !looksLikeGameExe(exe)) return null;
  return makeGame({
    title: cleanTitle(titleOverride || name),
    nativeId: titleOverride || name,
    installed: true,
    path: exe,
    launch: spawnPlan(exe),
    note: '安装目录探测 · 直接启动'
  });
}

function scan(key) {
  const def = DEFS[key];
  if (!def) return { games: [], note: '未知来源' };
  const byTitle = new Map();
  const norm = (t) => String(t).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
  const add = (g) => {
    if (!g || !g.title) return;
    const k = norm(g.title);
    const prev = byTitle.get(k);
    if (!prev) { byTitle.set(k, g); return; }
    // 已安装 / 有直接启动方式的记录优先，未安装记录只用于补「库里有」
    if (!prev.installed && g.installed) byTitle.set(k, g);
    else if (prev.launch && !g.launch) { /* 保留更好的 */ }
    else if (!prev.launch && g.launch) byTitle.set(k, g);
  };

  // 1. 默认安装位置：容器下每个子目录一款游戏
  for (const root of def.dirs) {
    if (!dirExists(root)) continue;
    for (const name of listDir(root)) {
      add(gameFromDir(def, path.join(root, name)));
    }
  }

  // 2. 非默认盘 / Program Files 下的平台特征目录
  for (const root of topLevelDirs()) {
    if (!def.containerRe.test(root)) continue;
    // 目录本身就是一个游戏（如 World of Warcraft）
    add(gameFromDir(def, root));
    // 或是一个容器，子目录才是游戏
    for (const name of listDir(root).slice(0, 120)) {
      add(gameFromDir(def, path.join(root, name)));
    }
  }

  const games = [...byTitle.values()].map((g) => {
    if (!g.launch && def.uri) {
      const url = def.uri(g);
      if (url) g.launch = { kind: 'url', url };
    }
    return g;
  }).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));

  return {
    games,
    root: def.dirs.find(dirExists) || '',
    note: games.length
      ? `本机发现 ${games.length} 个（未安装库请用「导入游戏清单」）`
      : '未找到本机记录，可用「导入游戏清单」纳入'
  };
}

module.exports = { scan, DEFS };

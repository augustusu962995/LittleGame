'use strict';

/**
 * Epic Games 连接器：只读本机安装清单（ProgramData\Epic\...\Manifests\*.item）。
 * 未安装库需要 Epic 账号授权接口，本连接器不登录、不取 token；
 * 用户可用「导入游戏清单」把未安装游戏纳入统一库。
 */
const path = require('path');
const {
  fileExists, dirExists, readJson, listDir, findMainExe,
  topLevelDirs, cleanTitle, makeGame
} = require('./common');

function manifestDirs() {
  const pd = process.env.ProgramData || 'C:\\ProgramData';
  const out = [path.join(pd, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')];
  // 有些版本把 Data 放在 LOCALAPPDATA
  const la = process.env.LOCALAPPDATA || '';
  if (la) out.push(path.join(la, 'EpicGamesLauncher', 'Saved', 'Manifests'));
  return out.filter(dirExists);
}

function parseManifest(j) {
  if (!j || !j.AppName || !j.DisplayName) return null;
  const install = String(j.InstallLocation || '').replace(/\//g, '\\');
  const exeName = String(j.LaunchExecutable || '').replace(/\//g, '\\');
  let exe = exeName ? path.join(install, exeName) : '';
  if (!fileExists(exe)) exe = findMainExe(install, cleanTitle(j.DisplayName));
  const ns = j.CatalogNamespace || '';
  const ci = j.CatalogItemId || '';
  const an = j.AppName || '';
  return makeGame({
    title: cleanTitle(j.DisplayName),
    nativeId: an,
    installed: !!exe,
    path: exe || install,
    launch: exe
      ? { kind: 'spawn', cmd: exe, args: [], cwd: path.dirname(exe) }
      : { kind: 'url', url: `com.epicgames.launcher://apps/${encodeURIComponent(ns)}%3A${encodeURIComponent(ci)}%3A${encodeURIComponent(an)}?action=launch&silent=true` },
    note: exe ? '本机已安装 · 直接启动' : '经 Epic 客户端启动',
    extra: { catalogNamespace: ns, catalogItemId: ci, version: j.AppVersionString || '' }
  });
}

function fromManifests() {
  const out = [];
  for (const dir of manifestDirs()) {
    for (const f of listDir(dir)) {
      if (!/\.item$/i.test(f)) continue;
      const g = parseManifest(readJson(path.join(dir, f)));
      if (g) out.push(g);
    }
  }
  return out;
}

/** Program Files / 各盘根目录下形如 "Epic Games\<游戏>" 的安装目录 */
function fromGameDirs() {
  const out = [];
  for (const root of topLevelDirs()) {
    const isContainer = /epic games|epicgames/i.test(path.basename(root));
    const targets = isContainer ? listDir(root).map((n) => path.join(root, n)) : [root];
    for (const dir of targets) {
      if (!dirExists(dir)) continue;
      const name = path.basename(dir);
      if (/^(Epic Games|EpicGamesLauncher|Launcher|DirectXRedist)$/i.test(name)) continue;
      const exe = findMainExe(dir, cleanTitle(name));
      if (!exe) continue;
      // 只认目录名或路径带 epic 特征的，避免把任意软件当游戏
      if (!isContainer && !/epic/i.test(dir)) continue;
      out.push(makeGame({
        title: cleanTitle(name), nativeId: name, installed: true, path: exe,
        launch: { kind: 'spawn', cmd: exe, args: [], cwd: path.dirname(exe) },
        note: '安装目录探测'
      }));
    }
  }
  return out;
}

function scan() {
  const byId = new Map();
  for (const g of fromGameDirs()) byId.set(g.nativeId.toLowerCase(), g);
  for (const g of fromManifests()) {
    const k = g.nativeId.toLowerCase();
    const prev = byId.get(k);
    if (!prev || g.launch) byId.set(k, Object.assign({}, prev, g));
  }
  const games = [...byId.values()].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return {
    games,
    root: manifestDirs()[0] || '',
    note: games.length
      ? `本机已安装 ${games.length} 个（未安装库请用「导入游戏清单」）`
      : '未找到 Epic 安装清单，可用「导入游戏清单」纳入'
  };
}

module.exports = { scan };

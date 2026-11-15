'use strict';

/**
 * 来源注册表：统一「只读扫描 → 统一库对象」。
 * 所有连接器都不登录、不取凭据、不访问第三方破解资源；
 * 未安装游戏只有两条合法来源：Steam 官方 Web API、用户自己导入的清单。
 */
const { hashId } = require('../scanner');
const steam = require('./steam');
const epic = require('./epic');
const stores = require('./stores');
const { makeGame, topLevelDirs } = require('./common');

const SOURCES = [
  { key: 'steam', label: 'Steam', platform: 'STEAM', color: '#66c0f4', glyph: 'STM',
    capability: '已安装 + 官方库（含未安装）', credentials: true,
    hint: '本机清单只读；填官方 API Key 与 SteamID 可把库里未安装的游戏也收进来。' },
  { key: 'epic', label: 'Epic Games', platform: 'EPIC', color: '#3f7bf5', glyph: 'EPC',
    capability: '已安装', credentials: false,
    hint: '读取 ProgramData 里的安装清单；Epic 未安装库需要账号授权，可用下方清单导入。' },
  { key: 'gog', label: 'GOG Galaxy', platform: 'GOG', color: '#a86bf0', glyph: 'GOG',
    capability: '已安装', credentials: false,
    hint: '读取 GOG 注册表键与卸载表；未安装部分可用清单导入。' },
  { key: 'ea', label: 'EA / Origin', platform: 'EA', color: '#f07a4a', glyph: 'EA',
    capability: '已安装', credentials: false,
    hint: '读取 EA / Origin 卸载表与常见安装目录。' },
  { key: 'battlenet', label: 'Battle.net', platform: 'BATTLENET', color: '#4ab8f0', glyph: 'BNet',
    capability: '已安装', credentials: false,
    hint: '读取暴雪卸载表与游戏目录，支持 battlenet:// 启动协议。' },
  { key: 'ubisoft', label: 'Ubisoft Connect', platform: 'UBISOFT', color: '#4f9de0', glyph: 'UBI',
    capability: '已安装', credentials: false,
    hint: '读取 Ubisoft 安装记录与 games 目录。' }
];

function sourceConfig(settings, key) {
  const all = (settings && settings.sources) || {};
  return all[key] || {};
}

function isEnabled(settings, key) {
  return sourceConfig(settings, key).enabled !== false;
}

/** 只读扫描所有来源，不写库；用于设置页状态展示与实际同步 */
function scanAll(settings = {}, force = false) {
  if (force) topLevelDirs(true);
  const out = {};
  for (const def of SOURCES) {
    const cfg = sourceConfig(settings, def.key);
    let result = { games: [], root: '', note: '', cloudCount: 0 };
    if (isEnabled(settings, def.key)) {
      try {
        if (def.key === 'steam') result = steam.scan(cfg);
        else if (def.key === 'epic') result = epic.scan();
        else result = stores.scan(def.key);
      } catch (err) {
        result = { games: [], root: '', note: '读取失败：' + err.message };
      }
    } else {
      result.note = '已关闭';
    }
    const games = result.games || [];
    out[def.key] = {
      key: def.key, label: def.label, platform: def.platform, color: def.color,
      capability: def.capability, hint: def.hint, credentials: !!def.credentials,
      enabled: isEnabled(settings, def.key),
      root: result.root || '', note: result.note || '',
      cloudCount: result.cloudCount || 0,
      total: games.length,
      installed: games.filter((g) => g.installed).length,
      notInstalled: games.filter((g) => !g.installed).length,
      games
    };
  }

  // 用户导入的清单（合法、可覆盖任意平台的未安装游戏）
  const custom = (settings.customLibrary || []).map((row) => makeGame({
    title: row.title,
    nativeId: row.nativeId || row.title,
    appid: row.appid || '',
    installed: row.installed !== false && !!row.path,
    path: row.path || '',
    size: 0,
    launch: row.path && /\.exe$/i.test(row.path) ? { kind: 'spawn', cmd: row.path, args: [], cwd: require('path').dirname(row.path) } : null,
    note: row.source || '自定义清单',
    extra: {
      platformHint: row.platform || 'windows',
      year: row.year || '', developer: row.developer || '',
      genre: row.genre || '', description: row.description || ''
    }
  })).filter((g) => g.title);

  out.custom = {
    key: 'custom', label: '自定义清单', platform: 'windows', color: '#8fbf7f',
    capability: '已安装 + 未安装', credentials: false,
    hint: '导入 CSV / JSON 清单，可把任何平台（含主机、未安装）的游戏纳入统一库。',
    enabled: true, root: '', note: `清单中 ${custom.length} 个条目`,
    total: custom.length,
    installed: custom.filter((g) => g.installed).length,
    notInstalled: custom.filter((g) => !g.installed).length,
    games: custom
  };
  return out;
}

const PLATFORM_HINTS = {
  steam: 'STEAM', epic: 'EPIC', gog: 'GOG', ea: 'EA', origin: 'EA',
  battlenet: 'BATTLENET', blizzard: 'BATTLENET', ubisoft: 'UBISOFT', uplay: 'UBISOFT',
  pc: 'windows', windows: 'windows', switch: 'SWITCH', ns: 'SWITCH',
  ps5: 'PS3', ps4: 'PS3', ps3: 'PS3', ps2: 'PS2', ps1: 'PS1', psp: 'PSP',
  xbox: 'windows', fc: 'FC', nes: 'FC', sfc: 'SFC', snes: 'SFC', gba: 'GBA',
  '3ds': '3DS', wiiu: 'WIIU', md: 'MD', arcade: 'JIEJI'
};

function resolvePlatformHint(raw) {
  const key = String(raw || '').trim().toLowerCase();
  return PLATFORM_HINTS[key] || (/^[A-Z0-9_]+$/.test(String(raw || '')) ? String(raw).toUpperCase() : 'windows');
}

/** 把扫描结果转换为统一库游戏对象（稳定 id，重复扫描不会换 id） */
function toLibraryGames(status) {
  const out = [];
  const now = Date.now();
  for (const def of Object.values(status)) {
    for (const g of (def.games || [])) {
      const platform = def.key === 'custom'
        ? resolvePlatformHint(g.extra && g.extra.platformHint)
        : def.platform;
      const nativeId = g.nativeId || g.title;
      out.push({
        id: hashId(platform + '|' + nativeId),
        title: g.title,
        sortTitle: g.title,
        platform,
        path: g.path || '',
        entry: (g.launch && g.launch.cmd) || null,
        size: g.size || 0,
        added: now,
        playtime: 0, playCount: 0, lastPlayed: 0,
        favorite: false, hidden: false, cover: null, localCover: null,
        source: def.label,
        external: 'src:' + def.key,
        sourceKey: def.key,
        nativeId,
        appid: g.appid || '',
        installed: !!g.installed,
        launch: g.launch || null,
        note: g.note || '',
        metadata: (g.extra && (g.extra.description || g.extra.year || g.extra.developer))
          ? {
              description: g.extra.description || '',
              year: g.extra.year || '',
              developer: g.extra.developer || '',
              genre: g.extra.genre || '',
              origin: '清单'
            }
          : null
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------ 清单导入 */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some((x) => x)) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((x) => x)) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.toLowerCase().replace(/[\s_-]/g, ''));
  const col = (names) => head.findIndex((h) => names.includes(h));
  const iTitle = col(['title', 'name', '游戏名', '名称', '标题']);
  if (iTitle < 0) return [];
  const iPlatform = col(['platform', '平台', '系统']);
  const iSource = col(['source', '来源', '商店', 'store']);
  const iPath = col(['path', '路径', 'exe', '安装路径']);
  const iInstalled = col(['installed', '已安装', '安装状态']);
  const iAppid = col(['appid', 'app', 'id']);
  const iYear = col(['year', '年份', '发行年份']);
  const iDev = col(['developer', '开发商', 'studio']);
  const iGenre = col(['genre', '类型', '分类']);
  const iDesc = col(['description', '简介', '描述', 'summary']);
  const get = (r, i) => (i >= 0 ? String(r[i] || '').trim() : '');
  return rows.slice(1).map((r) => {
    const installedRaw = get(r, iInstalled).toLowerCase();
    const p = get(r, iPath);
    return {
      title: get(r, iTitle),
      platform: get(r, iPlatform) || 'pc',
      source: get(r, iSource) || '自定义清单',
      path: p,
      installed: installedRaw ? !['0', 'false', 'no', '否', '未安装'].includes(installedRaw) : !!p,
      appid: get(r, iAppid),
      year: get(r, iYear), developer: get(r, iDev),
      genre: get(r, iGenre), description: get(r, iDesc)
    };
  }).filter((r) => r.title);
}

function parseList(text, filename = '') {
  const trimmed = String(text || '').trim();
  let rows = [];
  if (/^\s*[\[{]/.test(trimmed)) {
    let j = null;
    try { j = JSON.parse(trimmed); } catch { return { ok: false, error: 'JSON 解析失败' }; }
    const arr = Array.isArray(j) ? j : (j.games || j.items || []);
    rows = arr.map((x) => ({
      title: x.title || x.name || x.Title || x['游戏名'] || '',
      platform: x.platform || x.Platform || x['平台'] || 'pc',
      source: x.source || x.store || x['来源'] || '自定义清单',
      path: x.path || x.exe || '',
      installed: x.installed !== undefined ? !!x.installed : !!x.path,
      appid: String(x.appid || x.id || ''),
      year: String(x.year || ''), developer: x.developer || '',
      genre: x.genre || '', description: x.description || x.summary || ''
    })).filter((r) => r.title);
  } else {
    rows = parseCsv(text);
  }
  if (!rows.length) return { ok: false, error: '没有读到条目；CSV 至少要有 title 列' };
  return { ok: true, rows };
}

const TEMPLATE_CSV = [
  'title,platform,source,path,installed,appid,year,developer,genre,description',
  '"示例：赛博朋克 2077",pc,GOG,,否,,2020,CD Projekt RED,RPG,开放世界动作角色扮演',
  '"示例：Hades",steam,"Steam 库",,是,1145360,2020,Supergiant Games,Roguelike,',
  '"示例：塞尔达传说 旷野之息",SWITCH,主机,,否,,2017,任天堂,动作冒险,'
].join('\r\n');

module.exports = { SOURCES, scanAll, toLibraryGames, parseList, TEMPLATE_CSV, isEnabled, sourceConfig };

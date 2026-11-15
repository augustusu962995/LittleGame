'use strict';

/**
 * Steam 连接器：本机库清单（已安装）+ 官方 Web API（含未安装）。
 * 云端列表只在用户点「同步」时异步拉取并写入本地缓存；启动与扫描路径零网络阻塞。
 * 官方接口：IPlayerService/GetOwnedGames，Key 由用户自行在 steamcommunity.com/dev/apikey 申请。
 */
const { scanSteamGames } = require('../steam');
const { curlJsonAsync, makeGame } = require('./common');

function local() {
  try {
    const r = scanSteamGames();
    return { root: r.steamRoot, games: r.games || [] };
  } catch { return { root: '', games: [] }; }
}

/** 异步刷新官方「已拥有」列表；返回 {games,error} */
async function refreshOwned(cfg = {}) {
  const apiKey = String(cfg.apiKey || '').trim();
  const steamId = String(cfg.steamId || '').trim();
  if (!apiKey || !steamId) return { games: [], error: '未配置 API Key / SteamID' };
  const url = 'https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/' +
    `?key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId)}` +
    '&format=json&include_appinfo=1&include_played_free_games=1';
  const data = await curlJsonAsync(url, 15000);
  const games = data && data.response && Array.isArray(data.response.games) ? data.response.games : null;
  if (!games) return { games: [], error: '官方接口未返回库数据（检查 Key、SteamID 与隐私设置）' };
  return { games: games.filter((g) => g.appid && g.name), error: '' };
}

function scan(cfg = {}) {
  const loc = local();
  const cache = cfg.ownedCache || {};
  const cloud = Array.isArray(cache.games) ? cache.games : [];
  const byId = new Map();

  for (const g of cloud) {
    const id = String(g.appid || '');
    if (!id) continue;
    byId.set(id, makeGame({
      title: g.name || ('App ' + id),
      nativeId: id,
      appid: id,
      installed: false,
      size: 0,
      path: `steam://rungameid/${id}`,
      launch: { kind: 'url', url: `steam://rungameid/${id}` },
      note: 'Steam 库中 · 未安装',
      extra: { playtimeForever: g.playtime_forever || 0 }
    }));
  }

  for (const g of loc.games) {
    const id = String(g.appid || '');
    if (!id) continue;
    const prev = byId.get(id);
    byId.set(id, makeGame({
      title: g.name || (prev && prev.title) || ('App ' + id),
      nativeId: id,
      appid: id,
      installed: true,
      size: g.size || 0,
      path: `steam://rungameid/${id}`,
      launch: { kind: 'url', url: `steam://rungameid/${id}` },
      note: '本机已安装',
      extra: Object.assign({}, prev && prev.extra, { library: g.library || '', installdir: g.installdir || '' })
    }));
  }

  const games = [...byId.values()].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return {
    games,
    root: loc.root,
    note: cloud.length
      ? `官方库 ${cloud.length} 个 · 本机已安装 ${loc.games.length} 个`
      : `本机已安装 ${loc.games.length} 个；填 API Key 可纳入未安装游戏`,
    cloudCount: cloud.length
  };
}

module.exports = { scan, local, refreshOwned };

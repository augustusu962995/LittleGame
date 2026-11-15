'use strict';

/**
 * 元数据补全：只使用 Steam 官方公开接口（appdetails / storesearch）与官方 CDN。
 * 无账号、无密钥、无第三方破解源；结果落盘缓存，失败条目短期不重试。
 * 所有网络请求均为异步，不会卡住 Electron 界面。
 */
const fs = require('fs');
const path = require('path');
const { curlJsonAsync, curlBufferAsync } = require('./sources/common');

const CACHE_TTL = 30 * 24 * 3600 * 1000;
const FAIL_TTL = 7 * 24 * 3600 * 1000;

function cacheDir(dataDir) {
  const d = path.join(dataDir, 'metadata');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function cachePath(dataDir, id) {
  return path.join(cacheDir(dataDir), String(id).replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
}

function readCache(dataDir, id) {
  try { return JSON.parse(fs.readFileSync(cachePath(dataDir, id), 'utf8')); }
  catch { return null; }
}

function writeCache(dataDir, id, obj) {
  try { fs.writeFileSync(cachePath(dataDir, id), JSON.stringify(obj, null, 2)); }
  catch { /* 缓存写失败不影响主流程 */ }
}

function invalidate(dataDir, id) {
  try { fs.unlinkSync(cachePath(dataDir, id)); } catch { /* noop */ }
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6])>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\[\/?(?:b|i|u|h1|h2|h3|list|\*)\]?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function norm(t) {
  return String(t || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
}

async function appdetails(appid) {
  const url = `https://store.steampowered.com/api/appdetails?appids=${encodeURIComponent(appid)}&l=schinese&cc=cn`;
  const j = await curlJsonAsync(url, 12000);
  const hit = j && j[String(appid)];
  return hit && hit.success && hit.data ? hit.data : null;
}

async function storesearch(title) {
  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(title)}&l=schinese&cc=cn`;
  const j = await curlJsonAsync(url, 12000);
  const items = j && Array.isArray(j.items) ? j.items : [];
  const target = norm(title);
  if (!target || target.length < 3) return null;
  const scored = items.map((it) => {
    const n = norm(it.name);
    let score = 0;
    if (n === target) score = 100;
    else if (n.includes(target) || target.includes(n)) score = 70;
    return { id: it.id, name: it.name, score };
  }).sort((a, b) => b.score - a.score);
  return scored.length && scored[0].score >= 70 ? scored[0].id : null;
}

function fromStore(data, appid) {
  const release = (data.release_date && data.release_date.date) || '';
  const year = (String(release).match(/(19|20)\d{2}/) || [])[0] || '';
  return {
    title: data.name || '',
    description: stripHtml(data.short_description || data.about_the_game || '').slice(0, 700),
    developer: (data.developers || []).join('、'),
    publisher: (data.publishers || []).join('、'),
    year,
    genres: (data.genres || []).map((g) => g.description).slice(0, 4),
    score: data.metacritic ? String(data.metacritic.score) : '',
    appid: String(appid),
    origin: 'Steam 官方商店'
  };
}

/** 下载官方竖版封面到本地 coverDir，返回相对路径 */
async function downloadCover(game, appid, coverDir) {
  const dir = path.join(coverDir, String(game.platform || 'PC'));
  fs.mkdirSync(dir, { recursive: true });
  const rel = `${game.platform || 'PC'}/${game.id}.jpg`;
  const dest = path.join(dir, game.id + '.jpg');
  if (fs.existsSync(dest) && fs.statSync(dest).size > 800) return rel;
  const urls = [
    `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900.jpg`,
    `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`
  ];
  for (const u of urls) {
    const buf = await curlBufferAsync(u, 12000);
    if (buf) {
      fs.writeFileSync(dest, buf);
      return rel;
    }
  }
  return null;
}

/** 为单个游戏抓元数据；返回 {metadata, cover} */
async function fetchFor(game, dataDir, coverDir, { force = false } = {}) {
  // 用户手写的资料不覆盖
  if (!force && game.metadata && game.metadata.origin === '手动填写') {
    return { metadata: game.metadata, cover: null };
  }
  const cached = force ? null : readCache(dataDir, game.id);
  if (cached && cached.metadata && Date.now() - (cached.updatedAt || 0) < CACHE_TTL) {
    return { metadata: cached.metadata, cover: cached.cover || null };
  }
  if (cached && cached.failedAt && Date.now() - cached.failedAt < FAIL_TTL && !force) {
    return { metadata: null, cover: null };
  }

  let appid = game.appid || '';
  if (!appid && /rungameid\/(\d+)/i.test(String(game.path || ''))) {
    appid = String(game.path).match(/rungameid\/(\d+)/)[1];
  }
  let data = appid ? await appdetails(appid) : null;
  let matchedBy = 'appid';
  if (!data) {
    const found = await storesearch(game.title);
    if (found) {
      data = await appdetails(found);
      appid = String(found);
      matchedBy = 'title';
    }
  }
  if (!data) {
    writeCache(dataDir, game.id, { failedAt: Date.now(), title: game.title });
    return { metadata: null, cover: null };
  }

  const result = fromStore(data, appid);
  result.matchedBy = matchedBy;
  result.updatedAt = Date.now();
  const cover = await downloadCover(game, appid, coverDir);
  writeCache(dataDir, game.id, { metadata: result, cover, updatedAt: Date.now(), title: game.title });
  return { metadata: result, cover };
}

/** 批量补全：限量 + 3 并发，异步不阻塞 UI */
async function enrichGames(games, dataDir, coverDir, onOne, limit = 20) {
  const picked = games.filter((g) => {
    if (g.metadata && g.metadata.origin === '手动填写') return false;
    const c = readCache(dataDir, g.id);
    if (c && c.metadata && Date.now() - (c.updatedAt || 0) < CACHE_TTL) return false;
    if (c && c.failedAt && Date.now() - c.failedAt < FAIL_TTL) return false;
    return true;
  }).slice(0, limit);

  let cursor = 0, done = 0;
  const worker = async () => {
    while (cursor < picked.length) {
      const g = picked[cursor++];
      let r = { metadata: null, cover: null };
      try { r = await fetchFor(g, dataDir, coverDir); } catch { /* 单条失败继续 */ }
      done += 1;
      if (onOne) onOne(g, r, done, picked.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { done, total: picked.length };
}

module.exports = { fetchFor, enrichGames, readCache, writeCache, invalidate, stripHtml, cacheDir };

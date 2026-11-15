'use strict';

/**
 * 批量整理：给「不像人话」的游戏名找回正式名。
 *
 * 三类来源依次尝试，命中即停：
 *   1. 本地汉化词典（离线、零风险）
 *   2. 官方图库索引精确匹配（英文全名）
 *   3. 首字母缩写匹配：aof3 → Art of Fighting 3、sf2 → Street Fighter II
 *
 * 原则与汉化一致：没把握就不动。改名前原名存进 titleEn，搜索仍可命中。
 */

const fs = require('fs');
const path = require('path');
const hanhua = require('./hanhua');
const { normalize, curlGet } = require('./covers');
const { getPlatform } = require('./platforms');

/* ------------------------------------------------------------ 判定 */

/** ROM 短名特征：全小写、无空格、字母数字混合且长度短 */
function looksRaw(title) {
  const t = String(title || '').trim();
  if (!t || /[\u4e00-\u9fa5]/.test(t)) return false;
  if (/\s/.test(t)) return false;
  if (!/^[a-z0-9_.-]{2,16}$/i.test(t)) return false;
  if (/^[a-z]+$/.test(t) && t.length > 12) return false;
  return true;
}

/** 名字里带「修改版/无限命」这类私改标记的，不动 */
function isHacked(title) {
  return /(无限命|无限血|无敌|加强版|汉化版|中文版|修改版|完美版|齐全|hack|beta)/i.test(String(title || ''));
}

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };

/** 取「主标题」：去掉破折号副标题和括号地区后缀 */
function mainName(name) {
  return String(name || '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .split(/\s+[-\u2013\u2014]\s+/)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

/** 首字母缩写：Art of Fighting 3 → aof3，Street Fighter II → sf2 */
function acronymOf(name) {
  const base = mainName(name);
  if (!base) return '';
  const words = base.split(/[\s:,.!?'\u00b7]+/).filter(Boolean);
  if (words.length < 2) return '';
  let out = '';
  for (const w of words) {
    const low = w.toLowerCase();
    if (/^\d+$/.test(w)) { out += w; continue; }
    if (ROMAN[low]) { out += ROMAN[low]; continue; }
    out += low[0];
  }
  return out;
}

/* ------------------------------------------------------------ 索引 */

const acronymCache = new WeakMap();

function acronymMap(index) {
  if (!index || !index.names) return null;
  if (acronymCache.has(index)) return acronymCache.get(index);
  const map = new Map();
  for (const name of index.names) {
    const ac = acronymOf(name);
    if (!ac || ac.length < 3 || ac.length > 14) continue;
    const prev = map.get(ac);
    // 同名缩写取主标题最短的那条（通常就是正传本体）
    if (!prev || mainName(name).length < mainName(prev).length) map.set(ac, name);
  }
  acronymCache.set(index, map);
  return map;
}

/**
 * 从官方索引里找这个游戏的正式名。
 * @returns {string|null} 索引里的原始文件名（不含 .png）
 */
function matchOfficial(index, title, romName) {
  if (!index) return null;
  const tries = [romName, title]
    .map((x) => String(x || '').replace(/\.[^.]+$/, '').trim())
    .filter(Boolean);

  for (const t of tries) {
    const n = normalize(t);
    if (!n) continue;
    if (index.exact.has(n)) return index.exact.get(n);
  }

  // 缩写：只对短名/脏名启用，正规英文名走前缀匹配更准
  const amap = acronymMap(index);
  if (amap) {
    for (const t of tries) {
      const key = normalize(t).replace(/\s+/g, '');
      if (key.length < 3 || key.length > 14) continue;
      if (!/^[a-z0-9]+$/.test(key)) continue;
      const hit = amap.get(key);
      if (hit) return hit;
    }
  }

  for (const t of tries) {
    const n = normalize(t);
    if (!n || n.length < 5) continue;
    // 前缀命中可能有一串（Sengoku / Sengoku 2 / Sengoku 3…），取主标题最短的那个，
    // 但只接受「编号续作」这种安全的尾巴：sengoku → Sengoku Ace 是两款不同游戏，宁可不改
    let best = null;
    for (const it of index.list) {
      if (it.n === n) return it.name;
      if (!it.n.startsWith(n + ' ')) continue;
      const tail = it.n.slice(n.length + 1).trim();
      if (!/^(\d{1,2}|[ivx]{1,4})$/.test(tail)) continue;
      if (!best || it.name.length < best.length) best = it.name;
    }
    if (best) return best;
  }
  return null;
}

/* ------------------------------------------------------------ 单个游戏 */

/**
 * 给一个游戏算出更合适的名字。不改动游戏对象，返回建议。
 * @returns {{title:string, titleEn:string|null, why:string}|null}
 */
function suggest(game, index) {
  const title = String(game.title || '').trim();
  if (!title) return null;
  if (game.titleOverride) return null;          // 手动改过的不动
  if (isHacked(title)) return null;             // 私改版名字是人手工起的，不动
  if (isBios(title)) return null;               // BIOS 不是游戏
  if (/[\u4e00-\u9fa5]/.test(title)) return null; // 已经是中文

  // 1) 词典直译
  const zh = hanhua.toChinese(title);
  if (zh && zh !== title) return { title: zh, titleEn: game.titleEn || title, why: 'dict' };

  const platform = getPlatform(game.platform);
  const romName = path.basename(String(game.path || '')).replace(/\.[^.]+$/, '');

  // 2) 官方索引（先按游戏文件名，再按标题）
  if (platform && platform.system) {
    const official = matchOfficial(index, title, romName);
    if (official) {
      const officialMain = mainName(official);
      const zhOfficial = hanhua.toChinese(officialMain) || hanhua.toChinese(official);
      if (zhOfficial) return { title: zhOfficial, titleEn: officialMain, why: 'index+dict' };
      // 翻不出来但原名是乱码 → 至少换成英文全名
      if (looksRaw(title) && officialMain.length > title.length + 2) {
        return { title: officialMain, titleEn: title, why: 'index' };
      }
    }
  }

  // 3) 词典反查：中文别名已知的（如三目童子），补个英文正名
  return null;
}

/* ------------------------------------------------------------ 街机 ROM 名 → 正式名 */
/**
 * 街机短名（aof3 / blswhstl）在官方图库里对不上字面，靠一份 ROM 对照表还原。
 * 表只缓存到本机，命中一次以后不再联网。
 */
const ARCADE_API = 'https://adb.arcadeitalia.net/service_scraper.php?ajax=query_mame&game_name=';
const ARCADE_TTL = 180 * 24 * 3600 * 1000;
const ARCADE_MISS_TTL = 14 * 24 * 3600 * 1000;

let arcadeCache = null;
let arcadeCachePath = null;

function arcadeStore(dataDir) {
  if (arcadeCache) return arcadeCache;
  arcadeCachePath = path.join(dataDir, 'arcade-names.json');
  try {
    arcadeCache = JSON.parse(fs.readFileSync(arcadeCachePath, 'utf8')) || {};
  } catch {
    arcadeCache = {};
  }
  return arcadeCache;
}

function saveArcadeStore() {
  if (!arcadeCachePath || !arcadeCache) return;
  try {
    fs.writeFileSync(arcadeCachePath, JSON.stringify(arcadeCache), 'utf8');
  } catch { /* 缓存写失败不影响主流程 */ }
}

/** BIOS / 主板 ROM 不是游戏，别给它们改名 */
const BIOS_NAMES = new Set(['neogeo', 'neogeocd', 'pgm', 'pgm2', 'naomi', 'naomi2', 'awbios', 'bios', 'mame', 'hbmame', 'chihiro', 'triforce']);

function isBios(title) {
  return BIOS_NAMES.has(String(title || '').trim().toLowerCase());
}

/**
 * 街机名清洗：去掉 (World) / (US, revision 1) 地区和修订尾巴，
 * 「A / B」这种一game多名的只取第一个；但「X - 2nd Squad」的副标题要留着，
 * 否则 Shock Troopers - 2nd Squad 会退化成 Shock Troopers。
 */
function cleanArcade(title) {
  return String(title || '')
    .replace(/\s*\([^)]*\)/g, ' ')
    .split(/\s+\/\s+/)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 查一个街机 ROM 的正式名（带本地缓存 + 负缓存）
 * @returns {Promise<string|null>}
 */
async function lookupArcadeTitle(rom, dataDir) {
  const key = String(rom || '').toLowerCase().trim();
  if (!key) return null;
  const store = arcadeStore(dataDir);
  const hit = store[key];
  const now = Date.now();
  if (hit) {
    const ttl = hit.t ? ARCADE_TTL : ARCADE_MISS_TTL;
    // 旧缓存里存的是没清洗的原始名，读的时候再过一遍
    if (now - (hit.at || 0) < ttl) return hit.t ? cleanArcade(hit.t) : null;
  }
  const res = await curlGet(ARCADE_API + encodeURIComponent(key), 15000);
  let title = null;
  if (res.ok) {
    try {
      const json = JSON.parse(res.buffer.toString('utf8'));
      const row = (json && json.result && json.result[0]) || null;
      // 只认游戏名完全对得上的结果，避免别名的兄弟版本串味
      if (row && String(row.game_name || '').toLowerCase() === key) {
        title = cleanArcade(row.title) || null;
      }
    } catch { /* 解析失败当作没找到 */ }
  }
  store[key] = { t: title, at: now };
  saveArcadeStore();
  return title;
}

/** 街机短名才需要联网查表 */
const ARCADE_KEYS = new Set(['JIEJI', 'Naomi']);

/**
 * 完整解析一个游戏的新名字：本地词典 / 官方索引 → 街机 ROM 对照表。
 * @returns {Promise<{title:string,titleEn:string|null,why:string}|null>}
 */
async function resolve(game, index, dataDir) {
  const hit = suggest(game, index);
  if (hit) return hit;

  const platform = getPlatform(game.platform);
  if (!platform || !ARCADE_KEYS.has(platform.key)) return null;
  const title = String(game.title || '').trim();
  if (!title || game.titleOverride || isHacked(title) || isBios(title) || !looksRaw(title)) return null;

  const official = await lookupArcadeTitle(title, dataDir);
  if (!official) return null;
  const zh = hanhua.toChinese(official) || hanhua.toChinese(mainName(official));
  const next = zh || official;
  if (!next || next === title) return null;
  return { title: next, titleEn: official, why: zh ? 'arcade+dict' : 'arcade' };
}

module.exports = {
  suggest, resolve, matchOfficial, looksRaw, acronymOf, mainName, isHacked, isBios,
  lookupArcadeTitle, cleanArcade
};

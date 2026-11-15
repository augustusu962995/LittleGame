'use strict';

/**
 * Steam 名称索引：把「游戏名」翻译成「Steam appid」。
 *
 * 为什么要有这个：Steam 的搜索接口（store.steampowered.com/api/storesearch）
 * 和 api.steampowered.com 在国内网络基本连不上，但图片 CDN
 * （cdn.cloudflare.steamstatic.com）是通的。
 * 所以把官方应用清单（约 13.6 万条）随包带一份，本地做名字匹配，
 * 拿到 appid 之后直接拼 CDN 地址取海报——全程不需要任何被墙的接口。
 *
 * 索引优先读 data/steam-applist.json.gz（可在设置里联网更新），
 * 没有就用随包的 assets/steam-applist.json.gz。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/** 名字归一：只留字母数字，全部小写（"Monster Hunter: World" → "monsterhunterworld"） */
function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** 词表缩写：One Piece Pirate Warriors 3 → oppw3；Assassin's Creed IV Black Flag → ac4bf */
const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10', xi: '11', xii: '12' };

function acronymOf(name) {
  const words = String(name || '')
    .replace(/[®™©]/g, ' ')
    // Assassin's → Assassins：撇号直接粘回去，否则会多出一个孤立的 s 词
    .replace(/['’`]s\b/gi, 's')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const skip = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'for', 'to']);
  let out = '';
  for (const w of words) {
    const low = w.toLowerCase();
    if (skip.has(low)) continue;
    // 罗马数字当成数字用：IV → 4，这样 "Creed IV Black Flag" 缩成 c4bf
    if (ROMAN[low]) { out += ROMAN[low]; continue; }
    out += w[0];
    // 纯数字词整段保留（3 → 3）
  }
  // 末尾的版本数字：名字里最后一串数字单独补上（有时被分词吞掉）
  const tail = String(name).match(/(\d+)\s*$/);
  if (tail && !/\d$/.test(out)) out += tail[1];
  return out.toLowerCase();
}

let state = null;

function readList(file) {
  try {
    const buf = fs.readFileSync(file);
    const text = /\.gz$/i.test(file) ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
    const list = JSON.parse(text);
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

/**
 * 建索引。三张表各管一类匹配：
 *   byNorm  严格归一后完全相等（最可靠）
 *   byWord  去空格小写后相等（"MonsterHunterWorld" 对不上，但 "ForzaHorizon5" 这种能对上）
 *   byAcro  词首缩写（解决 oppw3 / ac4bf 这类文件名缩写）
 */
function buildIndex(list) {
  const byNorm = new Map();
  const byWord = new Map();
  const byAcro = new Map();
  // 去掉数字后的基名：解决 forzahorizon6 ↔ Forza Horizon 5 这类「只差一个数字」的情况
  const byNoNum = new Map();

  for (const row of list) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const id = Number(row[0]);
    const name = String(row[1] || '');
    if (!id || !name) continue;

    const k = norm(name);
    if (!k) continue;
    if (!byNorm.has(k)) byNorm.set(k, { id, name });
    const w = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (w && !byWord.has(w)) byWord.set(w, { id, name });

    const a = acronymOf(name);
    if (a && a.length >= 3) {
      // 同一个缩写有多条时，留名字最短的（通常就是正传/本体）
      const prev = byAcro.get(a);
      if (!prev || name.length < prev.name.length) byAcro.set(a, { id, name });
    }

    const base = k.replace(/\d+$/, '');
    if (base && base !== k && base.length >= 5) {
      const num = Number((k.match(/(\d+)$/) || [])[1]) || 0;
      if (!byNoNum.has(base)) byNoNum.set(base, []);
      byNoNum.get(base).push({ id, name, num });
    }
  }
  return { byNorm, byWord, byAcro, byNoNum, size: list.length };
}

/** 加载索引（带缓存）；file 依次尝试，第一个能读的生效 */
function load(files) {
  if (state) return state;
  for (const f of [].concat(files)) {
    if (!f || !fs.existsSync(f)) continue;
    const list = readList(f);
    if (list && list.length) {
      state = buildIndex(list);
      state.file = f;
      return state;
    }
  }
  state = { byNorm: new Map(), byWord: new Map(), byAcro: new Map(), size: 0, file: null };
  return state;
}

function isReady() {
  return !!(state && state.size);
}

/**
 * 从文件名猜游戏名：去掉安装器后缀、引擎产物后缀、版本号，
 * 拆开驼峰，中文名走一遍常见别名表。
 */
function candidates(title) {
  const raw = String(title || '').replace(/\s*-\s*快捷方式\s*$/, '').trim();
  const out = [];
  const add = (s) => {
    const t = String(s || '').replace(/[®™©]/g, ' ').replace(/\s+/g, ' ').trim();
    if (t.length >= 2 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };

  add(raw);
  add(raw.replace(/\.[a-z0-9]{2,4}$/i, ''));

  // 引擎 / 打包产物后缀：SB-Win64-Shipping、xxx-Win64-Shipping、xxx_Data
  let s = raw.replace(/\.[a-z0-9]{2,4}$/i, '');
  s = s.replace(/[-_ ](win64|win32|x64|x86)([-_ ]shipping)?$/i, '');
  s = s.replace(/[-_ ]shipping$/i, '');
  s = s.replace(/[-_ ](data|binaries|content|game)$/i, '');
  s = s.replace(/[-_ ](setup|install|launcher|start|play)$/i, '');
  // 尾部版本缩写：AC4BFSP → AC4BF。正则的 $ 会优先匹配更靠左的 FSP，
  // 所以单独再剥一次 SP，两种结果都留作候选
  if (s.length <= 14) {
    add(s.replace(/(?:GOTY|FSP|SP|HD|DX|CE)$/i, ''));
    add(s.replace(/SP$/i, ''));
  }
  add(s.replace(/[-_ ](sp|fsp|goty|hd|re|dx|ce)$/i, ''));
  add(s);

  // 版本号尾巴
  add(s.replace(/[-_ ]?v?\d+(\.\d+)+$/i, ''));
  add(s.replace(/[-_ ]?(goty|definitive|deluxe|ultimate|complete|remastered|hd)$/i, ''));

  // 驼峰 / 单词数字拆分
  const camel = (t) => t.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2');
  add(camel(s));
  add(camel(raw.replace(/\.[a-z0-9]{2,4}$/i, '')));

  // 括号内容（地区、版本）去掉
  add(raw.replace(/[（(\[][^）)\]]*[）)\]]/g, ' '));
  // 冒号副标题：主标题也当候选
  add(raw.split(/[:：]/)[0]);

  return out;
}

/** 按名字找 appid；找不到返回 null */
function findByName(title) {
  const idx = state;
  if (!idx || !idx.size) return null;
  const cands = candidates(title);

  for (const c of cands) {
    const k = norm(c);
    const hit = idx.byNorm.get(k) || idx.byWord.get(k);
    if (hit) return { ...hit, score: 1, how: 'exact' };
  }

  // 缩写：文件名常是 oppw3 / ac4bf 这种，要求候选本身也是「短缩写」形态
  for (const c of cands) {
    const k = norm(c);
    if (k.length < 3 || k.length > 10) continue;
    const hit = idx.byAcro.get(k);
    if (hit) return { ...hit, score: 0.85, how: 'acronym' };
  }

  // 只差一个数字的续作：forzahorizon6 → Forza Horizon 5
  for (const c of cands) {
    const k = norm(c);
    const base = k.replace(/\d+$/, '');
    if (!base || base.length < 5) continue;
    const list = idx.byNoNum.get(base);
    if (!list || !list.length) continue;
    const want = Number((k.match(/(\d+)$/) || [])[1]) || 0;
    list.sort((a, b) => Math.abs(a.num - want) - Math.abs(b.num - want) || a.name.length - b.name.length);
    return { id: list[0].id, name: list[0].name, score: 0.62, how: 'series' };
  }

  // 前缀：候选是官方名的前半截（"Forza Horizon" vs "Forza Horizon 5"）
  for (const c of cands) {
    const k = norm(c);
    if (k.length < 6) continue;
    let best = null;
    for (const [key, val] of idx.byNorm) {
      if (key === k) { best = val; break; }
      if (key.startsWith(k) && key.length - k.length <= 12) {
        if (!best || val.name.length < best.name.length) best = val;
      }
    }
    if (best) return { ...best, score: 0.7, how: 'prefix' };
  }

  return null;
}

module.exports = { load, isReady, findByName, candidates, norm, acronymOf, buildIndex };

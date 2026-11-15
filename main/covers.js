'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { getPlatform } = require('./platforms');
const applist = require('./applist');
const imgsearch = require('./imgsearch');

const LIBRETRO = 'https://thumbnails.libretro.com';
const CDN = 'https://gcore.jsdelivr.net/gh/libretro-thumbnails';
const INDEX_TTL = 30 * 24 * 3600 * 1000; // 清单缓存 30 天

/* ------------------------------------------------------------ curl */
let curlBin = null;
function resolveCurl() {
  if (curlBin !== null) return curlBin;
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  for (const bin of [path.join(sysRoot, 'System32', 'curl.exe'), 'curl']) {
    try {
      const r = spawnSync(bin, ['--version'], { windowsHide: true, timeout: 4000 });
      if (r.status === 0) { curlBin = bin; return curlBin; }
    } catch { /* 继续尝试 */ }
  }
  curlBin = false;
  return curlBin;
}

function curlGet(url, timeoutMs = 20000) {
  const bin = resolveCurl();
  if (!bin) return Promise.resolve({ ok: false, status: -1 });
  return new Promise((resolve) => {
    const args = [
      '-sS', '-L', '--ssl-no-revoke', '--max-time', String(Math.ceil(timeoutMs / 1000)),
      '-A', 'Mozilla/5.0 LittleGame/1.1', '-w', '\n__HTTP__%{http_code}', url
    ];
    const child = spawn(bin, args, { windowsHide: true });
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    child.stdout.on('data', (c) => {
      chunks.push(c);
      size += c.length;
      if (size > 64 * 1024 * 1024) child.kill();
    });
    child.stderr.on('data', () => {});
    child.on('close', () => {
      const raw = Buffer.concat(chunks).toString('binary');
      const m = raw.match(/\n__HTTP__(\d{3})$/);
      const status = m ? Number(m[1]) : 0;
      const body = m ? raw.slice(0, m.index) : raw;
      if (status === 200 && body.length) finish({ ok: true, buffer: Buffer.from(body, 'binary') });
      else finish({ ok: false, status });
    });
    child.on('error', () => finish({ ok: false, status: -1 }));
    setTimeout(() => { try { child.kill(); } catch { /* 忽略 */ } }, timeoutMs + 3000);
  });
}

/* ------------------------------------------------------------ 中文名 → 英文名 */
const CN_ALIAS = [
  ['重装机兵', 'Metal Max'], ['魂斗罗', 'Contra'], ['坦克大战', 'Battle City'],
  ['三目童子', 'Mitsume ga Tooru'], ['冒险岛', 'Adventure Island'], ['加纳战机', 'Gun-Nac'],
  ['双截龙', 'Double Dragon'], ['幽游白书', 'Yuu Yuu Hakusho'], ['影子传说', 'The Legend of Kage'],
  ['忍者神龟', 'Teenage Mutant Ninja Turtles'], ['忍者龙剑传', 'Ninja Gaiden'],
  ['成龙踢馆', 'Spartan X'], ['松鼠大作战', "Chip 'n Dale Rescue Rangers"],
  ['沙罗曼蛇', 'Salamander'], ['超级马里奥', 'Super Mario Bros'], ['马里奥', 'Super Mario Bros'],
  ['塞尔达传说', 'The Legend of Zelda'], ['口袋妖怪', 'Pokemon'], ['囗袋妖怪', 'Pokemon'],
  ['龙珠', 'Dragon Ball'], ['怒之铁拳', 'Streets of Rage'], ['蝙蝠侠', 'Batman'],
  ['惩罚者', 'The Punisher'], ['超级忍', 'Shinobi'], ['阿拉丁', 'Aladdin'],
  ['快打旋风', 'Final Fight'], ['圆桌武士', 'Knights of the Round'], ['恶魔城', 'Castlevania'],
  ['火箭骑士', 'Rocket Knight'], ['炸弹人', 'Bomberman'], ['俄罗斯方块', 'Tetris'],
  ['最终幻想', 'Final Fantasy'], ['真女神转生', 'Shin Megami Tensei'],
  ['侠盗猎车手', 'Grand Theft Auto'], ['古惑狼', 'Crash Bandicoot'],
  ['网球王子', 'Tennis no Ouji-sama'], ['赤色要塞', 'Jackal'], ['绿色兵团', "Rush'n Attack"],
  ['荒野大镖客', 'Gun.Smoke'], ['洛克人', 'Mega Man'], ['功夫', 'Kung Fu'],
  ['热血', 'Kunio-kun'], ['快打刑事', 'Riot City'], ['雷鸟', 'Thunderbirds']
];

const HACK_WORDS = /(无限命|无限血|无敌版|无敌|加强版|汉化版|中文版|修改版|完全版|国际版|日版|欧版|美版|版本|hack|HACK|作弊|不减|齐全|完美|代|版)/g;

function cnToEn(title) {
  const src = String(title || '');
  const hit = CN_ALIAS.find(([cn]) => src.includes(cn));
  if (!hit) return null;
  const [cn, en] = hit;
  let rest = src.slice(src.indexOf(cn) + cn.length);
  rest = rest.replace(HACK_WORDS, ' ').replace(/[：:，,、。.\-]/g, ' ');
  const numMatch = rest.match(/(\d{1,2}|I{1,3}|IV|V|VI{0,3}|XX)/);
  const num = numMatch ? numMatch[1] : '';
  return num ? `${en} ${num}` : en;
}

/* ------------------------------------------------------------ 名称归一 */
function normalize(name) {
  let s = String(name || '').toLowerCase();
  s = s.replace(/\.(zip|7z|nes|smc|sfc|gba|gb|gbc|md|bin|gen|iso|cue|chd|gdi|cdi|3ds|cci|cxi|cia|3dsx|nsp|xci|wud|wux|rpx|lnk|exe)$/i, '');
  s = s.replace(/&/g, ' and ');
  s = s.replace(/[（(][^）)]*[）)]/g, ' ');
  s = s.replace(/\[[^\]]*\]/g, ' ');
  s = s.replace(/\b(the|a|an)\b/g, ' ');
  s = s.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

function buildIndex(names) {
  const exact = new Map();
  const list = [];
  for (const name of names) {
    const n = normalize(name);
    if (!n) continue;
    if (!exact.has(n)) exact.set(n, name);
    list.push({ n, name });
  }
  return { exact, list, names };
}

function matchName(index, title) {
  const bases = new Set();
  const add = (t) => { const n = normalize(t); if (n && n.length > 1) bases.add(n); };
  const raw = String(title || '');
  add(raw);
  add(raw.split(/\s*[-–—:：]\s*/)[0]);
  add(raw.replace(/^\d+[.、_]\s*/, ''));
  add(raw.replace(/\s*[vV]\d+(\.\d+)*\s*$/, ''));
  add(raw.replace(/[\u4e00-\u9fa5]+/g, ' '));

  const alias = cnToEn(raw);
  if (alias) {
    add(alias);
    add(alias.replace(/\s+\S+$/, ''));
  }

  for (const b of bases) if (index.exact.has(b)) return index.exact.get(b);

  for (const b of bases) {
    if (b.length < 5) continue;
    const hit = index.list.find((it) => it.n === b || it.n.startsWith(b + ' ') || it.n.startsWith(b));
    if (hit) return hit.name;
  }
  return null;
}

/* ------------------------------------------------------------ 清单 */
function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}

/** GitHub 文件树（完整清单，最大最全） */
async function fetchNamesFromTree(system) {
  const repo = system.replace(/ /g, '_');
  const url = `https://api.github.com/repos/libretro-thumbnails/${repo}/git/trees/master?recursive=1`;
  const res = await curlGet(url, 240000);
  if (!res.ok) return null;
  try {
    const json = JSON.parse(res.buffer.toString('utf8'));
    const names = (json.tree || [])
      .filter((x) => /^Named_Boxarts\/.+\.png$/i.test(x.path))
      .map((x) => x.path.split('/').pop());
    return names.length ? [...new Set(names)] : null;
  } catch {
    return null;
  }
}

/** GitHub 仓库页面里内嵌了文件清单，一次请求拿全 */
async function fetchNamesFromGithub(system) {
  const repo = system.replace(/ /g, '_');
  const url = `https://github.com/libretro-thumbnails/${repo}/tree/master/Named_Boxarts`;
  const res = await curlGet(url, 90000);
  if (!res.ok) return null;
  const html = res.buffer.toString('utf8');
  const out = new Set();
  const re = /Named_Boxarts\/([^"'\\]+?)\.png/g;
  let m;
  while ((m = re.exec(html))) {
    let name = decodeEntities(m[1].split('/').pop());
    try { name = decodeURIComponent(name); } catch { /* 保留 */ }
    if (name && name.length < 200) out.add(name);
  }
  return out.size ? [...out] : null;
}

/** 回源：libretro 目录索引 */
async function fetchNamesFromLibretro(system) {
  const url = `${LIBRETRO}/${encodeURIComponent(system)}/Named_Boxarts/`;
  const res = await curlGet(url, 200000);
  if (!res.ok) return null;
  const html = res.buffer.toString('utf8');
  const names = [];
  const re = /href="([^"?]+\.png)"/gi;
  let m;
  while ((m = re.exec(html))) {
    let raw = m[1];
    try { raw = decodeURIComponent(raw); } catch { /* 保留原样 */ }
    raw = raw.replace(/^.*\//, '').replace(/\.png$/i, '');
    if (raw && !raw.includes('?')) names.push(raw);
  }
  return names.length ? names : null;
}

/* ------------------------------------------------------------ 清单（libretro 目录页） */
const indexCache = new Map();
const indexPending = new Map();

async function getIndex(system, cacheDir) {
  if (indexCache.has(system)) return indexCache.get(system);
  if (indexPending.has(system)) return indexPending.get(system);
  const task = loadIndex(system, cacheDir).finally(() => indexPending.delete(system));
  indexPending.set(system, task);
  return task;
}

async function loadIndex(system, cacheDir) {
  const key = Buffer.from(system).toString('hex').slice(0, 40);
  const file = path.join(cacheDir, 'index', `${key}.json`);

  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.names && Date.now() - raw.fetchedAt < INDEX_TTL) {
      const idx = buildIndex(raw.names);
      indexCache.set(system, idx);
      return idx;
    }
  } catch { /* 忽略 */ }

  const names = (await fetchNamesFromLibretro(system))
    || (await fetchNamesFromGithub(system))
    || (await fetchNamesFromTree(system));
  if (!names || !names.length) return null;

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), names }), 'utf8');
  const idx = buildIndex(names);
  indexCache.set(system, idx);
  return idx;
}

/* ------------------------------------------------------------ 下载 */
function repoOf(system) {
  return system.replace(/ /g, '_');
}
function cdnUrl(system, name) {
  return `${CDN}/${repoOf(system)}@master/Named_Boxarts/${encodeURIComponent(name)}.png`;
}
function libretroUrl(system, name) {
  return `${LIBRETRO}/${encodeURIComponent(system)}/Named_Boxarts/${encodeURIComponent(name)}.png`;
}

async function saveImage(target, system, name) {
  // 先走 CDN（快），失败再回源站
  let res = await curlGet(cdnUrl(system, name), 25000);
  if (!res.ok || res.buffer.length < 800) {
    res = await curlGet(libretroUrl(system, name), 40000);
  }
  if (res.ok && res.buffer.length > 800) {
    fs.writeFileSync(target, res.buffer);
    return true;
  }
  return false;
}

/** Steam 商店接口取横版头图：还没切竖版素材的新作靠它兜底 */
async function steamHeaderCover(appid) {
  const url = `https://store.steampowered.com/api/appdetails?appids=${appid}&filters=basic`;
  const res = await curlGet(url, 20000);
  if (!res.ok) return null;
  try {
    const json = JSON.parse(res.buffer.toString('utf8'));
    const d = json && json[appid] && json[appid].data;
    const img = d && (d.header_image || d.capsule_imagev5 || d.capsule_image);
    if (!img) return null;
    const r = await curlGet(img, 20000);
    return r.ok && r.buffer.length > 800 ? r.buffer : null;
  } catch {
    return null;
  }
}

/**
 * 只走图片 CDN 取封面（cdn.cloudflare.steamstatic.com 国内可直连）。
 * 依次试竖版海报、2x、横版头图、胶囊图——老游戏只有头图，新作只有竖版。
 */
const STEAM_IMG_FILES = [
  'library_600x900.jpg',
  'library_600x900_2x.jpg',
  'header.jpg',
  'capsule_616x353.jpg'
];

async function steamCoverByAppid(appid, timeoutMs = 16000) {
  for (const f of STEAM_IMG_FILES) {
    const res = await curlGet(`https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/${f}`, timeoutMs);
    if (res.ok && res.buffer.length > 800) return res.buffer;
  }
  return null;
}

/* -------------------------------------------------- 按名字搜 Steam 商店海报 */
// 搜索接口可用环境变量指向镜像/代理（网络受限时也能用）
const STEAM_SEARCH_API = process.env.DIANYOU_STEAM_SEARCH || 'https://store.steampowered.com/api/storesearch/';
const BGM_SEARCH_API = process.env.DIANYOU_BGM_SEARCH || 'https://api.bgm.tv/search/subject/';

/**
 * 这两个在线接口在国内大多连不上（连上也是十几秒超时才断）。
 * 一旦失败就冷却 15 分钟，同一次运行里不再白等——
 * 反正本地名称索引（main/applist.js）已经能覆盖绝大多数 PC 游戏。
 */
const deadUntil = { steam: 0, bgm: 0 };
const DEAD_COOLDOWN = 15 * 60 * 1000;

function markDead(which) {
  deadUntil[which] = Date.now() + DEAD_COOLDOWN;
}
/** 归一化：去空格标点、小写、掐掉冠词，只比「像不像同一个名字」 */
function normalizeName(s) {
  return String(s || '').toLowerCase()
    .replace(/[\s\-_:：·・.,，。、'’"“”!！?？()（）[\]【】/\\]/g, '')
    .replace(/^(the|a|an)/, '');
}

/** 名字相似度 0~1：完全相同 1；互相包含 0.6~0.9；其余用二元组 Dice */
function nameScore(a, b) {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x))) {
    const ratio = Math.min(x.length, y.length) / Math.max(x.length, y.length);
    return ratio > 0.5 ? 0.92 : 0.62;
  }
  const grams = (s) => {
    const m = new Map();
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  const A = grams(x);
  const B = grams(y);
  let hit = 0;
  let total = 0;
  for (const [g, n] of A) { total += n; if (B.has(g)) hit += Math.min(n, B.get(g)); }
  for (const [, n] of B) total += n;
  return total ? (2 * hit) / total : 0;
}

/** Steam 商店搜索（免 key，中文名也认）：返回最像的一个 app */
async function steamSearch(name) {
  if (Date.now() < deadUntil.steam) return null;
  const term = String(name || '').trim();
  if (term.length < 2) return null;
  const url = `${STEAM_SEARCH_API}?term=${encodeURIComponent(term)}&l=schinese&cc=CN`;
  let json = null;
  try {
    const res = await curlGet(url, 6000);
    if (!res.ok) {
      // 超时/被墙：短时间别再试，否则每个游戏都要等 6 秒
      if (res.status === 0 || res.status === -1) markDead('steam');
      return null;
    }
    json = JSON.parse(res.buffer.toString('utf8'));
  } catch {
    markDead('steam');
    return null;
  }
  const items = (json && json.items) || [];
  let best = null;
  let score = 0;
  for (const it of items) {
    if (!it || it.type !== 'app' || !it.id || !it.name) continue;
    const s = nameScore(term, it.name);
    if (s > score) { score = s; best = it; }
  }
  // 0.62 是「够像」的门槛：宁可没有封面，也不要贴一张不相干的图
  if (!best || score < 0.62) return null;
  return { appid: best.id, name: best.name, score };
}

/** 按名字取 Steam 竖版海报（失败退横版头图） */
async function steamSearchCover(name) {
  const hit = await steamSearch(name);
  if (!hit) return null;
  const base = `https://cdn.cloudflare.steamstatic.com/steam/apps/${hit.appid}`;
  for (const u of [`${base}/library_600x900.jpg`, `${base}/header.jpg`, `${base}/capsule_616x353.jpg`]) {
    const res = await curlGet(u, 18000);
    if (res.ok && res.buffer.length > 800) return res.buffer;
  }
  return null;
}

/** Bangumi 番组计划：中文游戏条目最全，国内网络可直连，作为 Steam 搜不到时的兜底 */
async function bangumiSearch(name) {
  if (Date.now() < deadUntil.bgm) return null;
  const term = String(name || '').trim();
  if (term.length < 2) return null;
  const url = `${BGM_SEARCH_API}${encodeURIComponent(term)}?type=4&responseGroup=large&max_results=10`;
  let json = null;
  try {
    const res = await curlGet(url, 6000);
    if (!res.ok) {
      if (res.status === 0 || res.status === -1) markDead('bgm');
      return null;
    }
    json = JSON.parse(res.buffer.toString('utf8'));
  } catch {
    markDead('bgm');
    return null;
  }
  const list = (json && (json.list || json.results)) || [];
  let best = null;
  let score = 0;
  for (const it of list) {
    if (!it || !it.images) continue;
    const s = Math.max(nameScore(term, it.name_cn || ''), nameScore(term, it.name || ''));
    if (s > score) { score = s; best = it; }
  }
  if (!best || score < 0.62) return null;
  return { id: best.id, name: best.name_cn || best.name, score, image: best.images.large || best.images.common || best.images.medium };
}

/** 从 Bangumi 取封面图 */
async function bangumiCover(name) {
  const hit = await bangumiSearch(name);
  if (!hit || !hit.image) return null;
  const res = await curlGet(hit.image, 15000);
  return res.ok && res.buffer.length > 800 ? res.buffer : null;
}

/**
 * 最后一招：拿名字去必应图片搜一张竖版海报。
 * 图库没有、Steam 上也没上架的游戏，基本只能靠这个。
 */
async function bingCover(game, targetFile, rel) {
  try {
    const queries = imgsearch.buildQueries({ title: game.title, titleEn: game.titleEn });
    const hit = await imgsearch.searchCover(queries);
    if (!hit) return null;
    fs.writeFileSync(targetFile, hit.buffer);
    return {
      rel,
      how: 'bing',
      matched: hit.query,
      imageSize: `${hit.w}x${hit.h}`,
      source: hit.url
    };
  } catch {
    return null;
  }
}

/** 并发试几个候选名：CDN 上基本都是 404，一个个等太慢，一起问哪个中就用哪个 */
async function saveFirstOf(target, system, names) {
  const list = [...new Set((names || []).filter(Boolean))];
  if (!list.length) return null;
  const settled = await Promise.all(list.map(async (n) => {
    const res = await curlGet(cdnUrl(system, n), 9000);
    return { n, ok: res.ok && res.buffer && res.buffer.length > 800, buffer: res.buffer };
  }));
  for (const s of settled) {
    if (s.ok) {
      fs.writeFileSync(target, s.buffer);
      return s.n;
    }
  }
  return null;
}

/** 抓取单个游戏封面。
 * 返回 { rel, how }：rel 是相对路径（失败为 null），how 说明是从哪找到的，
 * 界面用它给用户一句人话（"按名字索引命中" / "图库没有"）。
 */
async function fetchCoverDetail(game, coverDir, cacheDir, opts = {}) {
  // 批量补封面时关掉必应图片兜底：每个游戏多花 3~5 秒，一百多个要等到天荒地老。
  // 单独点「联网找封面」时才走，慢一点但找得到。
  const allowBing = opts.allowBing !== false;
  const platform = getPlatform(game.platform);
  if (!platform) return { rel: null, how: 'no-platform' };
  // Steam 走官方 CDN；本地 PC / 其他平台没有 libretro 图库，改走商店搜索
  if (platform.key !== 'STEAM' && !platform.system && !PC_KEYS.has(platform.key)) return { rel: null, how: 'no-platform' };

  const targetDir = path.join(coverDir, platform.key);
  fs.mkdirSync(targetDir, { recursive: true });

  // Steam：官方封面，纯 CDN，国内可直连
  if (platform.key === 'STEAM') {
    const appid = game.appid || (String(game.path).match(/rungameid\/(\d+)/) || [])[1];
    if (!appid) return { rel: null, how: 'no-appid' };
    const jpg = path.join(targetDir, game.id + '.jpg');
    const relJpg = `${platform.key}/${game.id}.jpg`;
    if (fs.existsSync(jpg) && fs.statSync(jpg).size > 800) return { rel: relJpg, how: 'cache' };
    const buf = await steamCoverByAppid(appid);
    if (buf) {
      fs.writeFileSync(jpg, buf);
      return { rel: relJpg, how: 'appid' };
    }
    // 未发售 / 没切素材的新作，CDN 上是空的：搜一张回来
    const bing = allowBing ? await bingCover(game, jpg, relJpg) : null;
    if (bing) return bing;
    return { rel: null, how: 'no-art' };
  }

  // 本地 PC 游戏 / Epic / GOG 等：libretro 不收录，按名字找 Steam 海报
  if (PC_KEYS.has(platform.key)) {
    const jpg = path.join(targetDir, game.id + '.jpg');
    const relJpg = `${platform.key}/${game.id}.jpg`;
    if (fs.existsSync(jpg) && fs.statSync(jpg).size > 800) return { rel: relJpg, how: 'cache' };
    // 汉化名优先用英文原名（Steam 库存的是英文名）
    const primary = (game.titleEn && !/[\u4e00-\u9fa5]/.test(game.titleEn)) ? game.titleEn : game.title;
    const tries = [...new Set([primary, game.title, game.titleEn].filter(Boolean))];

    // 1) 本地名称索引：不依赖任何被墙的搜索接口，几毫秒出结果
    for (const t of tries) {
      const hit = applist.findByName(t);
      if (!hit) continue;
      const buf = await steamCoverByAppid(hit.id);
      if (buf) {
        fs.writeFileSync(jpg, buf);
        return { rel: relJpg, how: 'name-index', matched: hit.name, appid: hit.id, score: hit.score, matchBy: hit.how };
      }
    }
    // 2) 必应图片：国内一直能通，脏文件名（re9 / dilaolieshou）也能搜到
    if (allowBing) {
      const bing = await bingCover(game, jpg, relJpg);
      if (bing) return bing;
    }
    // 3) Steam 官方搜索（国内多半连不上，连上会比图片搜索准；失败后 15 分钟内不再试）
    for (const t of tries) {
      const steamBuf = await steamSearchCover(t);
      if (steamBuf) { fs.writeFileSync(jpg, steamBuf); return { rel: relJpg, how: 'steam-search', matched: t }; }
    }
    // 4) Bangumi 中文游戏库兜底
    for (const t of tries) {
      const bgmBuf = await bangumiCover(t);
      if (bgmBuf) { fs.writeFileSync(jpg, bgmBuf); return { rel: relJpg, how: 'bangumi', matched: t }; }
    }
    return { rel: null, how: 'no-match' };
  }

  const target = path.join(targetDir, game.id + '.png');
  const rel = `${platform.key}/${game.id}.png`;
  if (fs.existsSync(target) && fs.statSync(target).size > 800) return { rel, how: 'cache' };
  const altTarget = path.join(targetDir, game.id + '.jpg');
  if (fs.existsSync(altTarget) && fs.statSync(altTarget).size > 800) return { rel: `${platform.key}/${game.id}.jpg`, how: 'cache' };

  // 街机 / NAOMI：先按 ROM 名试（多数图库直接收录短名），再按正式名里的英文名试
  if (platform.key === 'JIEJI' || platform.key === 'Naomi') {
    const rom = path.basename(game.path).replace(/\.[^.]+$/, '');
    if (await saveImage(target, platform.system, rom)) return { rel, how: 'rom-name' };
    const en = game.titleEn || cnToEn(game.title);
    if (en) {
      const idx = await getIndex(platform.system, cacheDir);
      const hit = idx ? matchName(idx, en) : null;
      if (hit && (await saveImage(target, platform.system, hit))) return { rel, how: 'libretro-name' };
    }
    const buf = await bangumiCover(game.title);
    if (buf) { fs.writeFileSync(altTarget, buf); return { rel: `${platform.key}/${game.id}.jpg`, how: 'bangumi' }; }
    const bing = allowBing ? await bingCover(game, altTarget, `${platform.key}/${game.id}.jpg`) : null;
    if (bing) return bing;
    return { rel: null, how: 'no-match' };
  }

  // 汉化过的游戏：titleEn 是我们拿到的英文正名，比反查别名准
  const alias = (game.titleEn && !/[\u4e00-\u9fa5]/.test(game.titleEn) ? game.titleEn : null)
    || cnToEn(game.title);

  // 1) 能识别出英文名的经典游戏：先用地区后缀直连 CDN，最快
  if (alias) {
    const guesses = [...new Set([...guessNames(alias), alias])];
    if (SMALL_PLATFORMS.has(platform.key)) {
      for (const g of guessNames(game.title)) if (!guesses.includes(g)) guesses.push(g);
    }
    if (await saveFirstOf(target, platform.system, guesses)) return { rel, how: 'libretro-guess' };
  }

  // 2) 只有街机这类「ROM 名 ≠ 游戏名」的平台才值得拉完整索引
  if (NEED_INDEX.has(platform.key)) {
    const index = await getIndex(platform.system, cacheDir);
    const name = index ? matchName(index, game.title) : null;
    if (name && (await saveImage(target, platform.system, name))) return { rel, how: 'libretro-index' };
  }

  // 3) 小体量平台：原名 + 地区后缀再试一遍（并发，别一个个等 404）
  if (!alias && SMALL_PLATFORMS.has(platform.key)) {
    const guesses = [...guessNames(game.title), game.title];
    if (await saveFirstOf(target, platform.system, guesses)) return { rel, how: 'libretro-guess' };
  }

  // 4) 图库彻底没有：中文名去 Bangumi 碰一次运气（汉化版游戏常有条目）
  //    英文名不再多跑一轮，图库收录率高，没必要白等两次请求
  if (/[\u4e00-\u9fa5]/.test(String(game.title || ''))) {
    for (const n of [game.title, game.titleEn].filter(Boolean)) {
      const buf = await bangumiCover(n);
      if (buf) { fs.writeFileSync(altTarget, buf); return { rel: `${platform.key}/${game.id}.jpg`, how: 'bangumi' }; }
    }
  }

  // 5) 最后去必应图片搜一张
  const bing = allowBing ? await bingCover(game, altTarget, `${platform.key}/${game.id}.jpg`) : null;
  if (bing) return bing;
  return { rel: null, how: 'no-match' };
}

/** 兼容老调用方：只要相对路径 */
async function fetchCover(game, coverDir, cacheDir, opts) {
  const r = await fetchCoverDetail(game, coverDir, cacheDir, opts);
  return r.rel;
}

const SMALL_PLATFORMS = new Set(['DC', 'PS1', 'PS2', 'PSP', '3DS', 'PS3', 'WIIU', 'Saturn', 'Naomi', 'SWITCH']);
const NEED_INDEX = new Set(['JIEJI']);
/** 没有 libretro 图库、只能按名字搜 Steam 商店的平台 */
const PC_KEYS = new Set(['windows', 'EPIC', 'GOG', 'EA', 'BATTLENET', 'UBISOFT']);

function guessNames(title) {
  const base = String(title || '').replace(/\s*[（(][^）)]*[）)]\s*$/, '').trim();
  if (!base) return [];
  const suffixes = ['(USA)', '(Europe)', '(Japan)', '(World)', '(USA, Europe)'];
  return suffixes.map((s) => `${base} ${s}`);
}

/** 并发批量抓取 */
async function fetchAll(games, coverDir, cacheDir, onOne, concurrency = 4) {
  let cursor = 0;
  let done = 0;
  const total = games.length;

  async function worker() {
    while (cursor < games.length) {
      const game = games[cursor++];
      let rel = null;
      try { rel = await fetchCover(game, coverDir, cacheDir, { allowBing: false }); } catch { rel = null; }
      done += 1;
      onOne(game, rel);
      if (done % 5 === 0 || done === total) onOne(null, null, done, total);
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, games.length)) }, worker));
  return done;
}

module.exports = {
  fetchCover, fetchCoverDetail, fetchAll, normalize, matchName, getIndex, cdnUrl, repoOf, cnToEn, curlGet,
  steamSearch, steamSearchCover, steamCoverByAppid, bangumiSearch, bangumiCover, nameScore
};

'use strict';

/* ============================================================
   点游 · 渲染进程
   ============================================================ */

const api = window.dianyou;
const $ = (id) => document.getElementById(id);
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

const PALETTES = {
  steam: { a: '#66c0f4', b: '#b9e2ff', c: '#2b6d99' },
  gold: { a: '#e8c37a', b: '#f7e6bd', c: '#a97b3f' },
  teal: { a: '#6fd7c4', b: '#b7f3e7', c: '#2f8d7e' },
  violet: { a: '#b39cff', b: '#ded3ff', c: '#6c56c9' },
  ice: { a: '#8ec5ff', b: '#d3e8ff', c: '#3f74b8' },
  rose: { a: '#ff9db0', b: '#ffd4dc', c: '#b85a70' }
};
const DEFAULT_ACCENT = PALETTES.steam.a;

const state = {
  games: [],
  platforms: [],
  platformMap: new Map(),
  settings: {},
  info: {},
  view: 'home',
  platform: 'all',
  sort: 'title',
  query: '',
  focusedId: null,
  featuredId: null,
  shuffleIds: null,
  focusEl: null,
  pendingFocus: null,
  scrollToFocus: false,
  focusZone: 'grid',
  detailId: null,
  booted: false,
  busy: false,
  hosting: false,
  playingId: null,
  restarting: false,
  hostPhase: 'idle',
  hostMode: 'window',
  hostMessage: '',
  hostEnded: false,
  sourceStatus: null,
  catalogStatus: null,
  livingRoom: false,
  libraryLayout: 'hall',
  hallFeatureId: null,
  gamepadNav: true,
  gameHints: true,
  padTest: false,
  perf: null
};

/* ---------------------------------------------------------- 工具 */
function hexA(hex, alpha) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function fmtSize(bytes) {
  if (!bytes) return '—';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return gb.toFixed(gb >= 10 ? 0 : 1) + ' GB';
  const mb = bytes / 1024 ** 2;
  if (mb >= 1) return mb.toFixed(0) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

function fmtPlaytime(mins) {
  if (!mins) return '未玩过';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h <= 0) return m + ' 分钟';
  if (m === 0) return h + ' 小时';
  return h + ' 小时 ' + m + ' 分';
}

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const now = Date.now();
  const diff = now - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400 * 1000) return Math.floor(diff / 3600000) + ' 小时前';
  if (diff < 7 * 86400 * 1000) return Math.floor(diff / 86400000) + ' 天前';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function platformOf(key) {
  return state.platformMap.get(String(key || '').toLowerCase()) || null;
}

/**
 * 左侧栏 / 大厅标签用的「主机世代」分类。
 * 原先一个平台一个英文缩写，STM / NS / ARC / GBA 混在一起根本看不出是什么；
 * 改成按小时候玩过的机器归组，中文名 + 数量，具体平台仍在卡片副标题里显示。
 */
const PLATFORM_GROUPS = [
  { key: 'g:switch', label: 'Switch', glyph: 'NS', color: '#e0574f', platforms: ['switch'] },
  { key: 'g:nintendo', label: '任天堂怀旧', glyph: '任', color: '#e8c37a', platforms: ['fc', 'sfc', 'gb', 'gbc', 'gba', 'n64', 'nds', '3ds', 'wiiu'] },
  { key: 'g:sony', label: '索尼怀旧', glyph: '索', color: '#8ec5ff', platforms: ['ps1', 'ps2', 'ps3', 'psp', 'psv'] },
  { key: 'g:sega', label: '世嘉怀旧', glyph: '世', color: '#b39cff', platforms: ['md', 'dc', 'saturn', 'naomi', 'gg'] },
  { key: 'g:arcade', label: '街机', glyph: '街', color: '#f07a4a', platforms: ['jieji', 'arcade'] },
  { key: 'g:pc', label: '平台游戏', glyph: 'PC', color: '#4f9de0', platforms: ['steam', 'windows', 'epic', 'gog', 'ea', 'battlenet', 'ubisoft'] }
];

function platformGroupOf(key) {
  return PLATFORM_GROUPS.find((g) => g.key === String(key || '')) || null;
}

function groupOfPlatform(platformKey) {
  const k = String(platformKey || '').toLowerCase();
  return PLATFORM_GROUPS.find((g) => g.platforms.includes(k)) || null;
}

function platformViewLabel(key) {
  const grp = platformGroupOf(key);
  if (grp) return grp.label;
  const p = platformOf(key);
  return p ? p.label : '平台游戏';
}


function hashHue(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
  return h;
}

function coverHtml(game) {
  const p = platformOf(game.platform);
  const hue = hashHue(game.title + game.platform);
  const base = p ? p.color : '#e8c37a';
  const glyph = p ? p.glyph : 'GAME';
  const label = p ? p.short : 'GAME';
  const px = 8 + (hue % 62);
  const py = -14 + (hue % 24);
  const fallback = `
    <div class="art-fallback" style="--pc:${base};--g1:${hexA(base, 0.46)};--g2:${hexA(base, 0.16)};--px:${px}%;--py:${py}%;--rot:${(hue % 13) - 6}">
      <span class="af-frame"></span>
      <div class="af-top"><span class="af-glyph">${glyph}</span><span class="af-dot"></span></div>
      <div class="af-bottom">
        <div class="af-title">${escapeHtml(game.title)}</div>
        <div class="af-sub">点游 · ${escapeHtml(label)}</div>
      </div>
    </div>`;
  if (!game.coverUrl) return fallback;
  return `${fallback}<img class="cover-img" src="${game.coverUrl}" alt="" loading="lazy" />`;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------------------------------------------------------- 海报漫游（屏保） */
// 大厅静止 60 秒 → 全屏轮播游戏海报；优先已下载游戏。任意输入即退出。
// 纯前端实现，不碰后端；海报用 data URL（缩略图/原图），离线可用。
const SS_IDLE_MS = 60 * 1000;       // 多久无操作后启动
const SS_SLIDE_MS = 6500;           // 每张停留时长
const SS_MIN = 2;                   // 至少几张海报才启动
const ss = {
  timer: null,       // 空闲倒计时
  slide: null,       // 轮播定时器
  active: false,
  pool: [],
  index: 0,
  layer: 0,
  lastActivity: 0,
  suppressUntil: 0   // 退出屏保后的输入宽限期，避免同一次按键误触发导航
};

/** 已下载的游戏：本地有文件、非纯目录条目、未被标记未安装 */
function isDownloadedGame(g) {
  if (!g || g.installed === false || g.sourceKey === 'catalog') return false;
  return !!(g.path || g.launchPath || g.external === 'local' || g.external === 'extra');
}

/** 哪些界面下允许自动进入屏保：只在大厅几类浏览视图，且没有任何弹层 */
function ssViewAllowed() {
  if (!state.booted || state.busy || state.hosting || state.playingId) return false;
  if (!['home', 'all', 'recent', 'favorite', 'platform', 'platforms', 'local'].includes(state.view)) return false;
  const overlays = ['settingsOverlay', 'detailOverlay', 'appidOverlay', 'renameOverlay', 'bulkOverlay', 'licGate', 'updateBox'];
  for (const id of overlays) {
    const el = $(id);
    if (el && !el.hidden) return false;
  }
  const gate = $('licGate');
  if (gate && !gate.hidden) return false;
  const app = $('app');
  return !!(app && !app.classList.contains('is-hidden'));
}

/** 构造海报池：已下载游戏优先（打乱），其余有封面的补齐 */
function buildPosterPool() {
  const withCover = state.games.filter((g) => g && g.coverUrl && g.title);
  const downloaded = shuffleArray(withCover.filter(isDownloadedGame));
  const rest = shuffleArray(withCover.filter((g) => !isDownloadedGame(g)));
  return [...downloaded, ...rest].slice(0, 60);
}

function shuffleArray(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 重置空闲倒计时（任何一次活动都会调用） */
function ssKick() {
  ss.lastActivity = Date.now();
  if (ss.active) { ssStop(); return; }   // 屏保中：任何输入立即退出
  clearTimeout(ss.timer);
  if (!ssViewAllowed()) return;
  ss.timer = setTimeout(() => ssStart(), SS_IDLE_MS);
}

/** 启动屏保 */
function ssStart() {
  if (ss.active || !ssViewAllowed()) return;
  const pool = buildPosterPool();
  if (pool.length < SS_MIN) return;      // 海报太少就不打扰
  ss.pool = pool;
  ss.index = Math.floor(Math.random() * pool.length);
  ss.active = true;
  const root = $('screenSaver');
  root.hidden = false;
  document.body.classList.add('ss-on');
  ssShowSlide();
  clearInterval(ss.slide);
  ss.slide = setInterval(ssNextSlide, SS_SLIDE_MS);
}

/** 退出屏保 */
function ssStop() {
  if (!ss.active) return;
  ss.active = false;
  clearTimeout(ss.timer);
  clearInterval(ss.slide);
  ss.slide = null;
  const root = $('screenSaver');
  root.hidden = true;
  document.body.classList.remove('ss-on');
  ss.lastActivity = Date.now();
  ss.suppressUntil = ss.lastActivity + 600;   // 吞掉退出瞬间同一次按键的导航
  ssKickSchedule();
}

/** 只安排倒计时，不把「正在播」当作活动 */
function ssKickSchedule() {
  clearTimeout(ss.timer);
  if (!ssViewAllowed()) return;
  ss.timer = setTimeout(() => ssStart(), SS_IDLE_MS);
}

/** 切到下一张 */
function ssNextSlide() {
  if (!ss.active || ss.pool.length === 0) return;
  ss.index = (ss.index + 1) % ss.pool.length;
  ssShowSlide();
}

/** 显示当前海报：双层交替淡入淡出 */
function ssShowSlide() {
  const g = ss.pool[ss.index];
  if (!g) return;
  const root = $('screenSaver');
  const next = ss.layer ? $('ssLayerB') : $('ssLayerA');
  const prev = ss.layer ? $('ssLayerA') : $('ssLayerB');
  const p = platformOf(g.platform);
  const bg = g.coverUrl || (p ? '' : '');
  next.style.backgroundImage = bg ? `url("${bg}")` : '';
  next.classList.add('has-cover');
  const title = $('ssTitle');
  const sub = $('ssSub');
  if (title) title.textContent = String(g.title || '');
  if (sub) {
    const bits = [];
    if (p) bits.push(p.label);
    if (g.year) bits.push(String(g.year));
    if (isDownloadedGame(g)) bits.push('已下载');
    sub.textContent = bits.join(' · ');
  }
  // 强制回流后淡入，保证过渡生效
  void next.offsetWidth;
  next.classList.add('on');
  prev.classList.remove('on');
  ss.layer = ss.layer ? 0 : 1;
}

/** 手柄是否有任意按键或摇杆输入（用于唤醒屏保） */
function ssPadActive(pad) {
  if (!pad) return false;
  const dz = 0.35;
  const buttons = pad.buttons || [];
  for (let i = 0; i < buttons.length; i += 1) {
    const b = buttons[i];
    if (b && (b.pressed || (typeof b.value === 'number' && b.value > 0.5))) return true;
  }
  const axes = pad.axes || [];
  for (let i = 0; i < axes.length; i += 1) {
    if (Math.abs(Number(axes[i]) || 0) > dz) return true;
  }
  return false;
}

/** 绑定空闲检测事件（一次） */
function bindScreenSaver() {
  const events = ['mousemove', 'mousedown', 'wheel', 'keydown', 'touchstart', 'pointermove'];
  for (const ev of events) window.addEventListener(ev, ssKick, { passive: true });
  // 手柄：pollGamepad 里在有输入时也会调用 ssKick()
  ss.lastActivity = Date.now();
}

/* ---------------------------------------------------------- 音效 */
// 界面音效：Web Audio 实时合成，无外部音频资源。
// 相比旧版单正弦"滴"声，改为带泛音与柔和包络的音程，听感更接近 Steam 大屏的克制反馈。
// 音量统一走 state.settings.sfxVolume（0~150，默认 100），随时可调。
let audioCtx = null;
function sfxGain() {
  const v = state.settings && state.settings.sfxVolume;
  const pct = typeof v === 'number' ? v : 100;
  return Math.max(0, Math.min(1.8, pct / 100));
}
function voice(freq, dur, type, gain, delay = 0) {
  const ctx = audioCtx;
  const t0 = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(freq, t0);
  const peak = Math.max(0.0001, gain * sfxGain());
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}
function tone(freq, dur = 0.06, type = 'sine', gain = 0.08, delay = 0) {
  if (!(state.settings && state.settings.soundEnabled)) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    voice(freq, dur, type, gain, delay);
  } catch { /* 忽略音频不可用 */ }
}
const sfx = {
  // 移动：轻柔的高音"嗒"，单音不刺耳
  move:   () => tone(784, 0.05, 'sine', 0.05),
  // 确认：纯五度双音，有"按下"的确定感
  click:  () => { tone(523, 0.07, 'triangle', 0.075); tone(784, 0.06, 'sine', 0.035, 0.012); },
  // 启动游戏：C-E-G 上行大三和弦，更有仪式感
  launch: () => { tone(523, 0.14, 'triangle', 0.085); tone(659, 0.14, 'sine', 0.06, 0.075); tone(784, 0.2, 'sine', 0.05, 0.15); }
};

/* -------------------------------------------------- 手柄震动（Steam 大屏手感） */
// Web Gamepad Haptics：支持 dual-rumble 的手柄（Xbox / 部分 PS4 / Switch Pro）会震动，
// 不支持的浏览器/手柄静默跳过，绝不影响导航。强度随 state.settings.rumbleEnabled 控制。
function rumble(kind) {
  if (state.settings && state.settings.rumbleEnabled === false) return;
  const pad = state.activePad;
  if (!pad || !pad.vibrationActuator || !pad.vibrationActuator.playEffect) return;
  const presets = {
    move:   { duration: 25,  weakMagnitude: 0.10, strongMagnitude: 0.00 },
    click:  { duration: 60,  weakMagnitude: 0.35, strongMagnitude: 0.15 },
    launch: { duration: 180, weakMagnitude: 0.55, strongMagnitude: 0.40 },
    favorite:{ duration: 90, weakMagnitude: 0.25, strongMagnitude: 0.25 }
  };
  const p = presets[kind] || presets.click;
  try { pad.vibrationActuator.playEffect('dual-rumble', p); } catch { /* 不支持则忽略 */ }
}

/** 输入源模式切换：手柄操作时隐藏鼠标指针，鼠标操作时恢复 */
function setInputSource(src) {
  if (state.inputSource === src) return;
  state.inputSource = src;
  document.body.classList.toggle('input-pad', src === 'pad');
  document.body.classList.toggle('input-mouse', src === 'mouse');
}

/* ---------------------------------------------------------- 数据 */
function visibleGames() {
  let list = state.games.slice();
  if (state.platform !== 'all') {
    const grp = platformGroupOf(state.platform);
    if (grp) list = list.filter((g) => grp.platforms.includes(String(g.platform).toLowerCase()));
    else list = list.filter((g) => g.platform === state.platform);
  }
  if (state.view === 'local') list = list.filter((g) => g.external === 'local');
  if (state.view === 'favorite') list = list.filter((g) => g.favorite);
  if (state.view === 'recent') list = list.filter((g) => g.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed);
  if (state.query) {
    const q = state.query.toLowerCase();
    list = list.filter((g) => {
      const p = platformOf(g.platform);
      const base = String(g.path || '').split(/[\\/]/).pop() || '';
      const hay = [g.title, g.titleEn, g.py, g.pyShort, base,
        p && p.label, p && p.key, p && p.short];
      return hay.some((v) => v && String(v).toLowerCase().includes(q));
    });
  }
  // 0 = 本机已有；1 = 目录里带平台的（装了模拟器就能玩）；2 = 其余（未安装 / 无模拟器）
  const localRank = (g) => {
    const isCatalog = g.sourceKey === 'catalog';
    if (!isCatalog && g.path && g.installed !== false) return 0;
    const plat = String(g.platform || '').toLowerCase();
    if (isCatalog && plat && plat !== 'steam' && plat !== 'windows') return 1;
    return 2;
  };
  if (state.view !== 'recent') {
    list.sort((a, b) => {
      const byLocal = localRank(a) - localRank(b);
      if (byLocal) return byLocal;
      if (state.sort === 'title') return collator.compare(a.title, b.title);
      if (state.sort === 'added') return (a.added - b.added) * -1;
      if (state.sort === 'playtime') return (b.playtime || 0) - (a.playtime || 0);
      if (state.sort === 'lastPlayed') return (b.lastPlayed || 0) - (a.lastPlayed || 0);
      return 0;
    });
  }
  return list;
}

function featuredGame() {
  if (!state.games.length) return null;
  const picked = state.games.find((g) => g.id === state.featuredId);
  if (picked) return picked;
  const recent = state.games.filter((g) => g.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed);
  const withCover = state.games.filter((g) => g.coverUrl);
  const featured = recent[0] || withCover[0] || state.games[0];
  state.featuredId = featured.id;
  return featured;
}

/* ---------------------------------------------------------- 渲染：侧栏 */
function usedCount() {
  return new Set(state.games.map((g) => g.platform)).size;
}

function renderRail() {
  const norm = new Map();
  for (const g of state.games) {
    const k = String(g.platform || '').toLowerCase();
    norm.set(k, (norm.get(k) || 0) + 1);
  }
  const groupTotal = (grp) => grp.platforms.reduce((n, k) => n + (norm.get(k) || 0), 0);

  const parts = [];
  parts.push(`
    <button class="pb-item ${state.view === 'platforms' ? 'is-active' : ''}" data-view="platforms" title="全部平台">
      <span class="pb-glyph" style="--pc:#e8c37a">台</span>
      <span>全部平台</span>
      <span class="pb-count">${usedCount()}</span>
    </button>
    <button class="pb-item ${state.platform === 'all' && state.view !== 'home' && state.view !== 'platforms' ? 'is-active' : ''}"
            data-platform="all" title="全部游戏（${state.games.length}）">
      <span class="pb-glyph" style="--pc:#e8c37a">全</span>
      <span>全部游戏</span>
      <span class="pb-count">${state.games.length}</span>
    </button>`);

  const groups = PLATFORM_GROUPS
    .map((grp) => ({ grp, n: groupTotal(grp) }))
    .filter((x) => x.n > 0);

  if (groups.length) parts.push('<div class="pb-sep"></div>');

  for (const { grp, n } of groups) {
    const active = state.view === 'platform'
      && (state.platform === grp.key
        || grp.platforms.includes(String(state.platform || '').toLowerCase()));
    parts.push(`
      <button class="pb-item ${active ? 'is-active' : ''}" data-platform="${grp.key}"
              title="${escapeHtml(grp.label)}（${n} 个）">
        <span class="pb-glyph" style="--pc:${grp.color}">${grp.glyph}</span>
        <span>${escapeHtml(grp.label)}</span>
        <span class="pb-count">${n}</span>
      </button>`);
  }

  const actions = [
    ['quick', '☰', '快捷', '快捷方式：添加游戏、批量改名、搜海报等'],
    ['other', '⋯', '其他', '按键说明、全屏、音效、设置'],
    ['openSources', '+', '连接平台', '绑定 Steam / Epic / GOG 等平台账号'],
    ['syncSources', '↻', '同步平台游戏', '重新识别平台里已安装的游戏'],
    ['rescan', '⟳', '重新扫描', '重新扫描游戏目录']
  ];
  const actionEl = $('pbActions');
  if (actionEl) {
    actionEl.innerHTML = actions.map(([act, glyph, label, title]) =>
      `<button class="pb-item pb-action" data-act="${act}" title="${title}">` +
      `<span class="pb-glyph">${glyph}</span><span>${label}</span></button>`).join('');
  }
  const track = $('pbTrack');
  if (track) track.innerHTML = parts.join('');
}

/* ---------------------------------------------------------- 渲染：英雄区 */
function renderHero(game) {
  const hero = $('hero');
  const g = game || null;
  if (!g) {
    hero.hidden = true;
    $('backdropImg').classList.remove('on');
    return;
  }

  const p = platformOf(g.platform);
  const art = $('heroArt');
  if (g.coverUrl) {
    art.style.background = '';
    art.style.backgroundImage = `url("${g.coverUrl}")`;
    art.style.opacity = '1';
  } else {
    art.style.backgroundImage = 'none';
    art.style.background = `radial-gradient(70% 110% at 12% -10%, ${p ? hexA(p.color, 0.55) : 'rgba(232,195,122,.4)'}, transparent 60%), radial-gradient(50% 80% at 88% 120%, ${p ? hexA(p.color, 0.22) : 'rgba(232,195,122,.14)'}, transparent 62%), linear-gradient(120deg, #1a1a24, #0a0a0f 70%)`;
  }

  const recently = g.lastPlayed && Date.now() - g.lastPlayed < 7 * 86400 * 1000;
  $('heroChips').innerHTML = `
    <span class="chip gold">${recently ? '继续游玩' : '为你推荐'}</span>
    <span class="chip">${p ? escapeHtml(p.label) : escapeHtml(g.platform)}</span>
    ${g.favorite ? '<span class="chip fav">★ 已收藏</span>' : ''}`;

  $('heroMark').textContent = p ? p.glyph : '';
  $('heroMark').style.color = p ? hexA(p.color, 0.5) : 'rgba(232,195,122,.5)';
  $('heroTitle').textContent = g.title;
  $('heroMeta').innerHTML = `
    <span>体积 <b>${fmtSize(g.size)}</b></span>
    <span>游玩 <b>${fmtPlaytime(g.playtime)}</b></span>
    <span>启动 <b>${g.playCount || 0} 次</b></span>
    <span>最近 <b>${fmtDate(g.lastPlayed)}</b></span>`;

  $('heroPlay').onclick = () => launchGame(g.id);
  $('heroDetail').onclick = () => openDetail(g.id);
  // 点封面大图也进详情：封面是最想点的地方，别让它没反应
  art.onclick = () => { sfx.click(); openDetail(g.id); };
  art.style.cursor = 'pointer';
  art.title = '点封面看详情';
  $('heroFav').classList.toggle('on', !!g.favorite);
  $('heroFav').onclick = () => toggleFavorite(g.id);

  const bd = $('backdropImg');
  if (g.coverUrl) {
    bd.style.backgroundImage = `url("${g.coverUrl}")`;
    bd.classList.add('on');
  } else {
    bd.classList.remove('on');
  }
}

/* ---------------------------------------------------------- 卡片 */
function cardRank(g) {
  const isCatalog = g.sourceKey === 'catalog';
  if (!isCatalog && g.path && g.installed !== false) return 0;
  const plat = String(g.platform || '').toLowerCase();
  if (isCatalog && plat && plat !== 'steam' && plat !== 'windows') return 1;
  return 2;
}

function makeCard(g, { compact = false } = {}) {
  const p = platformOf(g.platform);
  const year = g.metadata && g.metadata.year ? String(g.metadata.year) : '';
  const sub = [p ? (p.short || p.label) : 'PC', year].filter(Boolean).join(' · ');
  const rank = cardRank(g);
  const card = document.createElement('div');
  card.className = 'card' + (g.favorite ? ' is-fav' : '')
    + (rank === 1 ? ' is-pending' : rank === 2 ? ' is-missing' : '')
    + (g.id === state.focusedId ? ' is-focused' : '');
  card.dataset.id = g.id;
  // 手动添加的条目（本地文件夹 / 快捷方式导入）允许删除，平台扫描出来的不给删
  const canDel = g.external === 'local' || g.external === 'extra';
  card.innerHTML = `
    <div class="card-cover" style="--pc:${p ? p.color : '#e8c37a'}">
      ${g.coverUrl && p ? `<span class="card-badge">${p.glyph}</span>` : ''}
      ${coverHtml(g)}
      <span class="card-edge"></span>
      <div class="card-caption">
        <b class="card-name">${escapeHtml(g.title)}</b>
        <span class="card-sub">${g.sourceKey === 'catalog' ? '<em>目录</em>' : ''}<i></i>${escapeHtml(sub)}</span>
      </div>
      <button class="card-fav" title="收藏"><svg viewBox="0 0 24 24"><path d="M12 3.6l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 10l6.1-.9z"/></svg></button>
      ${canDel ? `<button class="card-del" title="从游戏库删除"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 4h4M7 7l1 13h8l1-13M10.5 11.2v6M13.5 11.2v6"/></svg></button>` : ''}
      ${rank === 2 ? '<span class="card-state">未就绪</span>' : rank === 1 ? '<span class="card-state is-soft">可玩</span>' : ''}
    </div>`;
  if (compact) card.classList.add('compact');
  return card;
}

/* ---------------------------------------------------------- 渲染：首页 */
function renderRow(blockId, trackId, countId, list, countText) {
  const block = $(blockId);
  if (!list.length) { block.hidden = true; return; }
  block.hidden = false;
  $(countId).textContent = countText;
  const track = $(trackId);
  const frag = document.createDocumentFragment();
  for (const g of list) frag.appendChild(makeCard(g));
  track.replaceChildren(frag);
  track.scrollLeft = 0;
  const sync = () => block.classList.toggle('can-scroll', track.scrollWidth > track.clientWidth + 8);
  requestAnimationFrame(sync);
  if (!track.dataset.bound) {
    track.dataset.bound = '1';
    track.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
  }
}

function pickRandom(list, n) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

function freshShuffleIds() {
  // 推荐行尽量全用真实封面，观感更整齐
  const covered = state.games.filter((g) => g.coverUrl);
  const rest = state.games.filter((g) => !g.coverUrl);
  const chosen = pickRandom(covered, 14);
  if (chosen.length < 14) chosen.push(...pickRandom(rest, 14 - chosen.length));
  return pickRandom(chosen, 14).map((g) => g.id);
}

/* ---------------------------------------------------------- 首页：三列面板 */
const QUICK_ICONS = {
  scan: '<path d="M12 5v14M5 12h14"/>',
  addLocal: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/><path d="M12 11v5M9.5 13.5h5"/>',
  platforms: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  favorite: '<path d="M12 3.6l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 10l6.1-.9z"/>',
  covers: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.6"/><path d="M4 17l5.5-5 4 3.5L16 12l4 5"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/>'
};

function renderFeatureCard() {
  const el = $('hgFeature');
  const g = featuredGame();
  if (!g) { el.innerHTML = ''; return; }
  const p = platformOf(g.platform);
  const color = p ? p.color : '#e8c37a';
  const recently = g.lastPlayed && Date.now() - g.lastPlayed < 7 * 86400 * 1000;
  const art = g.coverUrl
    ? `<div class="hg-cover" style="background-image:url('${g.coverUrl}')"></div>`
    : `<div class="hg-cover hg-cover-fallback"><b>${p ? p.glyph : 'GAME'}</b><span>${escapeHtml(g.title)}</span></div>`;
  const desc = recently
    ? `最近 ${fmtDate(g.lastPlayed)} 玩过 · 点下面按钮直接回到游戏，画面会嵌在点游里。`
    : `已收录到 ${p ? escapeHtml(p.label) : escapeHtml(g.platform)} 游戏库 · 支持一键启动，游戏画面直接显示在点游里。`;

  el.innerHTML = `
    <div class="hg-feature-art">${art}</div>
    <div class="hg-feature-info">
      <div class="hg-kicker">${recently ? '上次游玩 · LAST PLAY' : '为你推荐 · PICK FOR YOU'}</div>
      <h2>${escapeHtml(g.title)}</h2>
      <div class="hg-tags">
        <span>${p ? escapeHtml(p.label) : escapeHtml(g.platform)}</span>
        <span>${fmtSize(g.size)}</span>
        <span>${g.playCount ? `玩过 ${g.playCount} 次` : '尚未游玩'}</span>
      </div>
      <p class="hg-desc">${desc}</p>
      <div class="hg-feature-actions">
        <button class="hg-play" data-act="play" data-game="${g.id}">
          <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg>
          ${recently ? '继续游玩' : '开始游戏'}
        </button>
        <button class="hg-small" data-act="detail" data-game="${g.id}">详情</button>
        <button class="hg-small" data-act="shuffle-feature">换一个</button>
      </div>
    </div>`;
  el.style.setProperty('--pc', color);
}

function renderLibraryCard() {
  // 首页游戏库卡片已移除；封面回调等地方仍可能调用，这里直接跳过
  if (!$('hgTotal')) return;
  const favs = state.games.filter((g) => g.favorite).length;
  $('hgTotal').textContent = state.games.length;
  $('hgCaption').textContent = `${usedCount()} 个平台 · ${favs} 个收藏`;

  const byAdded = state.games.slice().sort((a, b) => (b.added || 0) - (a.added || 0));
  const covered = byAdded.filter((g) => g.coverUrl);
  // 8 张尽量来自不同平台，避免整排都是同一个模拟器的封面
  const seen = new Set();
  const diverse = [];
  for (const g of covered) {
    if (!seen.has(g.platform)) { seen.add(g.platform); diverse.push(g); }
    if (diverse.length >= 8) break;
  }
  for (const g of covered) {
    if (diverse.length >= 8) break;
    if (!diverse.includes(g)) diverse.push(g);
  }
  const pool = diverse.length >= 8 ? diverse : [...covered, ...byAdded.filter((g) => !g.coverUrl)];
  $('hgThumbs').innerHTML = pool.slice(0, 8).map((g) => {
    const p = platformOf(g.platform);
    const inner = g.coverUrl
      ? `<img class="cover-img" src="${g.coverUrl}" alt="" loading="lazy" />`
      : `<span class="thumb-fallback">${p ? p.glyph : 'GAME'}</span>`;
    return `<button class="hg-thumb" data-game="${g.id}" title="${escapeHtml(g.title)}">${inner}<em>${escapeHtml(g.title)}</em></button>`;
  }).join('');
}

const QUICK_ITEMS = [
    { act: 'scan', title: '添加游戏', sub: '重新扫描本地游戏目录' },
    { act: 'addLocal', title: '添加本地游戏', sub: '选文件夹，自动识别游戏启动程序' },
    { act: 'addExe', title: '添加游戏程序', sub: '直接选 exe，一次可以多选' },
    { act: 'bulkRename', title: '批量改名', sub: '一次改完所有游戏名，可自动配海报' },
    { act: 'platforms', title: '全部平台', sub: '按平台浏览游戏' },
    { act: 'favorite', title: '我的收藏', sub: '快速找到常玩的游戏' },
    { act: 'covers', title: '联网搜海报', sub: '自动补齐缺失的封面' },
{ act: 'settings', title: '启动与显示', sub: '窗口接管、主题与音效' }
];

const OTHER_ITEMS = [
  { act: 'help', title: '按键说明', sub: '键盘与手柄操作对照' },
  { act: 'fullscreen', title: '全屏', sub: '全屏 / 退出全屏' },
  { act: 'sound', title: '音效开关', sub: '界面点击音效' },
  { act: 'scan', title: '重新扫描', sub: '重新识别游戏目录' },
  { act: 'settings', title: '启动与显示', sub: '窗口接管、主题与音效' }
];

function renderQuickMenu(kind) {
  const list = kind === 'other' ? OTHER_ITEMS : QUICK_ITEMS;
  const qmTitle = $('qmTitle');
  if (qmTitle) qmTitle.textContent = kind === 'other' ? '其他' : '快捷方式';
  const box = $('qmList');
  if (box) {
    box.innerHTML = list.map((it) => `
      <button class="qm-item" data-act="${it.act}">
        <span class="qm-ico"><svg viewBox="0 0 24 24">${QUICK_ICONS[it.act] || QUICK_ICONS.settings}</svg></span>
        <span class="qm-txt"><b>${it.title}</b><em>${it.sub}</em></span>
      </button>`).join('');
  }
  state.quickKind = kind;
}

function openQuickMenu(kind) {
  renderQuickMenu(kind);
  const m = $('quickMenu');
  if (!m) return;
  m.hidden = false;
  requestAnimationFrame(() => {
    m.classList.add('on');
    // 手柄打开菜单后自动聚焦第一项，方向键即可上下选、A 键触发
    const first = m.querySelector('.qm-item');
    if (first) focusEl(first);
    renderPadHints();
  });
}

function closeQuickMenu() {
  const m = $('quickMenu');
  if (!m || m.hidden) return;
  m.classList.remove('on');
  setTimeout(() => { m.hidden = true; state.focusEl = null; renderPadHints(); }, 180);
}


function renderShelf() {
  const ids = state.shuffleIds || [];
  const picks = ids.map((id) => state.games.find((g) => g.id === id)).filter(Boolean);
  const bg = (n) => {
    const g = picks[n];
    if (g && g.coverUrl) return `<span class="shelf-bg" style="background-image:url('${g.coverUrl}')"></span>`;
    const p = g ? platformOf(g.platform) : null;
    return `<span class="shelf-bg shelf-bg-fallback" style="--pc:${p ? p.color : '#e8c37a'}"></span>`;
  };
  const cards = [
    { act: 'continue', label: '继续游玩', en: 'CONTINUE', n: 0 },
    { act: 'favorite', label: '我的收藏', en: 'FAVORITES', n: 1 },
    { act: 'platforms', label: '全部平台', en: 'PLATFORMS', n: 2 },
    { act: 'random', label: '随便逛逛', en: 'SURPRISE ME', n: 3 }
  ];
  $('shelfTrack').innerHTML = cards.map((c) => {
    const g = picks[c.n];
    return `
    <button class="shelf-card" data-act="${c.act}" data-game="${g ? g.id : ''}">
      ${bg(c.n)}
      <span class="shelf-txt"><b>${c.label}</b><em>${c.en}</em></span>
    </button>`;
  }).join('');

  // 首页整幅背景跟着这批推荐里第一张有海报的游戏走
  applyShelfBackdrop(picks.find((g) => g && g.coverUrl));
}

let _backdropTimer = 0;
function applyShelfBackdrop(g) {
  const bd = $('backdropImg');
  if (!bd) return;
  if (!g || !g.coverUrl) return;
  // 连续移动焦点时，每移一格就换一张背景大图 = 每格一次解码 + 整屏重绘，
  // 卡片多的时候肉眼可见地掉帧。这里等光标停稳再换，快速划过不切图。
  clearTimeout(_backdropTimer);
  _backdropTimer = setTimeout(() => {
    bd.style.backgroundImage = `url("${g.coverUrl}")`;
    bd.classList.add('on');
  }, 120);
}

function shuffleFeature() {
  if (state.games.length < 2) return;
  let next = state.games[Math.floor(Math.random() * state.games.length)];
  let guard = 0;
  while (next.id === state.featuredId && guard++ < 8) {
    next = state.games[Math.floor(Math.random() * state.games.length)];
  }
  state.featuredId = next.id;
  renderHero(next);
  renderFeatureCard();
  sfx.click();
}

function reshuffleRecommend() {
  state.shuffleIds = freshShuffleIds();
  const shuffled = state.shuffleIds.map((id) => state.games.find((g) => g.id === id)).filter(Boolean);
  renderRow('blockNew', 'rowNew', 'newCount', shuffled, `${state.games.length} 个游戏`);
  renderShelf();
  sfx.click();
}

/**
 * 手动选择文件夹 → 扫描加入游戏库 → 跳到「本地游戏」分类。
 * 必须是顶层函数：首页快捷入口 handleHomeAction 在模块作用域调用它，
 * 以前定义在 bindUi 内部导致 ReferenceError，入口点了没反应。
 */
async function addLocalFolder({ fromSettings = false } = {}) {
  const r = await api.imports.folder();
  if (!r || !r.ok) return;
  if (fromSettings) { renderSettings(); closeSettings(); }
  if (!r.added) {
    toast('这个文件夹里没识别到游戏启动程序（会自动跳过安装器、运行库和说明文件）', 'err');
    return;
  }
  toast(`已添加 ${r.added} 款游戏（自动识别启动程序）`, 'ok');
  switchView('local', 'all');
}

/**
 * 直接点选启动程序（.exe / 快捷方式），一个文件算一款游戏。
 * 适合「游戏本体只有一个 exe」「放在同事电脑/U 盘上」这种没有规整目录的情况。
 */
async function addLocalExe({ fromSettings = false } = {}) {
  const r = await api.imports.file();
  if (!r || !r.ok) return;
  if (fromSettings) { renderSettings(); closeSettings(); }
  if (!r.added) {
    toast('没有可添加的启动程序（.exe / .lnk）', 'err');
    return;
  }
  const names = r.titles || [];
  toast(r.added === 1 && names[0]
    ? `已添加：${names[0]}`
    : `已添加 ${r.added} 款游戏`, 'ok');
  switchView('local', 'all');
}

function handleHomeAction(act, ds) {
  switch (act) {
    case 'play': case 'continue': {
      const g = ds.game ? state.games.find((x) => x.id === ds.game) : featuredGame();
      if (g) launchGame(g.id);
      break;
    }
    case 'detail': openDetail(ds.game); break;
    case 'shuffle-feature': shuffleFeature(); return;
    case 'shuffle': reshuffleRecommend(); return;
    case 'all': switchView('all', 'all'); return;
    case 'platforms': switchView('platforms', 'all'); return;
    case 'favorite': switchView('favorite', 'all'); return;
    case 'recent': switchView('recent', 'all'); return;
    case 'scan': $('btnScan').click(); break;
    case 'addLocal': addLocalFolder(); break;
    case 'addExe': addLocalExe(); break;
    case 'bulkRename': openBulkRename(); break;
    case 'covers': api.covers.fetch(); toast('正在后台联网搜海报'); break;
    case 'settings': openSettings(); break;
    case 'help': api.help.open(); break;
    case 'about':
      openSettings();
      setTimeout(() => {
        const t = document.querySelector('.set-tab[data-tab="about"]');
        if (t) t.click();
      }, 30);
      break;
    case 'fullscreen': api.window.action('fullscreen'); break;
    case 'living': toggleLivingRoom(); break;
    case 'sound': {
      const on = !state.settings.soundEnabled;
      saveSettings({ soundEnabled: on });
      toast(on ? '音效已开启' : '音效已关闭');
      break;
    }
    case 'random': {
      const pool = state.games.filter((g) => g.coverUrl);
      const g = pickRandom(pool.length ? pool : state.games, 1)[0];
      if (g) openDetail(g.id);
      break;
    }
    default: break;
  }
  sfx.click();
}

function renderHome() {
  const hasGames = state.games.length > 0;
  $('homeEmpty').hidden = hasGames;
  $('homeDash').hidden = !hasGames;
  ['blockRecent', 'blockFav', 'blockPlatforms'].forEach((id) => { $(id).hidden = true; });

  if (!hasGames) {
    $('blockNew').hidden = true;
    $('backdropImg').classList.remove('on');
    return;
  }

  const recent = state.games.filter((g) => g.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed);

  renderHero(featuredGame());          // 仍负责整幅背景光晕
  renderFeatureCard();

  if (!state.shuffleIds || state.shuffleIds.length === 0) {
    state.shuffleIds = freshShuffleIds();
  }
  const shuffled = state.shuffleIds.map((id) => state.games.find((g) => g.id === id)).filter(Boolean);
  renderRow('blockNew', 'rowNew', 'newCount', shuffled, `${state.games.length} 个游戏`);
  renderShelf();

  $('rowNewTitle').textContent = recent.length ? '推荐给你' : '从这里开始';
  updateClock();
}

function renderPlatformStrip() {
  const counts = new Map();
  for (const g of state.games) counts.set(g.platform, (counts.get(g.platform) || 0) + 1);
  const used = state.platforms
    .filter((p) => counts.get(p.key))
    .sort((a, b) => (counts.get(b.key) || 0) - (counts.get(a.key) || 0));
  if (!used.length) { $('blockPlatforms').hidden = true; return; }

  $('blockPlatforms').hidden = false;
  $('ptCount').textContent = `${used.length} 个平台`;
  $('ptStrip').innerHTML = used.map((p) => `
    <button class="pt-pill" data-platform="${p.key}" style="--pc:${p.color}">
      <span class="pp-glyph">${p.glyph}</span>
      <span class="pp-name">${escapeHtml(p.short)}</span>
      <span class="pp-count">${counts.get(p.key)}</span>
    </button>`).join('');
}

/* ---------------------------------------------------------- 渲染：平台总览 */
function renderPlatformPage() {
  const counts = new Map();
  const firstCover = new Map();
  for (const g of state.games) {
    counts.set(g.platform, (counts.get(g.platform) || 0) + 1);
    if (g.coverUrl && !firstCover.has(g.platform)) firstCover.set(g.platform, g.coverUrl);
  }
  const used = state.platforms
    .filter((p) => counts.get(p.key))
    .sort((a, b) => (counts.get(b.key) || 0) - (counts.get(a.key) || 0));

  $('sectionTitle').textContent = '全部平台';
  $('sectionCount').textContent = `${used.length} 个平台 · ${state.games.length} 个游戏`;

  $('platformPage').innerHTML = used.map((p) => {
    const cover = firstCover.get(p.key);
    const art = cover
      ? `<span class="pf-art" style="background-image:url('${cover}')"></span>`
      : `<span class="pf-art" style="--pc:${p.color}"><b>${p.glyph}</b></span>`;
    return `<button class="pf-card" data-platform="${p.key}" style="--pc:${p.color}">
      ${art}
      <span class="pf-body">
        <b>${escapeHtml(p.label)}</b>
        <em>${counts.get(p.key)} 个游戏</em>
      </span>
    </button>`;
  }).join('');
}

/* ---------------------------------------------------------- 渲染：网格 */
function renderGrid() {
  const list = visibleGames();
  const grid = $('grid');
  const titles = { home: '全部游戏', all: '全部游戏', recent: '最近启动', favorite: '我的收藏', local: '本地游戏', platform: '平台游戏' };
  const label = state.view === 'platform' && state.platform !== 'all'
    ? platformViewLabel(state.platform)
    : titles[state.view];
  $('sectionTitle').textContent = label;
  $('sectionCount').textContent = `${list.length} 个`;

  if (!list.length) {
    grid.innerHTML = '';
    $('empty').hidden = false;
    const sub = $('empty').querySelector('.empty-sub');
    if (!state.games.length) {
      $('empty').querySelector('.empty-title').textContent = '还没有游戏';
      sub.innerHTML = '把游戏放进 <code>GAME/平台名</code> 目录，然后点「重新扫描」';
      $('emptyScan').hidden = false;
    } else {
      $('empty').querySelector('.empty-title').textContent = '这里空空如也';
      sub.textContent = state.view === 'local' ? '在首页点「添加本地游戏」选择游戏文件夹即可'
        : state.view === 'favorite' ? '在游戏上按 F 就能收藏' : '换个平台或关键词试试';
      $('emptyScan').hidden = true;
    }
    return;
  }

  $('empty').hidden = true;
  const frag = document.createDocumentFragment();
  for (const g of list) frag.appendChild(makeCard(g));
  grid.replaceChildren(frag);

  if (state.focusedId && state.scrollToFocus) {
    const node = grid.querySelector(`.card[data-id="${state.focusedId}"]`);
    if (node) node.scrollIntoView({ block: 'nearest' });
    state.scrollToFocus = false;
  }
}

/* ---------------------------------------------------------- 渲染：游戏大厅 */
function genreTextOf(m) {
  if (!m) return '';
  const g = Array.isArray(m.genres) ? m.genres : String(m.genres || '').split(/[、,，/]/);
  return g.map((x) => String(x).trim()).filter(Boolean).slice(0, 2).join(' / ');
}

function hallFeatureGame(list) {
  if (!list.length) return null;
  for (const id of [state.hallFeatureId, state.focusedId]) {
    const hit = id && list.find((g) => g.id === id);
    if (hit) return hit;
  }
  // 优先本机已有游戏，再挑有封面 / 有简介的，主视觉不至于空着
  const local = list.filter((g) => g.sourceKey !== 'catalog' && g.installed !== false);
  return local.find((g) => g.coverUrl && g.metadata && g.metadata.description)
    || local.find((g) => g.coverUrl)
    || local[0]
    || list.find((g) => g.coverUrl && g.metadata && g.metadata.description)
    || list.find((g) => g.coverUrl)
    || list[0];
}

function renderHallTabs() {
  const fav = state.games.filter((g) => g.favorite).length;
  const recent = state.games.filter((g) => g.lastPlayed > 0).length;

  const norm = new Map();
  for (const g of state.games) {
    const k = String(g.platform || '').toLowerCase();
    norm.set(k, (norm.get(k) || 0) + 1);
  }

  const localCount = state.games.filter((g) => g.external === 'local').length;

  // 去重：这里不再放「全部游戏」——顶部平台栏已有一个，三处重复。
  // 本行只保留 本地游戏 / 收藏 / 最近启动 三个快捷筛选。
  const tabs = [
    `<button class="hall-tab ${state.view === 'local' ? 'is-active' : ''}" data-view="local" data-platform="all" style="--tc:#5fd0a8"><i></i>本地游戏<b>${localCount}</b></button>`,
    `<button class="hall-tab ${state.view === 'favorite' ? 'is-active' : ''}" data-view="favorite" data-platform="all" style="--tc:#e88b8b"><i></i>收藏<b>${fav}</b></button>`,
    `<button class="hall-tab ${state.view === 'recent' ? 'is-active' : ''}" data-view="recent" data-platform="all" style="--tc:#8ec5ff"><i></i>最近启动<b>${recent}</b></button>`
  ];
  $('hallTabs').innerHTML = tabs.join('');
}

function renderHallShelf() {
  const list = visibleGames();
  $('hallShelfCount').textContent = `共 ${list.length} 个 · 横排左右滚动`;
  $('hallMore').textContent = `查看全部 ${list.length} 个 →`;
  const row = $('hallRow');
  const frag = document.createDocumentFragment();
  for (const g of list.slice(0, 48)) frag.appendChild(makeCard(g));
  row.replaceChildren(frag);
  row.scrollLeft = 0;
}

function setHallFeature(g) {
  if (!g) return;
  state.hallFeatureId = g.id;
  const p = platformOf(g.platform);
  const m = g.metadata || {};
  const cover = g.coverUrl || '';
  const art = $('hallArt');
  art.style.backgroundImage = cover
    ? `url("${cover}")`
    : `radial-gradient(120% 130% at 82% 0%, ${hexA(p ? p.color : '#e8c37a', 0.4)}, transparent 62%)`;
  const mark = $('hallMark');
  mark.textContent = p ? p.glyph : '点';
  mark.style.color = p ? hexA(p.color, 0.07) : '';

  const poster = $('hallPoster');
  poster.style.setProperty('--pc', p ? p.color : '#e8c37a');
  poster.style.backgroundImage = cover ? `url("${cover}")` : '';
  poster.dataset.glyph = p ? p.glyph : '点';
  poster.classList.toggle('is-empty', !cover);

  const tags = [];
  if (p) tags.push(`<span class="hall-tag" style="color:${p.color};border-color:${hexA(p.color, 0.45)};background:${hexA(p.color, 0.14)}">${escapeHtml(p.label)}</span>`);
  if (g.sourceKey === 'catalog') tags.push('<span class="hall-tag gold">目录 · 未安装</span>');
  else if (g.installed === false) tags.push('<span class="hall-tag dim">未安装</span>');
  else tags.push('<span class="hall-tag">已安装</span>');
  if (g.favorite) tags.push('<span class="hall-tag gold">★ 收藏</span>');
  $('hallTags').innerHTML = tags.join('');

  $('hallName').textContent = g.title;
  const meta = [];
  const genre = genreTextOf(m);
  if (genre) meta.push(genre);
  if (m.developer) meta.push(m.developer);
  if (m.year) meta.push(String(m.year));
  meta.push(fmtPlaytime(g.playtime));
  $('hallMeta').innerHTML = meta.filter(Boolean).map((x) => `<span>${escapeHtml(String(x))}</span>`).join('');

  $('hallDesc').textContent = m.description
    || (g.sourceKey === 'catalog'
      ? '这是官方公开目录里的条目，只含名称、资料与官方封面，不含任何游戏文件。点下面的按钮可以查看获取方式。'
      : '这个游戏还没有简介资料。点「游戏详情」→「刷新资料」可以从官方商店自动补全，也可以自己填写。');

  const facts = [
    ['平台', p ? p.label : '—'],
    ['类型', genre || '—'],
    ['年份', m.year ? String(m.year) : '—'],
    ['已玩时长', fmtPlaytime(g.playtime)]
  ];
  $('hallFacts').innerHTML = facts
    .map(([k, v]) => `<div class="hall-fact"><span>${k}</span><b>${escapeHtml(String(v))}</b></div>`)
    .join('');

  $('hallFav').classList.toggle('is-on', !!g.favorite);
  $('hallPlay').textContent = g.sourceKey === 'catalog'
    ? (g.platform === 'STEAM' ? '前往 Steam 商店' : '查看获取方式')
    : (g.installed === false ? '未安装 · 查看详情' : '开始游戏');
}

function renderHall() {
  const list = visibleGames();
  const platformLabel = state.view === 'platform' && state.platform !== 'all'
    ? platformViewLabel(state.platform)
    : '全部平台';
  $('hallKicker').textContent = state.view === 'local' ? 'LOCAL GAMES'
    : state.view === 'favorite' ? 'FAVORITES'
    : state.view === 'recent' ? 'RECENTLY PLAYED' : 'LIBRARY';
  $('hallTitle').textContent = state.view === 'local' ? '本地游戏'
    : state.view === 'favorite' ? '我的收藏'
    : state.view === 'recent' ? '最近启动'
      : state.view === 'platform' && state.platform !== 'all' ? platformViewLabel(state.platform)
        : '游戏大厅';
  $('hallSub').textContent = `${list.length} 个游戏 · ${platformLabel}${state.query ? ` · 搜索「${state.query}」` : ''}`;

  renderHallTabs();

  const layoutText = $('hallLayoutText');
  if (layoutText) layoutText.textContent = state.libraryLayout === 'grid' ? '展厅' : '网格';
  document.querySelectorAll('.hall-sort').forEach((b) => b.classList.toggle('is-active', b.dataset.sort === state.sort));

  if (!list.length) {
    $('hallHero').hidden = true;
    $('hallShelf').hidden = true;
    $('empty').hidden = false;
    const sub = $('empty').querySelector('.empty-sub');
    if (!state.games.length) {
      $('empty').querySelector('.empty-title').textContent = '还没有游戏';
      sub.innerHTML = '把游戏放进 <code>GAME/平台名</code> 目录，然后点「重新扫描」';
      $('emptyScan').hidden = false;
    } else {
      $('empty').querySelector('.empty-title').textContent = '这里空空如也';
      sub.textContent = state.view === 'favorite' ? '在游戏上按 F 就能收藏' : '换个平台或关键词试试';
      $('emptyScan').hidden = true;
    }
    return;
  }

  $('hallHero').hidden = false;
  $('hallShelf').hidden = false;
  $('empty').hidden = true;
  setHallFeature(hallFeatureGame(list));
  renderHallShelf();
}

/* ---------------------------------------------------------- 空间导航 */
const FOCUS_SELECTOR = [
  '.pb-item', '.tab', '.hero-actions .btn', '.card', '.pf-card', '.pt-pill',
  '.link-btn', '.tile', '.set-tab', '.settings-body .btn', '.settings-body select',
  '.detail-actions .btn',
  '.hh-round', '.hg-round', '.hg-play', '.hg-small', '.hg-thumb',
  '.hg-quick-item', '.shelf-card', '.shelf-rail',
  '.settings-body .switch', '.settings-body input[type="checkbox"]',
  '.confirm-actions .btn', '.confirm-check',
  '.src-card .switch', '.src-card input[type="checkbox"]', '.src-card input[type="text"]',
  '.src-card input[type="password"]', '.meta-editor .btn', '.meta-editor input',
  '.meta-editor textarea', '#optDeadzone',
  '.hall-tab', '.hall-tool', '.hall-sort', '.hall-actions .btn',
  '.perf-card .btn',
  '.qm-item', '.qm-close'
].join(', ');

function getFocusScope() {
  const confirm = $('confirmOverlay');
  const settings = $('settingsOverlay');
  const detail = $('detailOverlay');
  const quick = $('quickMenu');
  // 顶部「快捷 / 其他」二级菜单：焦点必须锁在面板内，否则手柄会跑到主界面卡片上
  if (quick && !quick.hidden) return quick;
  if (confirm && !confirm.hidden) return confirm;
  if (settings && !settings.hidden) return settings;
  if (detail && !detail.hidden) return detail;
  return document;
}

function getFocusables() {
  const scope = getFocusScope();
  return [...scope.querySelectorAll(FOCUS_SELECTOR)].filter((el) => {
    if (el.offsetParent === null) return false;
    // 侧栏是可滚动容器：视口外的平台也要能走到，focusEl 会自动滚进来
    if (el.closest('.pb-track')) return true;
    if (el.closest('.row-track')) return true;
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < window.innerHeight;
  });
}

function focusEl(el, instant) {
  if (!el || !document.contains(el)) return;
  document.querySelectorAll('.is-focus').forEach((n) => n.classList.remove('is-focus'));
  state.focusEl = el;
  el.classList.add('is-focus');
  // 手柄/方向键连续移动时用即时滚动：smooth 会排队拖尾，跟不上快速连按。
  // 鼠标点击/弹窗等场景仍保留平滑滚动。
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: instant ? 'auto' : 'smooth' });
  if (el.classList.contains('card')) {
    setFocus(el.dataset.id, { silent: true, scroll: false });
    const g = state.games.find((x) => x.id === el.dataset.id);
    if (g) applyShelfBackdrop(g);
  }
}

function moveSpatial(dir) {
  const list = getFocusables();
  if (!list.length) return;
  let cur = state.focusEl && document.contains(state.focusEl) && state.focusEl.offsetParent !== null
    ? state.focusEl : null;
  if (!cur) { focusEl(list[0]); return; }

  const cr = cur.getBoundingClientRect();
  const cx = cr.left + cr.width / 2;
  const cy = cr.top + cr.height / 2;
  let best = null;
  let bestScore = Infinity;

  for (const el of list) {
    if (el === cur) continue;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    let primary;
    let secondary;
    if (dir === 'left') { if (dx > -16) continue; primary = -dx; secondary = Math.abs(dy); }
    else if (dir === 'right') { if (dx < 16) continue; primary = dx; secondary = Math.abs(dy); }
    else if (dir === 'up') { if (dy > -16) continue; primary = -dy; secondary = Math.abs(dx); }
    else { if (dy < 16) continue; primary = dy; secondary = Math.abs(dx); }
    const score = primary + secondary * 2.4;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) { focusEl(best, true); sfx.move(); }
}

/**
 * 手柄左右键改值：下拉框循环选项，开关直接切换。
 * 返回 true 表示这次按键被控件吃掉了，不再做空间移动。
 */
function adjustFocusable(dir) {
  const el = state.focusEl;
  if (!el || !document.contains(el)) return false;
  if (el.tagName === 'SELECT') {
    const total = el.options.length;
    if (total < 2) return false;
    const step = dir > 0 ? 1 : -1;
    el.selectedIndex = (el.selectedIndex + step + total) % total;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    sfx.move();
    return true;
  }
  return false;
}

function activateFocus() {
  const el = state.focusEl;
  if (!el || !document.contains(el)) return false;
  // 卡片一律先进详情：键盘 Enter / 手柄 A 也一样，避免选着选着直接开游戏
  if (el.classList.contains('card')) { openDetail(el.dataset.id); return true; }
  // 下拉框用 A 键时不需要弹出系统菜单：直接切到下一个选项
  if (el.tagName === 'SELECT') { adjustFocusable(1); return true; }
  el.click();
  return true;
}

/* ---------------------------------------------------------- 焦点 */
function setFocus(id, { silent = false, scroll = true } = {}) {
  if (!id) return;
  const prev = document.querySelector('.card.is-focused');
  if (prev) prev.classList.remove('is-focused');
  state.focusedId = id;
  const node = document.querySelector(`.card[data-id="${id}"]`);
  if (node) {
    node.classList.add('is-focused');
    // scroll=false 供 focusEl 使用：那边已经滚过一次（即时滚动），这里再用
    // smooth 滚一次会和它打架，快速连按时表现为"滑一下又追一下"的粘滞。
    if (scroll) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  // 展厅模式下，光标移到哪张卡，主视觉就跟着切到那款游戏
  const hall = $('hall');
  if (hall && !hall.hidden) {
    const g = state.games.find((x) => x.id === id);
    if (g) setHallFeature(g);
  }
  if (!silent) sfx.move();
}

function moveFocus(dx, dy) {
  const list = getFocusables();
  if (!list.length) return;
  const cur = state.focusEl;
  if (!cur || !list.includes(cur)) { focusEl(list[0]); return; }

  const cr = cur.getBoundingClientRect();
  const cx = cr.left + cr.width / 2;
  const cy = cr.top + cr.height / 2;
  let best = null;
  let bestScore = Infinity;

  for (const el of list) {
    if (el === cur) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const ex = r.left + r.width / 2;
    const ey = r.top + r.height / 2;
    const vx = ex - cx;
    const vy = ey - cy;
    if (dx && Math.sign(vx) !== Math.sign(dx)) continue;
    if (dy && Math.sign(vy) !== Math.sign(dy)) continue;
    const primary = dx ? Math.abs(vx) : Math.abs(vy);
    const secondary = dx ? Math.abs(vy) : Math.abs(vx);
    if (primary < 10) continue;
    // 主方向优先，侧向偏移加重惩罚：同一行/同一列的元素更容易被选中
    const score = primary + secondary * 2.4;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) focusEl(best);
}

/* ---------------------------------------------------------- 详情 */
function openDetail(id) {
  const g = state.games.find((x) => x.id === id);
  if (!g) return;
  state.detailId = id;
  const p = platformOf(g.platform);
  const overlay = $('detailOverlay');
  overlay.hidden = false;
  state.focusEl = null;
  renderPadHints();

  const accent = (p && p.color) || '#e8c37a';
  const art = $('detailArt');
  if (g.coverUrl) art.style.backgroundImage = `url("${g.coverUrl}")`;
  else {
    art.style.backgroundImage = 'none';
    art.style.background = `radial-gradient(70% 70% at 20% 10%, ${hexA(accent, 0.45)}, transparent 70%), #0b0b11`;
  }
  // 右上角那团光跟着平台色走，一眼能看出是哪个平台
  const glow = $('detailGlow');
  if (glow) glow.style.background = `radial-gradient(circle, ${hexA(accent, 0.55)}, transparent 68%)`;

  const cover = $('detailCover');
  if (g.coverUrl) { cover.style.backgroundImage = `url("${g.coverUrl}")`; cover.innerHTML = ''; }
  else { cover.style.backgroundImage = 'none'; cover.innerHTML = coverHtml(Object.assign({}, g, { coverUrl: null })); }

  $('detailChips').innerHTML = `
    <span class="chip gold">${p ? escapeHtml(p.label) : escapeHtml(g.platform)}</span>
    ${g.favorite ? '<span class="chip fav">★ 已收藏</span>' : ''}`;
  $('detailTitle').textContent = g.title;

  // 标题下面那行：年份 · 开发商 · 类型（有才显示），信息密度一眼扫完
  const sub = [];
  const m = g.metadata || {};
  if (m.year) sub.push(`<b>${escapeHtml(String(m.year))}</b>`);
  if (m.developer) sub.push(escapeHtml(String(m.developer)));
  const genres = Array.isArray(m.genres) ? m.genres : String(m.genres || '').split(/[、,，]/).filter(Boolean);
  if (genres.length) sub.push(escapeHtml(String(genres[0]).trim()));
  if (g.installed === false && g.sourceKey === 'catalog') sub.push('未安装 · 目录条目');
  const subEl = $('detailSub');
  if (subEl) subEl.innerHTML = sub.join('<i></i>');

  let emuText = '直接启动';
  if (p && p.emulator !== 'direct') {
    const key = (state.settings.platformEmulator || {})[p.key] || p.emulator;
    emuText = (state.settings.emulatorLabels || {})[key] || key;
    const core = (state.settings.platformCore || {})[p.key];
    if (key === 'retroarch') emuText += core ? ` · ${core}` : ' · 自动核心';
  }

  $('detailStats').innerHTML = `
    <div class="stat"><span>游玩时长</span><b>${fmtPlaytime(g.playtime)}</b></div>
    <div class="stat"><span>启动次数</span><b>${g.playCount || 0} 次</b></div>
    <div class="stat"><span>文件体积</span><b>${fmtSize(g.size)}</b></div>
    <div class="stat"><span>最近启动</span><b>${fmtDate(g.lastPlayed)}</b></div>`;

  renderDetailMeta(g);
  $('detailPath').textContent = g.launchPath || g.path;
  const installNote = g.sourceKey === 'catalog'
    ? (g.platform === 'STEAM'
      ? ' · 官方目录条目（未安装）：点启动会打开 Steam 官方商店页'
      : ' · 官方目录条目（未安装）：请自行准备游戏文件后放进对应平台目录')
    : (g.installed === false ? ' · 尚未安装，请先到对应客户端下载' : '');
  $('detailNote').textContent = `启动方式：${emuText}${installNote}`;

  const playText = g.sourceKey === 'catalog'
    ? (g.platform === 'STEAM' ? '前往 Steam 商店' : '查看获取方式')
    : (g.installed === false ? '未安装 · 查看说明' : '开始游戏');
  if ($('detailPlayText')) $('detailPlayText').textContent = playText;
  else $('detailPlay').textContent = playText;
  $('detailPlay').onclick = () => launchGame(g.id);
  $('detailReveal').onclick = async () => {
    const r = await api.game.reveal(g.id);
    if (r && r.ok) toast('已在文件夹中定位', 'ok');
    else toast((r && r.error) || '找不到游戏文件', 'err');
  };
  // 自动识别的启动程序不一定对：本地游戏、Windows 游戏、以及扫描进来的 ROM
  // 都允许手动重选（比如把 DLC/补丁选成本体，或把压缩格式换成正确的 ROM）。
  // 官方目录条目（catalog）没有真实文件，不给这两个按钮。
  const isCatalog = g.sourceKey === 'catalog' || g.external === 'src:catalog';
  const isRealFile = !!g.path || !!g.launchPath || !!g.entry;
  const canPickExe = !isCatalog && isRealFile;
  $('detailPickExe').hidden = !canPickExe;
  $('detailPickExe').textContent = g.platform === 'windows' ? '指定启动程序' : '重新选择 ROM';
  $('detailPickExe').onclick = async () => {
    const r = await api.game.pickExe(g.id);
    if (!r || !r.ok) return;
    // 后端存的是 launchPath（重扫不会被冲掉），这里同步显示
    g.launchPath = r.launchPath || r.path;
    $('detailPath').textContent = g.launchPath || g.path;
    toast('已换成你选的文件，重扫也不会被覆盖', 'ok');
  };
  // 识别错的条目（DLC/补丁/安装器/压缩格式等）都能从库里移除，不动硬盘文件。
  // 移除后会自动加进排除名单，重新扫描也不会复活。
  const canRemove = !isCatalog && isRealFile;
  $('detailRemove').hidden = !canRemove;
  $('detailRemove').title = '从游戏库移除（只删条目，不动硬盘文件；重扫也不会再加回来）';
  $('detailRemove').onclick = () => removeGame(g.id);
  $('detailCoverBtn').onclick = async () => {
    const r = await api.game.pickCover(g.id);
    if (r.ok) {
      const hit = state.games.find((x) => x.id === g.id);
      if (hit) hit.coverUrl = r.coverUrl;
      renderAll();
      openDetail(g.id);
      toast('封面已更新', 'ok');
    }
  };
  $('detailCoverNet').onclick = () => fetchCoverOnline(g);
  if ($('detailAppid')) $('detailAppid').onclick = () => openAppidDialog(g);
  $('detailRenameBtn').onclick = () => openRename(g);
  const favBtn = $('detailFav');
  favBtn.textContent = g.favorite ? '取消收藏' : '收藏';
  favBtn.onclick = async () => { await toggleFavorite(g.id); openDetail(g.id); };

  $('metaEditor').hidden = true;
  $('detailMetaBtn').onclick = () => openMetaEditor(g);
  $('metaCancel').onclick = () => { $('metaEditor').hidden = true; };
  $('metaSave').onclick = saveMeta;
  $('detailRefreshBtn').onclick = async () => {
    toast('正在从官方商店获取资料…');
    const r = await api.metadata.refresh({ id: g.id });
    const hit = state.games.find((x) => x.id === g.id);
    if (r.ok && r.metadata && hit) {
      hit.metadata = r.metadata;
      renderDetailMeta(hit);
      toast('资料已更新', 'ok');
    } else {
      toast('暂时没找到公开资料，可点「编辑资料」自己填写', 'err');
    }
  };

  setTimeout(() => focusEl($('detailPlay')), 120);
  sfx.click();
}

/* ---------------------------------------------------------- 游戏资料 */
function renderDetailMeta(g) {
  const el = $('detailMeta');
  const m = g.metadata;
  if (!m || (!m.description && !m.year && !m.developer)) {
    el.innerHTML = '<div class="meta-empty">暂无简介 · 点「刷新资料」自动补全，或「编辑资料」自己写一句</div>';
    return;
  }
  const chips = [];
  if (m.year) chips.push(`<span class="chip">${escapeHtml(m.year)}</span>`);
  if (m.developer) chips.push(`<span class="chip">${escapeHtml(m.developer)}</span>`);
  const genres = Array.isArray(m.genres) ? m.genres : String(m.genres || '').split(/[、,，]/);
  genres.filter(Boolean).slice(0, 3).forEach((x) => chips.push(`<span class="chip">${escapeHtml(String(x).trim())}</span>`));
  if (m.score) chips.push(`<span class="chip gold">Metacritic ${escapeHtml(m.score)}</span>`);
  el.innerHTML = `
    ${chips.length ? `<div class="hero-chips meta-chips">${chips.join('')}</div>` : ''}
    <p class="meta-desc">${escapeHtml(m.description || '暂无简介')}</p>
    <div class="meta-origin">资料来源：${escapeHtml(m.origin || '本地')}${m.matchedBy === 'title' ? ' · 按名称匹配，请核对' : ''}</div>`;
}

function openMetaEditor(g) {
  const m = g.metadata || {};
  $('metaDesc').value = m.description || '';
  $('metaYear').value = m.year || '';
  $('metaDev').value = m.developer || '';
  $('metaGenre').value = Array.isArray(m.genres) ? m.genres.join('、') : (m.genres || '');
  $('metaEditor').hidden = false;
  setTimeout(() => $('metaDesc').focus(), 60);
}

async function saveMeta() {
  const id = state.detailId;
  if (!id) return;
  const patch = {
    description: $('metaDesc').value.trim(),
    year: $('metaYear').value.trim(),
    developer: $('metaDev').value.trim(),
    genres: $('metaGenre').value.trim()
  };
  const r = await api.metadata.save(id, patch);
  if (!r.ok) { toast('保存失败', 'err'); return; }
  const g = state.games.find((x) => x.id === id);
  if (g) g.metadata = r.metadata;
  $('metaEditor').hidden = true;
  if (g) renderDetailMeta(g);
  toast('资料已保存', 'ok');
}

function closeDetail() {
  if ($('appidOverlay') && !$('appidOverlay').hidden) closeAppidDialog();
  $('detailOverlay').hidden = true;
  state.detailId = null;
  renderPadHints();
}

async function toggleFavorite(id) {
  const g = state.games.find((x) => x.id === id);
  if (!g) return;
  g.favorite = !g.favorite;
  await api.library.update(id, { favorite: g.favorite });
  sfx.click();
  renderAll();
  toast(g.favorite ? '已加入收藏' : '已取消收藏', 'ok');
}

/* ---------------------------------------------------------- 启动 */
async function launchGame(id) {
  const g = state.games.find((x) => x.id === id);
  if (!g) return;
  if (state.busy || (state.hosting && !state.restarting)) return;
  state.playingId = id;
  state.busy = true;
  state.hostEnded = false;
  state.hostPhase = 'idle';
  state.hostMessage = '';

  const overlay = $('launchOverlay');
  const cover = $('launchCover');
  $('launchTitle').textContent = g.title;
  $('launchEmu').textContent = '正在唤醒模拟器…';
  if (g.coverUrl) cover.style.backgroundImage = `url("${g.coverUrl}")`;
  else cover.style.background = `radial-gradient(circle, ${platformOf(g.platform)?.color || '#e8c37a'}55, transparent 70%)`;
  overlay.hidden = false;
  overlay.classList.remove('hide');
  sfx.launch();
  rumble('launch');

  const res = await api.game.launch(id);
  if (!res.ok) {
    overlay.classList.add('hide');
    setTimeout(() => { overlay.hidden = true; state.busy = false; }, 450);
    toast(res.error || '启动失败', 'err');
    // 后端授权二次校验拦下来的：重新拉一次授权状态，把门禁面板亮出来
    if (res.licenseBlocked && api.license) {
      try {
        const st = await api.license.status();
        licStatus = st;
        if (st && st.mode !== 'licensed') showGate(st);
      } catch { /* 拉不到状态就只保留提示 */ }
    }
    return;
  }

  const emu = (state.settings.emulatorLabels || {})[res.emulator] || res.emulator || '';
  $('launchEmu').textContent = res.hosting
    ? `正在接入客户端 · ${emu || '模拟器'}`
    : (emu ? `已交给 ${emu}${res.core ? ' · ' + res.core : ''}` : '已启动');

  if (res.hosting) {
    // 不等舞台动画结束就切到「游戏中」：否则这几百毫秒里手柄 A 键还能触发界面，
    // 会重复启动游戏、或弹出设置层把模拟器焦点抢走。
    state.hosting = true;
    state.hostPhase = 'searching';
    state.hostMode = res.mode || 'embed';
  }

  setTimeout(() => {
    overlay.classList.add('hide');
    setTimeout(() => {
      overlay.hidden = true;
      state.busy = false;
      if (res.hosting && !state.hostEnded) openPlayStage(g.title, res.mode);
    }, 480);
  }, res.hosting ? 420 : 1450);

  g.playCount = (g.playCount || 0) + 1;
  g.lastPlayed = Date.now();
  renderGrid();
}

/* ---------------------------------------------------------- 重命名 / 联网封面 */
async function fetchCoverOnline(g) {
  const btn = $('detailCoverNet');
  const label = btn ? btn.innerHTML : '';
  if (btn) {
    btn.classList.add('is-busy');
    btn.innerHTML = btn.innerHTML.replace(/>[^<]*<\/button>/, '>搜索中…</button>');
  }
  toast('正在联网按名字找封面…');
  let r = null;
  try { r = await api.covers.fetchOne(g.id); } catch (e) { r = { ok: false, error: e.message }; }
  if (btn) { btn.classList.remove('is-busy'); btn.innerHTML = label; }
  if (!r || !r.ok) {
    // 文案要说清楚「是没图」还是「名字对不上」，否则用户只会觉得功能坏了
    toast((r && r.error) || '没找到封面', 'err', 5200);
    return;
  }
  const hit = state.games.find((x) => x.id === g.id);
  if (hit) hit.coverUrl = r.coverUrl;
  renderAll();
  openDetail(g.id);
  toast(r.how === 'manual' ? '封面已按 AppID 取回' : '封面已更新', 'ok');
}

/* ---------------------------------------------------------- 手动 AppID 补图 */
let appidTargetId = null;

function openAppidDialog(g) {
  appidTargetId = g.id;
  $('appidInput').value = g.appid || '';
  $('appidOverlay').hidden = false;
  state.focusEl = null;
  setTimeout(() => { const i = $('appidInput'); if (i) { i.focus(); i.select(); } }, 40);
}

function closeAppidDialog() {
  $('appidOverlay').hidden = true;
  appidTargetId = null;
}

async function submitAppid() {
  const id = appidTargetId;
  const appid = $('appidInput').value.trim();
  if (!id) return;
  if (!/^\d{2,10}$/.test(appid)) { toast('AppID 只能是数字，例如 1091500', 'err'); return; }
  $('appidOk').disabled = true;
  $('appidOk').textContent = '取图中…';
  let r = null;
  try { r = await api.covers.fetchAppid(id, appid); } catch (e) { r = { ok: false, error: e.message }; }
  $('appidOk').disabled = false;
  $('appidOk').textContent = '取封面';
  if (!r || !r.ok) { toast((r && r.error) || '取封面失败', 'err', 5000); return; }
  const hit = state.games.find((x) => x.id === id);
  if (hit) { hit.coverUrl = r.coverUrl; hit.appid = appid; }
  closeAppidDialog();
  renderAll();
  openDetail(id);
  toast('封面已按 AppID 取回', 'ok');
}

function openRename(g) {  state.renamingId = g.id;
  $('renameInput').value = g.title || '';
  $('renameOverlay').hidden = false;
  state.focusEl = null;
  setTimeout(() => {
    const i = $('renameInput');
    if (i) { i.focus(); i.select(); }
  }, 40);
}

function closeRename() {
  $('renameOverlay').hidden = true;
  state.renamingId = null;
}

async function saveRename() {
  const id = state.renamingId;
  if (!id) return;
  const title = String($('renameInput').value || '').trim();
  if (!title) { toast('名字不能为空', 'err'); return; }
  const r = await api.library.update(id, { title });
  if (!r || !r.ok) { toast('改名失败', 'err'); return; }
  closeRename();
  const hit = state.games.find((x) => x.id === id);
  if (hit && r.game) hit.title = r.game.title;
  renderAll();
  openDetail(id);
  toast('已重命名', 'ok');

  // 名字变了：顺手按新名字联网找一次封面
  if (r.renamed) {
    let res = null;
    try { res = await api.covers.fetchOne(id); } catch { res = null; }
    if (res && res.ok) {
      const h2 = state.games.find((x) => x.id === id);
      if (h2) h2.coverUrl = res.coverUrl;
      renderAll();
      openDetail(id);
      toast('按新名字找到了封面', 'ok');
    }
  }
}

/* ---------------------------------------------------------- 批量改名 */
function openBulkRename() {
  if (!state.games || !state.games.length) { toast('游戏库是空的，先添加游戏', 'err'); return; }
  state.bulkDraft = new Map();
  state.bulkIndex = new Map(state.games.map((g) => [g.id, g]));
  $('bulkFilter').value = '';
  $('bulkNoCover').checked = false;
  $('bulkProgress').hidden = true;
  $('bulkSave').disabled = false;
  $('bulkOverlay').hidden = false;
  renderBulkList();
  setTimeout(() => { const i = $('bulkFilter'); if (i) i.focus(); }, 50);
}

function closeBulkRename() {
  $('bulkOverlay').hidden = true;
  state.bulkDraft = new Map();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
}

function bulkValueOf(g) {
  if (state.bulkDraft && state.bulkDraft.has(g.id)) return state.bulkDraft.get(g.id);
  return g.title || '';
}

function bulkRowHTML(g) {
  const p = platformOf(g.platform);
  const thumb = g.coverUrl
    ? `<img class="bulk-thumb" src="${g.coverUrl}" alt="" loading="lazy" />`
    : `<span class="bulk-thumb">${p ? escapeHtml(p.glyph) : '—'}</span>`;
  return `<div class="bulk-row" data-id="${g.id}">`
    + thumb
    + `<span class="bulk-plat">${p ? escapeHtml(p.short || p.label) : '其他'}</span>`
    + `<input class="bulk-input" data-id="${g.id}" maxlength="60" spellcheck="false" value="${escapeHtml(bulkValueOf(g))}" />`
    + `<span class="bulk-flag">${g.titleOverride ? '已改' : ''}</span>`
    + '</div>';
}

function renderBulkList() {
  const kw = String($('bulkFilter').value || '').trim().toLowerCase();
  const onlyNoCover = $('bulkNoCover').checked;
  let list = state.games.slice();
  if (onlyNoCover) list = list.filter((g) => !g.coverUrl);
  if (kw) {
    list = list.filter((g) => {
      const p = platformOf(g.platform);
      const hay = [g.title, g.titleEn, g.py, g.pyShort, p && p.short, p && p.label]
        .filter(Boolean).join(' ').toLowerCase();
      return hay.includes(kw);
    });
  }
  list.sort((a, b) => String(a.platform || '').localeCompare(String(b.platform || ''))
    || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
  $('bulkList').innerHTML = list.map(bulkRowHTML).join('')
    || '<p class="bulk-empty">没有符合条件的游戏</p>';
  updateBulkStat();
}

function updateBulkStat() {
  let changed = 0;
  for (const [id, v] of state.bulkDraft || []) {
    const g = state.bulkIndex && state.bulkIndex.get(id);
    const t = String(v || '').trim();
    if (g && t && t !== g.title) changed += 1;
  }
  const total = $('bulkList').querySelectorAll('.bulk-row').length;
  $('bulkStat').textContent = `共 ${total} 个 · 已改 ${changed}`;
  const btn = $('bulkSave');
  if (btn && !btn.disabled) btn.textContent = changed ? `保存改动（${changed}）` : '保存改动';
}

function onBulkInput(e) {
  const inp = e.target.closest('.bulk-input');
  if (!inp) return;
  const id = inp.dataset.id;
  const g = state.bulkIndex && state.bulkIndex.get(id);
  if (!g) return;
  state.bulkDraft.set(id, inp.value);
  const row = inp.closest('.bulk-row');
  const v = inp.value.trim();
  const dirty = !!v && v !== g.title;
  row.classList.toggle('is-changed', dirty);
  row.querySelector('.bulk-flag').textContent = dirty ? '待保存' : (g.titleOverride ? '已改' : '');
  updateBulkStat();
}

async function saveBulkRename() {
  const items = [];
  for (const [id, v] of state.bulkDraft || []) {
    const g = state.bulkIndex && state.bulkIndex.get(id);
    const t = String(v || '').trim();
    if (g && t && t !== g.title) items.push({ id, title: t.slice(0, 60) });
  }
  if (!items.length) { toast('没有改动需要保存'); return; }
  const btn = $('bulkSave');
  btn.disabled = true;
  btn.textContent = '保存中…';
  let r = null;
  try { r = await api.library.renameBatch(items); } catch (err) { r = { ok: false, error: err.message }; }
  if (!r || !r.ok) {
    btn.disabled = false;
    btn.textContent = '保存改动';
    toast('保存失败：' + ((r && r.error) || '未知错误'), 'err');
    return;
  }
  const ids = r.ids || [];
  const doCover = $('bulkAutoCover').checked && ids.length > 0;
  state.bulkDraft = new Map();
  let fresh = null;
  try { fresh = await api.library.get(); } catch { fresh = null; }
  if (fresh && fresh.games) state.games = fresh.games;
  renderAll();
  closeBulkRename();
  btn.disabled = false;
  btn.textContent = '保存改动';
  toast(`已改 ${r.renamed} 个游戏名`, 'ok');
  if (doCover) {
    toast(`正在联网搜海报（${ids.length} 个）…`);
    let cr = null;
    try { cr = await api.covers.fetchFor(ids); } catch { cr = null; }
    const after = await api.library.get().catch(() => null);
    if (after && after.games) { state.games = after.games; renderAll(); }
    if (cr && cr.total) {
      toast(cr.added ? `海报已补 ${cr.added} / ${cr.total} 张` : '这几个暂时没搜到海报', cr.added ? 'ok' : 'err');
    }
  }
}

/* ---------------------------------------------------------- 在线更新 */
function setUpdateBox(html) {
  const box = $('updateBox');
  if (!box) return;
  box.hidden = !html;
  box.innerHTML = html || '';
}

async function checkUpdate() {
  const btn = $('btnCheckUpdate');
  if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
  setUpdateBox('<p class="up-line">正在连接更新地址…</p>');
  let r = null;
  try { r = await api.update.check(); } catch (e) { r = { ok: false, error: e.message }; }
  if (btn) { btn.disabled = false; btn.textContent = '检查更新'; }

  if (!r || !r.ok) {
    setUpdateBox(`<p class="up-line up-err">检查失败：${escapeHtml((r && r.error) || '未知错误')}<br>也可以到官网手动下载最新版覆盖。</p>`);
    return;
  }
  if (!r.newer) {
    setUpdateBox(`<p class="up-line up-ok">已经是最新版本 v${escapeHtml(r.current)}</p>`);
    return;
  }

  const notes = (r.notes || []).map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  const size = r.size ? ` · ${(r.size / 1048576).toFixed(1)} MB` : '';
  const partCount = (r.parts || []).length;
  let action = '<span class="up-line up-err">新版还没上传到可下载的位置</span>';
  if (r.url) action = `<button class="btn primary small" id="upDo">下载 v${escapeHtml(r.latest)}${size}</button>`;
  else if (partCount) action = `<button class="btn primary small" id="upDo">下载 v${escapeHtml(r.latest)}${size} · 自动合并 ${partCount} 卷</button>`;
  else if (r.page) action = `<button class="btn primary small" id="upPage">打开下载页</button>`;
  setUpdateBox([
    `<p class="up-line up-new">发现新版本 v${escapeHtml(r.latest)}（当前 v${escapeHtml(r.current)}）</p>`,
    notes ? `<ul class="up-notes">${notes}</ul>` : '',
    `<div class="up-actions">${action}<button class="btn ghost small" id="upLater">以后再说</button></div>`,
    '<div class="up-progress" id="upProg" hidden><i></i><span></span></div>'
  ].join(''));

  if ($('upDo')) $('upDo').addEventListener('click', () => downloadUpdate(r));
  if ($('upPage')) {
    $('upPage').addEventListener('click', async () => {
      const res = await api.update.openPage(r.page);
      if (!res || !res.ok) toast('打不开下载页，请手动访问官网', 'err');
      else toast('已用浏览器打开下载页');
    });
  }
  if ($('upLater')) $('upLater').addEventListener('click', () => setUpdateBox(''));
}

async function downloadUpdate(r) {
  const btn = $('upDo');
  const prog = $('upProg');
  if (btn) { btn.disabled = true; btn.textContent = '下载中…'; }
  if (prog) prog.hidden = false;
  const off = api.update.onProgress((p) => {
    if (!prog) return;
    const bar = prog.querySelector('i');
    if (bar) bar.style.width = (p.percent || 0) + '%';
    const label = prog.querySelector('span');
    if (label) {
      const mb = (p.received / 1048576).toFixed(1);
      const all = p.total ? (p.total / 1048576).toFixed(0) : '?';
      label.textContent = `${mb} / ${all} MB`;
    }
  });
  let res = null;
  try { res = await api.update.download(r.url || '', r.latest, r.parts || []); } catch (e) { res = { ok: false, error: e.message }; }
  off();
  if (!res || !res.ok) {
    if (prog) prog.hidden = true;
    if (btn) { btn.disabled = false; btn.textContent = '重试下载'; }
    toast('下载失败：' + ((res && res.error) || '未知错误'), 'err');
    return;
  }
  toast('已下载到「下载」文件夹');
  setUpdateBox([
    `<p class="up-line up-ok">已下载：${escapeHtml(res.name || '')}</p>`,
    '<p class="up-line">解压后覆盖到原来那个文件夹就行，<b>data 目录别删</b>——游戏库、封面和存档都在里面。</p>',
    '<div class="up-actions"><button class="btn primary small" id="upOpen">打开所在文件夹</button></div>'
  ].join(''));
  if ($('upOpen')) $('upOpen').addEventListener('click', () => api.app.openPath('downloads'));
}

/* ---------------------------------------------------------- 游戏中舞台 */
function openPlayStage(title, mode) {
  state.hosting = true;
  padHome.since = 0;
  padHome.fired = false;
  padRestart.since = 0;
  padRestart.fired = false;
  $('playTitle').textContent = title;
  $('playStage').hidden = false;
  document.body.classList.add('is-playing');
  applyHostStatus({
    phase: state.hostPhase || 'searching',
    mode: mode || state.hostMode || 'embed',
    message: state.hostMessage
  });
}

function closePlayStage() {
  state.hosting = false;
  state.hostPhase = 'idle';
  $('playStage').hidden = true;
  $('playWait').hidden = false;
  document.body.classList.remove('is-playing');
}

/** 重开当前游戏：杀掉旧模拟器进程 → 等它退出 → 重新走一次启动流程 */
async function restartPlaying() {
  const id = state.playingId;
  if (!id || state.restarting) return;
  state.restarting = true;
  toast('正在重开游戏…');
  try { await api.game.hostBack(); } catch { /* noop */ }
  await new Promise((r) => setTimeout(r, 1000));
  state.hosting = false;
  state.busy = false;
  state.hostEnded = false;
  launchGame(id);
  // 兜底：旧进程的结束事件最多压 6 秒
  setTimeout(() => { state.restarting = false; }, 6000);
}

/** 打开金手指面板（独立置顶窗口，游戏画面不会被挡住） */
async function openCheats() {
  if (!state.playingId) return;
  const r = await api.cheats.open(state.playingId);
  if (r && r.ok === false) toast(r.error || '暂时打不开金手指面板', 'err');
}
window.openCheats = openCheats;

/** 返回主页面（手柄 Y 键 / 播放条「主页」） */
function goHome() {
  if (!$('settingsOverlay').hidden) closeSettings();
  if (!$('detailOverlay').hidden) closeDetail();
  if (state.query) { $('searchInput').value = ''; state.query = ''; }
  switchView('home', 'all');
}

function applyHostStatus(p) {
  if (!state.hosting) return;
  const modeText = p.mode === 'immersive' ? '沉浸覆盖' : '嵌入客户端';
  if (p.phase === 'attached') {
    $('playWait').hidden = true;
    $('playMode').textContent = `运行中 · ${modeText} · 手柄直连`;
    setStatus(p.message || '游戏已在客户端中运行');
  } else if (p.phase === 'searching') {
    $('playWait').hidden = false;
    $('playWaitText').textContent = p.message || '正在把模拟器窗口接入客户端…';
    $('playMode').textContent = modeText;
  } else if (p.phase === 'fallback') {
    toast(p.message || '已改为独立窗口', 'err');
    closePlayStage();
  } else if (p.phase === 'dialog') {
    // 模拟器自己弹了错误框（缺 BIOS / 文件打不开等）：已把它提到最前，这里再提示一次
    toast(p.message || '模拟器弹出了提示窗口，请看画面上的对话框', 'err');
    setStatus(p.message || '模拟器提示', 'error');
  } else if (p.phase === 'detached') {
    closePlayStage();
  }
}

/* ---------------------------------------------------------- 设置 */
/* ---------------------------------------------------------- Switch 性能档位 */
const PRESET_TEXT = { smooth: '流畅优先', balanced: '均衡', quality: '高清优先', custom: '自定义' };

async function loadPerfStatus() {
  try {
    state.perf = await api.perf.status();
  } catch {
    state.perf = { items: [], presets: [] };
  }
  renderPerfGrid();
}

function renderPerfGrid() {
  const el = $('perfGrid');
  if (!el) return;
  const data = state.perf || { items: [] };
  if (!data.items || !data.items.length) {
    el.innerHTML = '<div class="hint">没有找到 Ryujinx 的配置文件。装好 Ryujinx 并在设置里填对模拟器目录后，这里会出现性能档位。</div>';
    return;
  }
  el.innerHTML = data.items.map((it) => {
    if (!it.ok) {
      return `<div class="perf-card"><div class="perf-head"><b>${escapeHtml(it.label)}</b></div>
        <p class="hint">${escapeHtml(it.error || '读取失败')}</p></div>`;
    }
    const c = it.current;
    const tag = (on, yes, no) => `<span class="perf-tag ${on ? 'on' : 'off'}">${on ? yes : no}</span>`;
    return `<div class="perf-card" data-file="${escapeHtml(it.file)}">
      <div class="perf-head">
        <b>${escapeHtml(it.label)}</b>
        <span class="perf-scale">${c.resScale}× 渲染 · ${escapeHtml(c.backend)}</span>
      </div>
      <div class="perf-tags">
        <span class="perf-tag cur">${PRESET_TEXT[it.preset] || it.preset}</span>
        ${tag(!c.fileLog, '日志已关', '日志开启')}
        ${tag(!c.guestLog, 'Guest 日志已关', 'Guest 日志开启')}
        ${tag(!c.console, '控制台已关', '控制台开启')}
        ${tag(c.vsync, '垂直同步开', '垂直同步关')}
      </div>
      <div class="perf-presets">
        ${(data.presets || []).map((p) => `<button class="btn ghost small ${it.preset === p.key ? 'is-active' : ''}"
          data-preset="${p.key}" title="${escapeHtml(p.desc)}">${escapeHtml(p.label)}</button>`).join('')}
        <button class="btn ghost small" data-restore="1" ${it.hasBackup ? '' : 'disabled'}>恢复原配置</button>
      </div>
      <p class="hint">${it.hasBackup ? '原配置已备份为 Config.json.dianyou.bak，可随时还原。' : '第一次修改时会自动备份原配置。'}</p>
    </div>`;
  }).join('');
}

async function applyPerfPreset(file, preset) {
  const r = await api.perf.apply(file, preset);
  if (!r.ok) return toast(r.error || '设置失败', 'err');
  await loadPerfStatus();
  toast(`已切换到「${PRESET_TEXT[preset] || preset}」，重新启动游戏后生效`, 'ok');
}

async function restorePerf(file) {
  const r = await api.perf.restore(file);
  if (!r.ok) return toast(r.error || '还原失败', 'err');
  await loadPerfStatus();
  toast('已还原成原来的 Ryujinx 配置', 'ok');
}

/* 路径归一化：只用于比较和显示，不改动存下来的原始路径 */
function normPath(p) {
  return String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}
function prettyPath(p) {
  return String(p || '').replace(/[\\/]+/g, '\\');
}
/** 某个手动添加的文件夹下面一共挂了多少款本地游戏 */
function countLocalUnder(dir) {
  const root = normPath(dir) + '/';
  return state.games.filter((g) => g.external === 'local' && normPath(g.launchPath || g.path).startsWith(root)).length;
}

function renderSettings() {
  const s = state.settings;

  const covered = state.games.filter((g) => g.coverUrl).length;
  const totalMins = state.games.reduce((sum, g) => sum + (g.playtime || 0), 0);
  $('statGames').textContent = state.games.length || '0';
  $('statPlatforms').textContent = new Set(state.games.map((g) => g.platform)).size || '0';
  $('statCovers').textContent = `${covered} / ${state.games.length}`;
  $('statHours').textContent = totalMins ? `${(totalMins / 60).toFixed(totalMins >= 600 ? 0 : 1)} 小时` : '—';

  $('rootList').innerHTML = (s.gameRoots || []).map((r, i) => `
    <div class="root-item">
      <span class="path">${escapeHtml(r)}</span>
      <button class="rm" data-rm="${i}" title="移除"><svg viewBox="0 0 24 24" style="width:14px;height:14px"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>`).join('') || '<div class="hint">还没有配置游戏目录</div>';

  // 手动添加的本地游戏文件夹（可整组移除，二次确认）
  const localFolders = s.localFolders || [];
  $('localFolderList').innerHTML = localFolders.map((dir, i) => {
    const n = countLocalUnder(dir);
    return `
    <div class="root-item">
      <span class="path">${escapeHtml(prettyPath(dir))}<em class="cnt">${n} 款</em></span>
      <button class="rm" data-rmfolder="${i}" title="移除这个文件夹"><svg viewBox="0 0 24 24" style="width:14px;height:14px"><path d="M4 7h16M10 4h4M7 7l1 13h8l1-13M10.5 11.2v6M13.5 11.2v6"/></svg></button>
    </div>`;
  }).join('') || '<div class="hint">还没有添加本地游戏文件夹，点上面的「添加本地游戏文件夹」挑一个。</div>';

  $('emuRootLabel').textContent = s.emulatorRoot || '未设置模拟器目录';

  const detected = s.detectedEmulators || {};
  const custom = s.emulators || {};
  const keys = [...new Set([...Object.keys(detected), ...Object.keys(custom)])].sort();
  $('emuList').innerHTML = keys.map((k) => {
    const ok = !!(custom[k] || detected[k]);
    const label = (s.emulatorLabels || {})[k] || k;
    return `<div class="emu-item ${ok ? '' : 'miss'}"><i></i>${escapeHtml(label)}</div>`;
  }).join('') || '<div class="hint">未检测到模拟器</div>';

  $('swatches').innerHTML = Object.entries(PALETTES).map(([name, c]) => `
    <button class="swatch ${s.accent === c.a ? 'is-active' : ''}" data-accent="${c.a}" data-name="${name}"
      style="background:linear-gradient(135deg,${c.b},${c.a} 60%,${c.c})"></button>`).join('');

  // 每平台模拟器 / 核心
  const emuKeys = [...new Set([...Object.keys(s.detectedEmulators || {}), ...Object.keys(s.emulators || {})])].sort();
  const coreNames = (s.availableCores || []).map((c) => String(c).split(/[\\/]/).pop().replace(/_libretro\.dll$/i, ''));
  const used = state.platforms.filter((p) => state.games.some((g) => g.platform === p.key));

  $('emuTable').innerHTML = used.map((p) => {
    const curEmu = (s.platformEmulator || {})[p.key] || '';
    const curCore = (s.platformCore || {})[p.key] || '';
    const emuOpts = [`<option value="">自动（${escapeHtml((s.emulatorLabels || {})[p.emulator] || p.emulator)}）</option>`]
      .concat(emuKeys.map((k) => `<option value="${k}" ${curEmu === k ? 'selected' : ''}>${escapeHtml((s.emulatorLabels || {})[k] || k)}</option>`))
      .join('');
    const isRa = curEmu === 'retroarch' || (!curEmu && p.emulator === 'retroarch');
    const coreOpts = ['<option value="">自动核心</option>']
      .concat(coreNames.map((c) => `<option value="${c}" ${curCore === c ? 'selected' : ''}>${escapeHtml(c)}</option>`))
      .join('');
    return `<div class="emu-row" data-platform="${p.key}">
      <span class="pl">${escapeHtml(p.label)}</span>
      <select data-kind="emu">${emuOpts}</select>
      ${isRa ? `<select data-kind="core">${coreOpts}</select>` : '<span></span>'}
    </div>`;
  }).join('');

  $('optFullscreen').checked = !!s.startFullscreen;
  $('optBlur').checked = !!s.backdropBlur;
  $('optSound').checked = !!s.soundEnabled;
  const sfxVol = typeof s.sfxVolume === 'number' ? s.sfxVolume : 100;
  if ($('optSfxVolume')) $('optSfxVolume').value = sfxVol;
  if ($('sfxVolumeValue')) $('sfxVolumeValue').textContent = sfxVol + '%';
  $('optLaunchMode').value = s.launchMode || 'embed';
  const dz = typeof s.gamepadDeadzone === 'number' ? s.gamepadDeadzone : 0.55;
  const optLR = $('optLivingRoom');
  if (optLR) optLR.checked = false;
  $('optDeadzone').value = dz;
  $('deadzoneValue').textContent = Number(dz).toFixed(2);
  $('optGamepadNav').checked = s.gamepadNav !== false;
  if ($('optPadLayout')) $('optPadLayout').value = PAD_LAYOUTS[s.padLayout] ? s.padLayout : 'xbox';
  if ($('optPadConfirm')) $('optPadConfirm').value = s.padConfirm === 'b' ? 'b' : 'a';
  if ($('padTestBox')) renderPadTest();
  if ($('optPadHome')) $('optPadHome').checked = s.padHomeExit !== false;
  if ($('optRumble')) $('optRumble').checked = s.rumbleEnabled !== false;
  if ($('optHanhua')) $('optHanhua').checked = s.hanhua !== false;
  $('optGameHints').checked = s.gameHints !== false;
  $('aboutPaths').textContent = `数据目录：${state.info.dataDir || ''}`;
  if ($('aboutVersion')) $('aboutVersion').textContent = 'v' + (state.info.version || '—');
  renderSourceGrid();
}

/* ---------------------------------------------------------- 平台连接页 */
async function loadSourceStatus(force = false) {
  try {
    const r = await api.sources.status(force);
    state.sourceStatus = r;
    renderSourceGrid();
    return r;
  } catch (err) {
    const el = $('sourceGrid');
    if (el) el.innerHTML = `<div class="hint">读取平台状态失败：${escapeHtml(err.message)}</div>`;
    return null;
  }
}

function renderSourceGrid() {
  const el = $('sourceGrid');
  if (!el) return;
  const st = state.sourceStatus;
  if (!st || !st.list) { el.innerHTML = '<div class="hint">正在检测本机平台…</div>'; return; }
  const cfg = state.settings.sources || {};
  const cards = Object.values(st.list).filter((x) => x.key !== 'custom').map((x) => {
    const c = cfg[x.key] || {};
    const glyph = (state.platformMap.get(String(x.platform).toLowerCase()) || {}).glyph || x.label.slice(0, 3);
    return `<div class="src-card ${x.enabled ? '' : 'is-off'}" data-source="${escapeHtml(x.key)}">
      <div class="src-head">
        <span class="src-glyph" style="--src-color:${escapeHtml(x.color || '#e8c37a')}">${escapeHtml(glyph)}</span>
        <div class="src-name"><b>${escapeHtml(x.label)}</b><span>${escapeHtml(x.capability || '')}</span></div>
        <label class="switch"><input type="checkbox" data-src-toggle="${escapeHtml(x.key)}" ${x.enabled ? 'checked' : ''} /><i></i></label>
      </div>
      <div class="src-counts"><b>${x.total}</b> 个游戏 · 已安装 ${x.installed} · 未安装 ${x.notInstalled}</div>
      <p class="hint">${escapeHtml(x.note || x.hint || '')}</p>
      ${x.credentials
        ? (c.apiKey && c.steamId
            ? `<div class="src-bind is-on">✓ 已绑定账号 · SteamID ${escapeHtml(String(c.steamId).slice(-4))} · 每次启动自动同步</div>`
            : '<div class="src-bind">未绑定账号：现在只识别本机已安装的游戏。填下面的 API Key 与 SteamID，可把库里没装的游戏也收进来</div>')
        : '<div class="src-bind is-auto">已安装就自动识别，不需要绑定账号</div>'}
      ${x.credentials ? `<div class="src-creds">
        <label>官方 API Key<input type="password" data-src-field="apiKey" value="${escapeHtml(c.apiKey || '')}" placeholder="steamcommunity.com/dev/apikey 免费申请" /></label>
        <label>SteamID64<input type="text" data-src-field="steamId" value="${escapeHtml(c.steamId || '')}" placeholder="17 位数字" /></label>
        <button class="btn ghost small" data-src-save="${escapeHtml(x.key)}">绑定并同步</button>
        <span class="hint" style="margin:0">仅保存在本机，用于调用 Steam 官方接口；不读取账号密码</span>
        ${c.lastError ? `<span class="hint src-error" style="margin:0">${escapeHtml(c.lastError)}</span>` : ''}
      </div>` : ''}
    </div>`;
  }).join('');
  el.innerHTML = cards + `<div class="src-card src-custom" data-source="custom">
      <div class="src-head">
        <span class="src-glyph" style="--src-color:#8fbf7f">清单</span>
        <div class="src-name"><b>自定义清单</b><span>已安装 + 未安装</span></div>
      </div>
      <div class="src-counts"><b>${st.customCount || 0}</b> 个条目</div>
      <p class="hint">${escapeHtml((st.list.custom && st.list.custom.note) || '')}</p>
    </div>`;
}

async function syncSources() {
  const hint = $('sourceSyncHint');
  if (hint) hint.textContent = '正在同步平台来源…';
  const r = await api.sources.sync();
  await loadSourceStatus(true);
  if (hint) {
    hint.textContent = `同步完成：统一库共 ${r.total} 个游戏` +
      (r.cloudCount ? `；Steam 官方库 ${r.cloudCount} 个（含未安装）` : '') +
      (r.cloudError ? `；${r.cloudError}` : '');
  }
  toast(`已同步 ${r.total} 个游戏`, 'ok');
}

/* ---------------------------------------------------------- 官方游戏目录 */
async function loadCatalogStatus() {
  try {
    const r = await api.catalog.status();
    state.catalogStatus = r;
    renderCatalogCard();
  } catch (err) {
    const el = $('catalogCounts');
    if (el) el.textContent = '读取目录状态失败：' + err.message;
  }
}

function renderCatalogCard() {
  const st = state.catalogStatus;
  if (!st) return;
  const card = $('catalogCard');
  if (card) card.classList.toggle('is-off', !st.enabled);
  const toggle = $('catalogToggle');
  if (toggle) toggle.checked = !!st.enabled;
  const counts = $('catalogCounts');
  if (counts) {
    counts.innerHTML = `<b>${st.steamCount}</b> 款 PC · <b>${st.switchCount}</b> 款 Switch · 共 <b>${st.total}</b> 条 · 官方封面 ${st.coverCount} 张`;
  }
  const hint = $('catalogHint');
  if (hint && !hint.dataset.busy) {
    hint.textContent = st.offline
      ? '当前为离线目录（联网后点「刷新官方目录与封面」可获取最新官方商店列表）'
      : (st.fetchedAt ? `上次更新：${fmtDate(st.fetchedAt)}` : '');
  }
}

async function refreshCatalog() {
  const btn = $('catalogRefresh');
  const hint = $('catalogHint');
  if (btn) btn.disabled = true;
  if (hint) { hint.dataset.busy = '1'; hint.textContent = '正在读取 Steam 官方商店目录…'; }
  try {
    const r = await api.catalog.refresh();
    if (!r.ok) {
      if (hint) hint.textContent = r.error || '刷新失败';
      toast(r.error || '刷新失败', 'err');
      return;
    }
    state.catalogStatus = r;
    renderCatalogCard();
    if (hint) hint.textContent = `已更新：新增 ${r.added} 张官方封面，统一库共 ${r.libraryTotal} 个游戏`;
    toast(`官方目录已更新：${r.total} 条`, 'ok');
  } finally {
    if (btn) btn.disabled = false;
    if (hint) delete hint.dataset.busy;
  }
}

function activateSettingsTab(tab) {
  if (typeof tab !== 'string' || !tab) return;
  document.querySelectorAll('.set-tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tab));
  document.querySelectorAll('.set-pane').forEach((p) => p.classList.toggle('is-active', p.dataset.pane === tab));
}

function openSettings(tab) {
  $('settingsOverlay').hidden = false;
  state.focusEl = null;
  renderSettings();
  activateSettingsTab(tab || 'library');
  loadSourceStatus();
  loadCatalogStatus();
  loadPerfStatus();
  setTimeout(() => focusEl(document.querySelector('.set-tab.is-active') || document.querySelector('.set-tab')), 120);
  sfx.click();
  renderPadHints();
}

function closeSettings() {
  // 关设置时一定要退出按键测试，否则手柄导航会一直处于停用状态
  if (state.padTest) togglePadTest(false);
  $('settingsOverlay').hidden = true;
  renderPadHints();
}

function hexToRgbTriplet(hex) {
  const h = String(hex || '').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return '232, 195, 122';
  const n = parseInt(full, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

function applyAccent(hex) {
  const found = Object.values(PALETTES).find((c) => c.a === hex);
  const pal = found || { a: hex, b: hex, c: hex };
  const root = document.documentElement.style;
  root.setProperty('--gold', pal.a);
  root.setProperty('--gold-2', pal.b);
  root.setProperty('--gold-3', pal.c);
  root.setProperty('--gold-soft', hexA(pal.a, 0.14));
  root.setProperty('--gold-rgb', hexToRgbTriplet(pal.a));
}

async function saveSettings(patch) {
  const r = await api.settings.save(patch);
  if (r.ok) {
    state.settings = Object.assign(state.settings, r.settings);
    if (patch.accent) applyAccent(patch.accent);
    document.body.classList.toggle('reduce-blur', state.settings.backdropBlur === false);
  }
}

/* ---------------------------------------------------------- 显示模式 */
// 客厅模式已取消：电脑与电视统一用同一套大屏布局，不再切 zoom / 隐藏状态栏
function applyLivingRoom() {
  state.livingRoom = false;
  document.body.classList.remove('is-living-room');
  document.body.classList.remove('is-fullscreen');
}

async function toggleLivingRoom() {
  toast('已统一为大屏布局，电脑和电视显示一致', 'ok');
}

function cycleTab(dir) {
  const inSettings = !$('settingsOverlay').hidden;
  if (inSettings) {
    const list = [...document.querySelectorAll('.set-tab')].filter((el) => el.offsetParent !== null);
    if (!list.length) return;
    const cur = list.findIndex((el) => el.classList.contains('is-active') || el === state.focusEl);
    const next = list[(cur + dir + list.length) % list.length];
    if (next) { next.click(); focusEl(next); sfx.click(); }
    return;
  }
  // 手柄 LB/RB：三行标签合成一条可循环序列，按一下即时切换。
  //   1) 顶部主标签  .tabs .tab          首页/全部游戏/最近/收藏
  //   2) 顶部平台栏  #pbTrack .pb-item   全部平台/全部游戏/Switch/各平台分组
  //   3) 大厅筛选栏  #hallTabs .hall-tab 本地游戏/收藏/最近启动
  // 每项是 {el, key}，key 用于 click 触发 renderAll 重建 DOM 后重新定位焦点。
  const buildList = () => {
    const groups = [
      ['tab', '.tabs .tab'],
      ['pb', '#pbTrack .pb-item'],
      ['hall', '#hallTabs .hall-tab']
    ];
    const out = [];
    for (const [prefix, sel] of groups) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.offsetParent === null) continue;   // 隐藏的（如首页里的大厅栏）跳过
        const id = el.dataset.view || el.dataset.platform || el.dataset.act || '';
        out.push({ el, key: `${prefix}:${id}` });
      }
    }
    return out;
  };
  const list = buildList();
  if (!list.length) return;
  // 关键：只按「当前真实焦点」定位，绝不用 is-active 兜底。
  // 顶部主标签的「全部游戏」(.tab[data-view=all]) 与平台栏的「全部游戏」(.pb-item[data-platform=all])
  // 会同时带 is-active，若用 is-active 兜底，焦点明明在下边平台栏，findIndex 却命中靠前的顶部 tab，
  // 于是按一下 LB/RB 就“跳回最上边”。焦点不在本序列内时，直接从头/尾开始即可。
  const cur = state.focusEl ? list.findIndex((it) => it.el === state.focusEl) : -1;
  let nextIdx;
  if (cur < 0) nextIdx = dir > 0 ? 0 : list.length - 1;
  else nextIdx = (cur + dir + list.length) % list.length;
  const target = list[nextIdx];
  if (!target) return;
  const key = target.key;
  // 一键切换：所有标签统一 click（平台分类不再只聚焦不切换）。
  // click 会同步触发 renderAll 重建这三行的 innerHTML，旧元素引用失效，
  // 因此下一帧用 key 在新 DOM 里找回同一项并重新聚焦。
  target.el.click();
  requestAnimationFrame(() => {
    const fresh = buildList().find((it) => it.key === key);
    if (fresh) focusEl(fresh.el);
  });
  sfx.click();
}

function scrollPage(sign, amount = 420) {
  const inSettings = !$('settingsOverlay').hidden;
  const el = (inSettings ? document.querySelector('.settings-body') : $('stage')) || document.scrollingElement;
  if (el && el.scrollBy) el.scrollBy({ top: sign * amount, behavior: 'smooth' });
  else if (window.scrollBy) window.scrollBy({ top: sign * amount, behavior: 'smooth' });
}

/* ---------------------------------------------------------- 全量渲染 */
function renderAll() {
  renderRail();
  const isHome = state.view === 'home';
  const isPlatforms = state.view === 'platforms';
  const useHall = !isHome && !isPlatforms && state.libraryLayout !== 'grid';
  $('hero').hidden = true;   // v1.8：旧整幅 banner 由三列面板取代，仅保留其背景逻辑
  $('home').hidden = !isHome;
  $('content').hidden = isHome;
  $('platformPage').hidden = !isPlatforms;
  $('contentHead').hidden = useHall;
  $('hall').hidden = !useHall;
  $('grid').hidden = isPlatforms || useHall;
  $('empty').hidden = true;
  if (isHome) renderHome();
  else if (isPlatforms) renderPlatformPage();
  else if (useHall) renderHall();
  else renderGrid();
  syncTabs();

  if (state.pendingFocus) {
    const el = document.querySelector(state.pendingFocus);
    if (el) { focusEl(el); state.pendingFocus = null; }
  }
  renderPadHints();
}

function syncTabs() {
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('is-active', state.view === t.dataset.view);
  });
}

function switchView(view, platform = 'all', focusSelector) {
  state.view = view;
  state.platform = platform;
  state.focusedId = null;
  state.focusEl = null;
  // 手柄/鼠标点分类按钮切视图时，焦点应落回重建后的那个按钮本体，
  // 而不是跳到内容区卡片——否则下一次按方向键会从卡片位置起算，跳回顶部标签行。
  state.pendingFocus = focusSelector || (view === 'home' ? '.hg-play'
    : view === 'platforms' ? '.pf-card'
      : (state.libraryLayout === 'grid' ? '.card' : '.hall-actions .btn'));
  state.scrollToFocus = false;
  const stage = $('stage');
  if (stage) stage.scrollTop = 0;
  renderAll();
  sfx.click();
}

/* ---------------------------------------------------------- Toast */
/* ---------------------------------------------------------- 二次确认 */
let confirmState = null;

/**
 * 弹出二次确认框。返回 Promise<{ ok: boolean, checked: boolean }>。
 * checked 表示用户是否勾选了「以后也不再出现」这类附加选项。
 */
function confirmAction(opts = {}) {
  const ov = $('confirmOverlay');
  if (!ov) return Promise.resolve({ ok: window.confirm(opts.title || '确认操作'), checked: false });
  // 万一上一个还没关，先按取消处理，避免 Promise 悬挂
  if (confirmState) finishConfirm(false);

  $('confirmTitle').textContent = opts.title || '请确认';
  $('confirmText').textContent = opts.text || '';
  const detail = $('confirmDetail');
  detail.textContent = opts.detail || '';
  detail.hidden = !opts.detail;

  const checkWrap = $('confirmCheckWrap');
  if (opts.checkText) {
    $('confirmCheckText').textContent = opts.checkText;
    $('confirmCheck').checked = opts.checkDefault !== false;
    checkWrap.hidden = false;
  } else {
    checkWrap.hidden = true;
    $('confirmCheck').checked = false;
  }

  const hint = $('confirmHint');
  hint.textContent = opts.hint || '';
  hint.hidden = !opts.hint;

  $('confirmOk').textContent = opts.okText || '确定';
  $('confirmOk').className = 'btn ' + (opts.danger === false ? 'primary' : 'danger');

  ov.hidden = false;
  state.focusEl = null;
  // 手柄进来时默认停在「取消」，误按 A 也不会执行删除
  focusEl($('confirmCancel'));
  return new Promise((resolve) => {
    confirmState = { resolve };
    // 默认落在「取消」上，避免一个回车就把游戏删了
    setTimeout(() => { try { $('confirmCancel').focus(); } catch { /* ignore */ } }, 40);
  });
}

function finishConfirm(ok) {
  if (!confirmState) return;
  const { resolve } = confirmState;
  confirmState = null;
  const checked = !$('confirmCheckWrap').hidden && $('confirmCheck').checked;
  $('confirmOverlay').hidden = true;
  resolve({ ok: !!ok, checked });
}

/** 删除手动添加的游戏：先二次确认，再从游戏库移除（磁盘文件不动） */
async function removeGame(id) {
  const g = state.games.find((x) => x.id === id);
  if (!g) return false;
  if (g.external !== 'local' && g.external !== 'extra') {
    toast('这类条目来自平台目录，不能删除', 'err');
    return false;
  }
  const isLocal = g.external === 'local';
  const res = await confirmAction({
    title: '删除这个游戏？',
    text: `「${g.title}」会从游戏库里删掉，首页和大厅都不再显示。`,
    detail: g.launchPath || g.path || '',
    checkText: isLocal ? '重新扫描这个文件夹时，也不要再加回来' : '同时从快捷方式导入列表里移除',
    checkDefault: true,
    okText: '删除',
    hint: '只删除游戏库里的条目，磁盘上的游戏文件不会被动；以后想恢复可以重新添加文件夹。'
  });
  if (!res.ok) return false;

  const r = await api.game.remove(id, { remember: res.checked });
  if (!r || !r.ok) { toast((r && r.error) || '删除失败', 'err'); return false; }
  if (state.detailId === id) closeDetail();
  toast('已从游戏库删除', 'ok');
  if (!$('settingsOverlay').hidden) renderSettings();
  return true;
}

function toast(msg, kind = '', ms = 2600) {
  const wrap = $('toastWrap');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 320);
  }, ms);
}

/* ---------------------------------------------------------- 状态栏 */
function setStatus(text, kind = '') {
  $('statusText').textContent = text;
  $('statusDot').className = 'dot ' + kind;
}

/* ---------------------------------------------------------- 事件绑定 */
function bindUi() {
  // 封面加载失败时移除坏图，露出底下的程序化封面（不用内联 onerror，避免被 CSP 拦截）
  document.addEventListener('error', (e) => {
    const t = e.target;
    if (t && t.tagName === 'IMG' && t.classList.contains('cover-img')) t.remove();
  }, true);

  // 侧栏
  $('platformBar').addEventListener('click', (e) => {
    const btn = e.target.closest('.pb-item');
    if (!btn) return;
    if (btn.dataset.act === 'quick') { openQuickMenu('quick'); sfx.click(); return; }
    if (btn.dataset.act === 'other') { openQuickMenu('other'); sfx.click(); return; }
    if (btn.dataset.act === 'openSources') { openSettings('sources'); sfx.click(); return; }
    if (btn.dataset.act === 'syncSources') { syncSources(); sfx.click(); return; }
    if (btn.dataset.act === 'rescan') { doScan(); sfx.click(); return; }
    if (btn.dataset.view) {
      switchView(btn.dataset.view, 'all', `.pb-item[data-view="${btn.dataset.view}"]`);
      return;
    }
    const key = btn.dataset.platform;
    switchView(key === 'all' ? 'all' : 'platform', key, `.pb-item[data-platform="${key}"]`);
  });

  // 顶部「快捷 / 其他」浮层菜单
  const qmList = $('qmList');
  if (qmList) {
    qmList.addEventListener('click', (e) => {
      const item = e.target.closest('.qm-item');
      if (!item) return;
      closeQuickMenu();
      handleHomeAction(item.dataset.act, item.dataset);
    });
  }
  const qmCloseBtn = $('qmClose');
  if (qmCloseBtn) qmCloseBtn.addEventListener('click', closeQuickMenu);
  document.addEventListener('click', (e) => {
    const m = $('quickMenu');
    if (!m || m.hidden) return;
    if (e.target.closest('#quickMenu')) return;
    if (e.target.closest('[data-act="quick"]') || e.target.closest('[data-act="other"]')) return;
    closeQuickMenu();
  });

  // 首页：三列面板动作 / 缩略图 / 卡片 / 平台入口 / 查看全部
  $('home').addEventListener('click', (e) => {
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) { handleHomeAction(actBtn.dataset.act, actBtn.dataset); return; }
    const thumb = e.target.closest('.hg-thumb[data-game]');
    if (thumb) { openDetail(thumb.dataset.game); sfx.click(); return; }
    const pt = e.target.closest('.pt-pill') || e.target.closest('.pt-card');
    if (pt) { switchView('platform', pt.dataset.platform); return; }
    const go = e.target.closest('[data-goto]');
    if (go) { switchView(go.dataset.goto, 'all'); return; }
    const card = e.target.closest('.card');
    if (!card) return;
    const id = card.dataset.id;
    if (e.target.closest('.card-del')) { e.stopPropagation(); removeGame(id); return; }
    if (e.target.closest('.card-fav')) { toggleFavorite(id); return; }
    openDetail(id);
  });

  const shelfTrackEl = $('shelfTrack');
  if (shelfTrackEl) {
    shelfTrackEl.addEventListener('mouseover', (e) => {
      const card = e.target.closest('.shelf-card');
      if (!card || !card.dataset.game) return;
      const g = state.games.find((x) => x.id === card.dataset.game);
      if (g) applyShelfBackdrop(g);
    });
  }

  $('home').addEventListener('mouseover', (e) => {
    const card = e.target.closest('.card');
    if (card && card.dataset.id) {
      const hovered = state.games.find((x) => x.id === card.dataset.id);
      if (hovered) applyShelfBackdrop(hovered);
    }
    // 不在这里抢手柄焦点：鼠标悬停只换主视觉背景，
    // 焦点始终由手柄/方向键的 focusEl 管理（见 2672/2738 的同类修复）。
  });

  $('btnReshuffle').addEventListener('click', reshuffleRecommend);
  $('heroShuffle').addEventListener('click', shuffleFeature);

  // 网格点击
  $('platformPage').addEventListener('click', (e) => {
    const card = e.target.closest('.pf-card');
    if (card) switchView('platform', card.dataset.platform);
  });

  $('grid').addEventListener('click', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    const id = card.dataset.id;
    if (e.target.closest('.card-del')) { e.stopPropagation(); removeGame(id); return; }
    if (e.target.closest('.card-fav')) { toggleFavorite(id); return; }
    openDetail(id);
  });

  // 网格悬停：只更新主视觉背景，不抢手柄焦点。
  // 旧版在这里把 state.focusEl 设成卡片并清掉 .is-focus，导致鼠标点分类后
  // 手柄焦点被悬停抢走、方向键从卡片位置起算跳回顶部标签行。
  $('grid').addEventListener('mouseover', (e) => {
    const card = e.target.closest('.card');
    if (card && card.dataset.id !== state.focusedId) {
      applyShelfBackdrop(state.games.find((x) => x.id === card.dataset.id) || {});
    }
  });

  // 游戏大厅：平台标签
  $('hallTabs').addEventListener('click', (e) => {
    const t = e.target.closest('.hall-tab');
    if (!t) return;
    switchView(t.dataset.view, t.dataset.platform || 'all');
  });

  // 游戏大厅：主视觉操作
  $('hallPlay').addEventListener('click', () => {
    if (state.hallFeatureId) launchGame(state.hallFeatureId);
  });
  $('hallDetail').addEventListener('click', () => {
    if (state.hallFeatureId) openDetail(state.hallFeatureId);
  });
  $('hallFav').addEventListener('click', () => {
    if (state.hallFeatureId) toggleFavorite(state.hallFeatureId);
  });
  $('hallShuffle').addEventListener('click', () => {
    const list = visibleGames();
    if (!list.length) return;
    const next = list[Math.floor(Math.random() * list.length)];
    setHallFeature(next);
    setFocus(next.id);
    sfx.click();
  });
  $('hallLayout').addEventListener('click', () => {
    state.libraryLayout = state.libraryLayout === 'grid' ? 'hall' : 'grid';
    saveSettings({ libraryLayout: state.libraryLayout });
    renderAll();
    toast(state.libraryLayout === 'grid' ? '已切换到网格封面墙' : '已切换到展厅视图', 'ok');
  });
  $('hallMore').addEventListener('click', () => {
    state.libraryLayout = 'grid';
    saveSettings({ libraryLayout: 'grid' });
    renderAll();
    toast('已展开全部游戏', 'ok');
  });

  // 游戏大厅：排序
  $('hallSorter').addEventListener('click', (e) => {
    const btn = e.target.closest('.hall-sort');
    if (!btn) return;
    state.sort = btn.dataset.sort;
    document.querySelectorAll('.hall-sort').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderHall();
  });

  // 游戏大厅：卡片点击 / 悬停
  $('hallRow').addEventListener('click', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    const id = card.dataset.id;
    if (e.target.closest('.card-del')) { e.stopPropagation(); removeGame(id); return; }
    if (e.target.closest('.card-fav')) { toggleFavorite(id); return; }
    openDetail(id);
  });
  $('hallRow').addEventListener('mouseover', (e) => {
    const card = e.target.closest('.card');
    if (card && card.dataset.id !== state.focusedId) {
      applyShelfBackdrop(state.games.find((x) => x.id === card.dataset.id) || {});
    }
  });

  // 标签页
  $('tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    switchView(tab.dataset.view, 'all');
  });

  // 排序
  $('sorter').addEventListener('click', (e) => {
    const btn = e.target.closest('.sort-btn');
    if (!btn) return;
    state.sort = btn.dataset.sort;
    document.querySelectorAll('.sort-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderGrid();
  });

  // 搜索
  $('searchInput').addEventListener('input', (e) => {
    state.query = e.target.value.trim();
    state.focusedId = null;
    if (state.query && state.view === 'home') {
      state.view = 'all';
      state.platform = 'all';
      $('hero').hidden = true;
      $('home').hidden = true;
      $('content').hidden = false;
      syncTabs();
    }
    if (!state.query && state.view === 'all') {
      // 清空关键词后回到首页
      switchView('home', 'all');
      return;
    }
    renderGrid();
  });
  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.target.value = ''; state.query = ''; e.target.blur();
      switchView('home', 'all');
    }
    if (e.key === 'Enter') {
      e.target.blur();
      const list = visibleGames();
      if (list[0]) setFocus(list[0].id);
    }
  });

  // 窗口按钮
  document.querySelectorAll('.win-btn').forEach((b) => {
    b.addEventListener('click', () => api.window.action(b.dataset.wa));
  });
  $('btnSettings').addEventListener('click', () => openSettings());
  $('settingsClose').addEventListener('click', closeSettings);
  $('detailClose').addEventListener('click', closeDetail);

  // 重命名弹层
  $('renameCancel').addEventListener('click', closeRename);
  $('renameOk').addEventListener('click', saveRename);
  if ($('appidCancel')) $('appidCancel').addEventListener('click', closeAppidDialog);
  if ($('appidOk')) $('appidOk').addEventListener('click', submitAppid);
  if ($('appidOverlay')) {
    $('appidOverlay').addEventListener('click', (e) => { if (e.target.id === 'appidOverlay') closeAppidDialog(); });
  }
  if ($('appidInput')) {
    $('appidInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitAppid(); }
    });
  }
  $('renameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveRename(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRename(); }
  });
  // 批量改名弹层
  $('bulkClose').addEventListener('click', closeBulkRename);
  $('bulkCancel').addEventListener('click', closeBulkRename);
  $('bulkSave').addEventListener('click', saveBulkRename);
  $('bulkFilter').addEventListener('input', renderBulkList);
  $('bulkNoCover').addEventListener('change', renderBulkList);
  $('bulkList').addEventListener('input', onBulkInput);
  $('bulkOverlay').addEventListener('click', (e) => { if (e.target.id === 'bulkOverlay') closeBulkRename(); });

  $('confirmOk').addEventListener('click', () => finishConfirm(true));
  $('confirmCancel').addEventListener('click', () => finishConfirm(false));
  $('confirmOverlay').addEventListener('click', (e) => { if (e.target === $('confirmOverlay')) finishConfirm(false); });
  $('detailOverlay').addEventListener('click', (e) => { if (e.target.id === 'detailOverlay') closeDetail(); });
  $('settingsOverlay').addEventListener('click', (e) => { if (e.target.id === 'settingsOverlay') closeSettings(); });

  // 扫描
  const doScan = async () => {
    if (state.busy) return;
    setStatus('正在扫描游戏目录…', 'busy');
    const r = await api.library.scan();
    if (!r.ok) { setStatus('扫描失败：' + r.error, 'error'); toast('扫描失败：' + r.error, 'err'); }
  };
  const btnScanEl = $('btnScan');
  if (btnScanEl) btnScanEl.addEventListener('click', doScan);
  $('homeScan').addEventListener('click', doScan);
  $('emptyScan').addEventListener('click', doScan);
  $('rescanBtn').addEventListener('click', doScan);

  // 设置内交互
  $('settingsTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.set-tab');
    if (!tab) return;
    activateSettingsTab(tab.dataset.tab);
    sfx.click();
  });

  $('emuTable').addEventListener('change', async (e) => {
    const sel = e.target.closest('select');
    if (!sel) return;
    const row = sel.closest('.emu-row');
    const key = row.dataset.platform;
    if (sel.dataset.kind === 'emu') {
      const map = Object.assign({}, state.settings.platformEmulator || {});
      if (sel.value) map[key] = sel.value; else delete map[key];
      await saveSettings({ platformEmulator: map });
      renderSettings();
    } else {
      const map = Object.assign({}, state.settings.platformCore || {});
      if (sel.value) map[key] = sel.value; else delete map[key];
      await saveSettings({ platformCore: map });
    }
  });

  $('openDataDir').addEventListener('click', async () => {
    const r = await api.app.openPath('data');
    if (!r.ok) toast('目录还不存在', 'err');
  });
  $('openGameDir').addEventListener('click', async () => {
    const r = await api.app.openPath('game');
    if (!r.ok) toast('还没有配置游戏目录', 'err');
  });

  $('addRoot').addEventListener('click', async () => {
    const dir = await api.dialog.pickFolder();
    if (!dir) return;
    const roots = [...(state.settings.gameRoots || []), dir];
    await saveSettings({ gameRoots: roots });
    renderSettings();
    toast('已添加目录，记得重新扫描', 'ok');
  });

  $('rootList').addEventListener('click', async (e) => {
    const btn = e.target.closest('.rm');
    if (!btn) return;
    const i = Number(btn.dataset.rm);
    const roots = (state.settings.gameRoots || []).filter((_, idx) => idx !== i);
    const res = await confirmAction({
      title: '移除这个游戏目录？',
      text: `「${(state.settings.gameRoots || [])[i] || ''}」里的游戏会从游戏库移除。`,
      detail: (state.settings.gameRoots || [])[i] || '',
      okText: '移除',
      hint: '只从游戏库移除，磁盘上的文件不会被动。'
    });
    if (!res.ok) return;
    await saveSettings({ gameRoots: roots });
    renderSettings();
  });

  // 已添加的本地游戏文件夹：整组移除（二次确认）
  $('localFolderList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-rmfolder]');
    if (!btn) return;
    const list = state.settings.localFolders || [];
    const dir = list[Number(btn.dataset.rmfolder)];
    if (!dir) return;
    const n = countLocalUnder(dir);
    const res = await confirmAction({
      title: '移除这个游戏文件夹？',
      text: n ? `「${prettyPath(dir)}」里的 ${n} 款游戏会从游戏库删除。` : `「${prettyPath(dir)}」会从已添加列表里移除。`,
      detail: prettyPath(dir),
      okText: '移除',
      hint: '只从游戏库移除，磁盘上的游戏文件不会被动；以后还能重新添加这个文件夹。'
    });
    if (!res.ok) return;
    const r = await api.imports.removeFolder(dir);
    if (!r || !r.ok) { toast('移除失败', 'err'); return; }
    const lib = await api.library.get();
    state.games = lib.games;
    state.settings.localFolders = list.filter((x) => x !== dir);
    renderAll();
    renderSettings();
    toast('已移除该文件夹', 'ok');
  });

  $('importSteam').addEventListener('click', async () => {
    $('importHint').textContent = '正在读取 Steam 库…';
    const r = await api.imports.steam();
    const info = await api.imports.info();
    $('importHint').textContent = info.steamRoot
      ? `已从 ${info.steamRoot} 读取到 ${info.steamCount} 个游戏（只读，不改动 Steam）`
      : '没有找到 Steam 安装目录';
    toast(r.ok ? '已导入 Steam 库' : '导入失败', r.ok ? 'ok' : 'err');
  });

  $('importFolder').addEventListener('click', () => addLocalFolder({ fromSettings: true }));
  $('importFile').addEventListener('click', () => addLocalExe({ fromSettings: true }));

  $('importShortcut').addEventListener('click', async () => {
    const r = await api.imports.shortcuts();
    if (!r.ok) return;
    const info = await api.imports.info();
    $('importHint').textContent = `已添加 ${info.extraCount} 个快捷方式`;
    toast(`已导入 ${r.added} 个游戏`, 'ok');
  });

  $('coverBtn').addEventListener('click', async () => {
    // 进度与结果由 covers.onProgress 统一更新到 #coverProgress（含进度条 + 结果反馈）。
    // 这里只做启动提示，不再改 coverHint 的静态说明文案。
    const box = $('coverProgress');
    if (box) {
      box.hidden = false;
      const label = $('coverProgLabel'), count = $('coverProgCount'), bar = $('coverProgBar');
      if (label) label.textContent = '正在准备补齐封面…';
      if (count) count.textContent = '0/0';
      if (bar) bar.style.width = '0%';
    }
    await api.covers.fetch();
  });

  $('perfGrid').addEventListener('click', (e) => {
    const card = e.target.closest('.perf-card');
    if (!card) return;
    const file = card.dataset.file;
    if (!file) return;
    const restoreBtn = e.target.closest('[data-restore]');
    if (restoreBtn) { sfx.click(); restorePerf(file); return; }
    const presetBtn = e.target.closest('[data-preset]');
    if (presetBtn) { sfx.click(); applyPerfPreset(file, presetBtn.dataset.preset); }
  });

  if ($('pickEmuRoot')) $('pickEmuRoot').addEventListener('click', async () => {
    const dir = await api.dialog.pickFolder();
    if (!dir) return;
    await saveSettings({ emulatorRoot: dir });
    const r = await api.emulators.refresh();
    state.settings.detectedEmulators = r.detected;
    state.settings.availableCores = r.cores;
    state.settings.emulatorLabels = r.labels;
    if (r.root) state.settings.emulatorRoot = r.root;
    renderSettings();
    const n = Object.keys(r.detected || {}).length;
    toast(n ? `已检测到 ${n} 个模拟器` : '这个目录里没找到模拟器，换个目录试试', n ? 'ok' : 'err');
  });

  $('refreshEmu').addEventListener('click', async () => {
    const r = await api.emulators.refresh();
    state.settings.detectedEmulators = r.detected;
    state.settings.availableCores = r.cores;
    state.settings.emulatorLabels = r.labels;
    if (r.root) state.settings.emulatorRoot = r.root;
    renderSettings();
    loadPerfStatus();
    const n = Object.keys(r.detected || {}).length;
    toast(n ? `已检测到 ${n} 个模拟器${r.root ? '（' + r.root + '）' : ''}` : '没找到模拟器，请检查模拟器目录', n ? 'ok' : 'err');
  });

  $('swatches').addEventListener('click', (e) => {
    const b = e.target.closest('.swatch');
    if (!b) return;
    saveSettings({ accent: b.dataset.accent });
    renderSettings();
  });

  $('optFullscreen').addEventListener('change', (e) => saveSettings({ startFullscreen: e.target.checked }));
  $('optBlur').addEventListener('change', (e) => saveSettings({ backdropBlur: e.target.checked }));
  $('optSound').addEventListener('change', (e) => saveSettings({ soundEnabled: e.target.checked }));
  if ($('optSfxVolume')) {
    $('optSfxVolume').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('sfxVolumeValue').textContent = v + '%';
      state.settings.sfxVolume = v;
    });
    $('optSfxVolume').addEventListener('change', (e) => {
      saveSettings({ sfxVolume: Number(e.target.value) });
      sfx.click(); // 试听当前音量
    });
  }
  $('optLaunchMode').addEventListener('change', (e) => {
    saveSettings({ launchMode: e.target.value });
    toast(e.target.value === 'window' ? '已改为独立窗口启动' : '下次启动游戏生效', 'ok');
  });

  const optLR2 = $('optLivingRoom');
  if (optLR2) optLR2.addEventListener('change', (e) => toggleLivingRoom(e.target.checked));
  $('optDeadzone').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('deadzoneValue').textContent = v.toFixed(2);
    state.settings.gamepadDeadzone = v;
  });
  $('optDeadzone').addEventListener('change', (e) => saveSettings({ gamepadDeadzone: Number(e.target.value) }));
  $('optGamepadNav').addEventListener('change', (e) => {
    state.gamepadNav = e.target.checked;
    saveSettings({ gamepadNav: e.target.checked });
    toast(e.target.checked ? '手柄导航已开启（游戏中仍交给模拟器）' : '手柄导航已关闭，手柄完全交给模拟器', 'ok');
  });
  if ($('optPadLayout')) {
    $('optPadLayout').addEventListener('change', (e) => {
      const v = PAD_LAYOUTS[e.target.value] ? e.target.value : 'xbox';
      state.settings.padLayout = v;
      saveSettings({ padLayout: v });
      renderPadTest();
      renderPadHints();
      const map = padMap();
      toast(`按键已按新布局生效：${map.labels.confirm} 确认 · ${map.labels.cancel} 返回 · ${map.labels.home} 回主页面`, 'ok');
    });
  }
  if ($('optPadConfirm')) {
    $('optPadConfirm').addEventListener('change', (e) => {
      const v = e.target.value === 'b' ? 'b' : 'a';
      state.settings.padConfirm = v;
      saveSettings({ padConfirm: v });
      renderPadTest();
      renderPadHints();
      const map = padMap();
      toast(`${map.labels.confirm} 确认、${map.labels.cancel} 返回`, 'ok');
    });
  }
  if ($('btnPadTest')) $('btnPadTest').addEventListener('click', () => togglePadTest());
  $('optGameHints').addEventListener('change', (e) => {
    state.gameHints = e.target.checked;
    saveSettings({ gameHints: e.target.checked });
  });
  if ($('optRumble')) {
    $('optRumble').addEventListener('change', (e) => {
      state.settings.rumbleEnabled = e.target.checked;
      saveSettings({ rumbleEnabled: e.target.checked });
      if (e.target.checked) rumble('click');
      toast(e.target.checked ? '手柄震动已开启' : '手柄震动已关闭', 'ok');
    });
  }
  if ($('optHanhua')) {
    $('optHanhua').addEventListener('change', (e) => {
      saveSettings({ hanhua: e.target.checked });
      toast(e.target.checked ? '已开启自动汉化，重新扫描后生效' : '已关闭自动汉化', 'ok');
    });
  }
  if ($('btnHanhua')) {
    $('btnHanhua').addEventListener('click', async () => {
      const btn = $('btnHanhua');
      btn.disabled = true;
      btn.textContent = '正在汉化…';
      let r = null;
      try { r = await api.library.hanhua(); } catch (e) { r = { ok: false, error: e.message }; }
      btn.disabled = false;
      btn.textContent = '一键汉化现有游戏';
      if (!r || !r.ok) { toast('汉化失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
      state.games = (await api.library.get()).games;
      renderAll();
      if ($('hanhuaInfo')) {
        $('hanhuaInfo').textContent = `已汉化 ${r.changed} 个，仍有 ${r.untranslated} 个没匹配到中文名`;
      }
      toast(`已汉化 ${r.changed} 个游戏`);
    });
  }
  if ($('btnBulkRename')) {
    $('btnBulkRename').addEventListener('click', () => openBulkRename());
  }
  if ($('optPadHome')) {
    $('optPadHome').addEventListener('change', (e) => {
      state.padHomeExit = e.target.checked;
      saveSettings({ padHomeExit: e.target.checked });
      toast(e.target.checked ? '游戏中同时按住 LT + RT 可回主页' : '手柄返回已关闭', 'ok');
    });
  }

  // 版本更新
  if ($('btnCheckUpdate')) $('btnCheckUpdate').addEventListener('click', () => checkUpdate());

  // 平台连接页
  $('sourceGrid').addEventListener('change', async (e) => {
    const t = e.target.closest('[data-src-toggle]');
    if (!t) return;
    const r = await api.sources.save({ [t.dataset.srcToggle]: { enabled: t.checked } });
    if (r.ok) state.settings.sources = r.settings.sources;
    await loadSourceStatus(true);
    toast(t.checked ? '来源已启用' : '来源已关闭');
  });
  $('sourceGrid').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-src-save]');
    if (!b) return;
    const card = b.closest('.src-card');
    const key = b.dataset.srcSave;
    const apiKey = (card.querySelector('[data-src-field="apiKey"]') || {}).value || '';
    const steamId = (card.querySelector('[data-src-field="steamId"]') || {}).value || '';
    const r = await api.sources.save({ [key]: { apiKey: apiKey.trim(), steamId: steamId.trim(), enabled: true } });
    if (r.ok) state.settings.sources = r.settings.sources;
    await syncSources();
  });
  $('sourceSync').addEventListener('click', syncSources);
  $('sourceRefresh').addEventListener('click', async () => {
    await loadSourceStatus(true);
    toast('平台状态已刷新', 'ok');
  });
  $('sourceImport').addEventListener('click', async () => {
    const r = await api.sources.importList();
    if (!r.ok) { if (r.error) toast('导入失败：' + r.error, 'err'); return; }
    await loadSourceStatus(true);
    $('sourceSyncHint').textContent = `已导入 ${r.added} 条清单，统一库共 ${r.total} 个游戏`;
    toast(`已导入 ${r.added} 条`, 'ok');
  });
  $('sourceTemplate').addEventListener('click', async () => {
    await api.sources.template();
    toast('模板已存到数据目录，填好后点「导入清单」', 'ok');
  });
  $('sourceClear').addEventListener('click', async () => {
    const r = await api.sources.clearList();
    await loadSourceStatus(true);
    toast(`清单已清空，统一库共 ${r.total} 个游戏`, 'ok');
  });

  $('catalogRefresh').addEventListener('click', refreshCatalog);
  $('catalogToggle').addEventListener('change', async (e) => {
    const enabled = !!e.target.checked;
    const r = await api.catalog.toggle(enabled);
    state.catalogStatus = Object.assign({}, state.catalogStatus || {}, { enabled: r.enabled });
    renderCatalogCard();
    const hint = $('catalogHint');
    if (hint) hint.textContent = enabled
      ? '已启用：官方目录条目进入统一库，本机游戏不受影响'
      : '已关闭：官方目录条目已从统一库移除，本机游戏不受影响';
    toast(enabled ? '官方目录已启用' : '官方目录已关闭', 'ok');
  });

  $('playBack').addEventListener('click', () => api.game.hostBack());
  $('playPop').addEventListener('click', () => api.game.hostPop());
  $('playHome').addEventListener('click', async () => { await api.game.hostBack(); goHome(); });
  $('playRestart').addEventListener('click', () => restartPlaying());
  $('playCheat').addEventListener('click', () => { if (window.openCheats) window.openCheats(); });
  $('playHelp').addEventListener('click', () => api.help.open());

  // 横排滚轮横滚
  $('home').addEventListener('wheel', (e) => {
    const track = e.target.closest('.row-track');
    if (!track) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    const canScroll = track.scrollWidth > track.clientWidth + 4;
    if (!canScroll) return;
    track.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });

  // 键盘
  window.addEventListener('keydown', onKeyDown);
}

function onKeyDown(e) {
  // 刚退出屏保：吞掉这一次按键，避免退出瞬间误开详情/启动游戏
  if (Date.now() < ss.suppressUntil) { e.preventDefault(); return; }
  const typing = document.activeElement &&
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);

  // 游戏中：键盘交给模拟器，只留 Esc 作为返回
  if (state.hosting) {
    if (e.key === 'Escape') { e.preventDefault(); api.game.hostBack(); }
    return;
  }

  if (e.key === 'Escape') {
    if (!$('appidOverlay').hidden) { e.preventDefault(); closeAppidDialog(); return; }
    if (!$('renameOverlay').hidden) { e.preventDefault(); closeRename(); return; }
    if (!$('bulkOverlay').hidden) { e.preventDefault(); closeBulkRename(); return; }
    if (confirmState) { e.preventDefault(); finishConfirm(false); return; }
    if (!$('settingsOverlay').hidden) { closeSettings(); return; }
    if (!$('detailOverlay').hidden) { closeDetail(); return; }
    if (typing) return;
    if (state.query) { $('searchInput').value = ''; state.query = ''; switchView('home', 'all'); return; }
    if (state.view !== 'home') { switchView('home', 'all'); return; }
    return;
  }

  if (typing) return;

  if (e.key === '/' || (e.ctrlKey && e.key.toLowerCase() === 'f')) {
    e.preventDefault();
    $('searchInput').focus();
    return;
  }

  if (!$('settingsOverlay').hidden || !$('detailOverlay').hidden) {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      moveSpatial(e.key.replace('Arrow', '').toLowerCase());
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const el = state.focusEl;
      if (el && el.tagName === 'SELECT') return;
      activateFocus();
      return;
    }
    return;
  }

  switch (e.key) {
    case 'ArrowLeft': e.preventDefault(); moveSpatial('left'); break;
    case 'ArrowRight': e.preventDefault(); moveSpatial('right'); break;
    case 'ArrowUp': e.preventDefault(); moveSpatial('up'); break;
    case 'ArrowDown': e.preventDefault(); moveSpatial('down'); break;
    case 'Enter': {
      e.preventDefault();
      if (activateFocus()) break;
      if (state.view === 'home') {
        const f = state.games.find((g) => g.id === state.featuredId);
        if (f) openDetail(f.id);
        break;
      }
      const list = visibleGames();
      if (list[0]) setFocus(list[0].id);
      break;
    }
    case 'f': case 'F': if (state.focusedId) toggleFavorite(state.focusedId); break;
    case 'i': case 'I': {
      const card = state.focusEl && state.focusEl.closest && state.focusEl.closest('.card');
      const id = card ? card.dataset.id : state.focusedId;
      if (id) openDetail(id);
      break;
    }
    case 'F11': api.window.action('fullscreen'); break;
    default: break;
  }
}

/* ---------------------------------------------------------- 手柄 */
let padTimer = null;
const padState = { last: 0, dir: null, held: 0 };
const padHome = { since: 0, fired: false };

/**
 * ABXY 布局表：与 main/main.js 里的 PAD_LAYOUTS 保持一致，改动请两边同步。
 * 键是物理位置（Gamepad Standard Mapping 的 index），值是这个名字在该布局下
 * 显示成什么字母。功能一律按「字母」绑定，所以换布局时按键提示和实际行为一起变。
 *   south = buttons[0]  east = buttons[1]  west = buttons[2]  north = buttons[3]
 */
const PAD_LAYOUTS = {
  xbox: { south: 'A', east: 'B', west: 'X', north: 'Y' },
  nintendo: { south: 'B', east: 'A', west: 'Y', north: 'X' },
  swapAB: { south: 'B', east: 'A', west: 'X', north: 'Y' },
  swapXY: { south: 'A', east: 'B', west: 'Y', north: 'X' }
};

const PAD_POS_INDEX = { south: 0, east: 1, west: 2, north: 3 };

/** 当前生效的手柄映射：把字母翻译回 buttons 下标 */
function padMap() {
  const s = state.settings || {};
  const table = PAD_LAYOUTS[s.padLayout] || PAD_LAYOUTS.xbox;
  const letterToIndex = {};
  for (const [pos, letter] of Object.entries(table)) letterToIndex[letter] = PAD_POS_INDEX[pos];
  const confirmLetter = s.padConfirm === 'b' ? 'B' : 'A';
  const cancelLetter = confirmLetter === 'A' ? 'B' : 'A';
  const miss = (letter, fallback) => (letterToIndex[letter] === undefined ? fallback : letterToIndex[letter]);
  return {
    table,
    letterToIndex,
    confirm: miss(confirmLetter, 0),
    cancel: miss(cancelLetter, 1),
    home: miss('Y', 3),
    favorite: miss('X', 2),
    // 给界面文案用：这几张标签就是当前布局下的四个字母
    labels: { confirm: confirmLetter, cancel: cancelLetter, home: 'Y', favorite: 'X' }
  };
}

const PAD_POS_BY_INDEX = ['south', 'east', 'west', 'north'];
const PAD_OTHER_NAMES = {
  4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT', 8: 'Back', 9: 'Start',
  10: 'L3（左摇杆按下）', 11: 'R3（右摇杆按下）',
  12: '十字键 上', 13: '十字键 下', 14: '十字键 左', 15: '十字键 右', 16: 'Home'
};

/** 把四个 ABXY 圆圈刷成当前布局的字母和颜色 */
function renderPadTest() {
  const box = $('padTestBox');
  if (!box) return;
  const map = padMap();
  box.querySelectorAll('.pk').forEach((el) => {
    const letter = map.table[el.dataset.pos] || '?';
    el.textContent = letter;
    el.className = `pk l-${letter}`;
  });
  const hint = $('padTestHint');
  if (hint) {
    hint.innerHTML = `当前：<b>${map.labels.confirm} 确认</b> · <b>${map.labels.cancel} 返回</b> · <b>${map.labels.home} 回主页面</b> · <b>${map.labels.favorite} 收藏</b>`;
  }
}

/** 大屏底部手柄按键提示：按当前布局 + 当前页面上下文渲染（Steam 大屏式） */
function renderPadHints() {
  const box = $('padHints');
  if (!box) return;
  const map = padMap();
  const btn = (letter, label) => `<span class="ph-item"><i class="ph-btn l-${escapeHtml(letter)}">${escapeHtml(letter)}</i>${label}</span>`;
  const shoulder = (t, label) => `<span class="ph-item"><i class="ph-key">${t}</i>${label}</span>`;

  // 判断当前上下文：弹层 > 游戏中 > 设置页 > 普通浏览
  const overlay = ['detailOverlay', 'settingsOverlay', 'appidOverlay', 'renameOverlay', 'bulkOverlay']
    .find((id) => $(id) && !$(id).hidden);
  let ctx = 'browse';
  if (state.hosting) ctx = 'game';
  else if ($('quickMenu') && !$('quickMenu').hidden) ctx = 'menu';
  else if (overlay === 'detailOverlay') ctx = 'detail';
  else if (overlay === 'settingsOverlay') ctx = 'settings';
  else if (overlay) ctx = 'dialog';

  let body;
  if (ctx === 'game') {
    body = shoulder('LT+RT', '回主页') + shoulder('Back', '重开') + btn(map.table.cancel, '返回模拟器');
  } else if (ctx === 'menu') {
    body = btn(map.table.south, '执行') + shoulder('▲▼', '选择') + btn(map.table.east, '关闭');
  } else if (ctx === 'detail') {
    body = btn(map.table.west, '收藏') + btn(map.table.south, '启动') +
           btn(map.table.east, '返回') + btn(map.table.north, '主页') +
           shoulder('◀▶', '切换标签');
  } else if (ctx === 'settings') {
    body = btn(map.table.south, '切换') + shoulder('◀▶', '改选项') +
           btn(map.table.east, '返回') + btn(map.table.north, '主页');
  } else if (ctx === 'dialog') {
    body = btn(map.table.south, '确认') + btn(map.table.east, '取消') + btn(map.table.north, '主页');
  } else {
    body = shoulder('◀', '切换') + btn(map.table.west, '收藏') +
           btn(map.table.south, '确认/启动') + btn(map.table.east, '返回') +
           btn(map.table.north, '主页') + shoulder('▶', '切换');
  }
  box.innerHTML = body;
  box.dataset.ctx = ctx;
}

/** 测试模式下只做识别显示，不触发界面导航 */
function runPadTest(pad) {
  const msg = $('padTestMsg');
  if (!msg) return;
  if (!pad) { msg.textContent = '没检测到手柄，插上 USB 或重新配对蓝牙再试。'; return; }
  const map = padMap();
  const hot = {};
  let hit = null;
  for (let i = 0; i < pad.buttons.length; i += 1) {
    const b = pad.buttons[i];
    if (!b || (!b.pressed && !(b.value > 0.5))) continue;
    if (i < 4) {
      const pos = PAD_POS_BY_INDEX[i];
      const letter = map.table[pos];
      hot[pos] = true;
      if (!hit) {
        const role = letter === map.labels.confirm ? '确认'
          : letter === map.labels.cancel ? '返回'
            : letter === 'Y' ? '回主页面' : letter === 'X' ? '收藏' : '未绑定';
        hit = `识别为 ${letter}（物理位置：${pos === 'south' ? '下' : pos === 'east' ? '右' : pos === 'west' ? '左' : '上'}）· 在点游里是「${role}」`;
      }
    } else if (!hit) {
      hit = PAD_OTHER_NAMES[i] || `按键 ${i}`;
    }
  }
  const box = $('padTestBox');
  if (box) {
    box.querySelectorAll('.pk').forEach((el) => {
      el.classList.toggle('is-hot', !!hot[el.dataset.pos]);
    });
  }
  msg.textContent = hit ? (hit.includes('识别为') ? hit : `按下：${hit}`) : '按下手柄上的任意一个键…';
}

function togglePadTest(force) {
  const box = $('padTestBox');
  const btn = $('btnPadTest');
  if (!box || !btn) return;
  const on = typeof force === 'boolean' ? force : box.hidden;
  box.hidden = !on;
  state.padTest = on;
  btn.textContent = on ? '结束测试' : '开始测试';
  if (on) {
    renderPadTest();
    $('padTestMsg').textContent = '按下手柄上的任意一个键…';
  }
}

/**
 * 游戏中：同时按住 LT + RT 约 0.9 秒 = 退出游戏回主页面。
 * 这里只是读手柄状态，不会拦截模拟器的按键；其它按键在托管期间一律不响应。
 * 需要同时按住而不是单键，避免和游戏里的 L2 / R2 操作撞车。
 */
const padRestart = { since: 0, fired: false };

/** 游戏中：长按 Back（选择键）1.5 秒 = 重开当前游戏。比 LT+RT 退出更难误触。 */
function watchPadRestart(pad) {
  const on = (i) => !!(pad && pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5));
  if (!on(8)) { padRestart.since = 0; padRestart.fired = false; return; }
  const now = performance.now();
  if (!padRestart.since) padRestart.since = now;
  if (padRestart.fired || now - padRestart.since < 1500) return;
  padRestart.fired = true;
  toast('手柄：正在重开游戏');
  restartPlaying();
}

function watchPadHome(pad) {
  const on = (i) => !!(pad && pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5));
  if (!on(6) || !on(7)) { padHome.since = 0; padHome.fired = false; return; }
  const now = performance.now();
  if (!padHome.since) padHome.since = now;
  if (padHome.fired || now - padHome.since < 900) return;
  padHome.fired = true;
  Promise.resolve(api.game.hostBack()).catch(() => {}).then(() => {
    toast('手柄返回：已退出游戏');
    goHome();
  });
}

function pollGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  // rAF 每帧都会走这里，别再每帧展开一次数组（避免持续分配垃圾对象）
  let pad = null;
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (p && p.connected) { pad = p; break; }
  }
  // 连接/断开状态跟踪（断连由 gamepaddisconnected 事件提示，这里只管恢复）
  if (pad && !state.padConnected) {
    state.padConnected = true;
    if (state.padWasConnected) toast('手柄已恢复', 'ok');
    state.padWasConnected = true;
  }
  if (!pad && state.padConnected) state.padConnected = false;
  state.activePad = pad || null;
  // 手柄有任意输入 → 当作一次活动（唤醒/重置屏保）
  if (pad && ssPadActive(pad)) { ssKick(); setInputSource('pad'); }
  // 屏保中或刚退出：吞掉本次导航，避免退出瞬间误启动游戏/切换视图
  if (ss.active || Date.now() < ss.suppressUntil) return;
  // 按键测试：只显示识别结果，绝不触发导航（否则按 A 会直接把游戏启动起来）
  if (state.padTest) { runPadTest(pad); return; }
  // 游戏运行中：手柄完全交给模拟器，界面不再抢 A / B / Start，
  // 也不会因为弹设置层把焦点从模拟器窗口抢走（RetroArch 等失焦会暂停）。
  // 唯一保留的是「LT + RT 回主页」——只读状态，不拦截任何按键。
  if (state.hosting) {
    if (state.padHomeExit === false) return;
    watchPadRestart(pad);
    watchPadHome(pad);
    return;
  }
  if (state.gamepadNav === false) return;
  if (!pad) return;
  const now = performance.now();
  const cfgDz = state.settings && Number(state.settings.gamepadDeadzone);
  const dead = Number.isFinite(cfgDz) && cfgDz > 0.1 && cfgDz < 0.95 ? cfgDz : 0.55;
  const pressed = (i) => !!(pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5));
  const axis = (i) => {
    const v = Number(pad.axes && pad.axes[i]) || 0;
    return Math.abs(v) > dead ? v : 0;
  };
  const once = (key, gap) => {
    if (now - (padState[key] || 0) > gap) { padState[key] = now; return true; }
    return false;
  };

  // 十字键 / 左摇杆：整屏空间导航（客厅模式下长按加速更快）
  const lx = axis(0), ly = axis(1);
  let dir = null;
  if (pressed(12) || ly < -dead) dir = 'up';
  else if (pressed(13) || ly > dead) dir = 'down';
  else if (pressed(14) || lx < -dead) dir = 'left';
  else if (pressed(15) || lx > dead) dir = 'right';
  if (dir !== padState.dir) { padState.dir = dir; padState.held = 0; padState.last = 0; }
  const repeat = padState.fastScroll ? 60 : (padState.held > 1 ? 95 : 210);
  if (dir && now - padState.last > repeat) {
    padState.last = now;
    padState.held += 1;
    const adjust = (dir === 'left' || dir === 'right') && adjustFocusable(dir === 'right' ? 1 : -1);
    if (!adjust) moveSpatial(dir);
    rumble('move');
  }

  // LB / RB 切标签页，LT / RT 与右摇杆翻页
  if (pressed(4) && once('lbLast', 200)) cycleTab(-1);
  if (pressed(5) && once('rbLast', 200)) cycleTab(1);
  if (pressed(6) && once('ltLast', 320)) scrollPage(-1);
  if (pressed(7) && once('rtLast', 320)) scrollPage(1);
  const ry = axis(3);
  if (Math.abs(ry) > 0.35 && once('scrollLast', 140)) scrollPage(ry > 0 ? 1 : -1, 300);

  const goBack = () => {
    if ($('quickMenu') && !$('quickMenu').hidden) closeQuickMenu();
    else if (!$('appidOverlay').hidden) closeAppidDialog();
    else if (!$('renameOverlay').hidden) closeRename();
    else if (!$('detailOverlay').hidden) closeDetail();
    else if (!$('settingsOverlay').hidden) closeSettings();
    else if (state.query) {
      $('searchInput').value = ''; state.query = ''; switchView('home', 'all');
    } else if (state.view !== 'home') switchView('home', 'all');
  };

  const map = padMap();
  // 按键按下时刻（长按语义：B 长按=直接回主页，A 长按=保持方向快进）
  const trackHold = (key, isDown) => {
    if (isDown && !padState[key + 'Down']) padState[key + 'Down'] = now;
    if (!isDown) padState[key + 'Down'] = 0;
    return padState[key + 'Down'] ? now - padState[key + 'Down'] : 0;
  };
  const confirmDown = pressed(map.confirm);
  const cancelDown = pressed(map.cancel);
  const confirmHeld = trackHold('confirm', confirmDown);
  const cancelHeld = trackHold('cancel', cancelDown);
  // 长按确认键：把方向重复间隔压到 60ms，实现"按住 A 快速浏览"
  if (confirmHeld > 500) padState.fastScroll = true;
  else if (!confirmDown) padState.fastScroll = false;

  if (confirmDown && once('aLast', 200)) {
    // 卡片上按 A：先进详情，在详情里再按一次才是启动
    if (!activateFocus() && state.focusedId) openDetail(state.focusedId);
    rumble('click');
  }
  // B 短按=逐层返回；长按 600ms=直接回主页（Steam 大屏式）
  if (cancelDown && once('bLast', 220) && cancelHeld < 600) goBack();
  if (cancelHeld >= 600 && once('bHoldLast', 1200)) { goHome(); rumble('click'); }
  if (pressed(8) && once('backLast', 320)) goBack();
  if (pressed(9) && once('sLast', 400)) openSettings();
  if (pressed(10) && once('l3Last', 400)) $('searchInput').focus();
  // 收藏：X 键或右摇杆按下（R3）都行，老用户的手感不用改
  if ((pressed(11) || pressed(map.favorite)) && once('r3Last', 400) && state.focusedId) { toggleFavorite(state.focusedId); rumble('favorite'); }
  // Y 键（按当前布局找物理位置）随时回主页面
  if (pressed(map.home) && once('yLast', 400)) goHome();
}

/* ---------------------------------------------------------- 启动流程 */
/* ---------------------------------------------------------- 授权门禁 */
let licStatus = null;
let licChipTimer = null;

function fmtRemaining(ms) {
  if (ms <= 0) return '已结束';
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return h ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}

function renderLicChip() {
  const chip = $('licChip');
  if (!licStatus || licStatus.mode !== 'trial') { chip.hidden = true; return; }
  const left = licStatus.trialEndsAt - Date.now();
  chip.hidden = false;
  chip.classList.add('is-trial');
  chip.textContent = `免费试用剩余 ${fmtRemaining(left)}`;
}

function showGate(st) {
  const gate = $('licGate');
  const regView = $('licRegView');
  const loginView = $('licLoginView');
  const actView = $('licActView');
  gate.hidden = false;

  // 文件校验失败：注册和激活都救不了，只能重装，别让用户白折腾
  if (st.tamper) {
    $('licTitle').textContent = '程序文件校验未通过';
    $('licSub').textContent = '已停止所有功能，避免运行被改过的程序。';
    $('licTamper').hidden = false;
    $('licTamperMid').textContent = st.machineId || '机器码不可用';
    regView.hidden = true;
    loginView.hidden = true;
    actView.hidden = true;
    return;
  }
  $('licTamper').hidden = true;

  const needReg = !st.email;
  $('licTitle').textContent = st.offline ? '授权校验不可用'
    : needReg ? '注册账号，开始 24 小时免费试用' : '免费试用已结束，请激活完整版';
  $('licSub').textContent = st.offline
    ? '读不到授权信息，请重启软件重试；若反复出现请联系 whywsmzj@qq.com。'
    : needReg
      ? '注册后可免费试用 24 小时；购买完整版后输入激活码永久解锁。'
      : '软件已锁定。付款后把机器码发给 whywsmzj@qq.com 换取激活码，输入后永久解锁。';
  regView.hidden = !needReg;
  loginView.hidden = true;
  actView.hidden = needReg;
  if (!needReg) {
    $('licEmailNow').textContent = st.email;
    $('licRemaining').textContent = '0（已结束）';
    $('licMid').textContent = st.machineId;
  }
}

function hideGate() {
  $('licGate').hidden = true;
}

function bindLicense() {
  const st = licStatus;
  // 拿不到授权状态一律锁定，绝不静默放行（防止替换主进程绕过门禁）
  if (!st) { showGate({ email: null, machineId: '不可用', offline: true }); return; }
  if (st.mode === 'licensed') { hideGate(); $('licChip').hidden = true; return; }
  if (st.mode === 'trial') {
    st.trialEndsAt = Date.now() + st.remainingMs;
    hideGate();
    renderLicChip();
    clearInterval(licChipTimer);
    licChipTimer = setInterval(renderLicChip, 30000);
    return;
  }
  showGate(st);
}

async function refreshLicense() {
  try {
    const st = await api.license.status();
    if (!st || !['licensed', 'trial', 'locked'].includes(st.mode)) throw new Error('授权状态无效');
    licStatus = st;
  } catch (err) {
    licStatus = {
      mode: 'locked', remainingMs: 0, trialMs: 24 * 3600 * 1000,
      machineId: '不可用', email: null, licenseEmail: null, offline: true
    };
  }
  bindLicense();
}

function bindLicenseUi() {
  $('licRegBtn').addEventListener('click', async () => {
    const err = $('licRegErr');
    err.textContent = '';
    const r = await api.license.register($('licEmail').value.trim(), $('licPass').value);
    if (!r.ok) { err.textContent = r.error || '注册失败'; return; }
    toast('注册成功，24 小时免费试用已开始', 'ok');
    await refreshLicense();
  });
  $('licToLogin').addEventListener('click', (e) => {
    e.preventDefault();
    $('licRegView').hidden = true;
    $('licActView').hidden = true;
    $('licLoginView').hidden = false;
  });
  $('licToReg').addEventListener('click', (e) => {
    e.preventDefault();
    $('licLoginView').hidden = true;
    $('licRegView').hidden = false;
  });
  $('licLoginBtn').addEventListener('click', async () => {
    const err = $('licLoginErr');
    err.textContent = '';
    try {
      const r = await api.license.login($('licLoginEmail').value.trim(), $('licLoginPass').value);
      if (!r.ok) { err.textContent = r.error || '登录失败'; return; }
      toast('账号验证成功', 'ok');
      await refreshLicense();
      if (licStatus && licStatus.mode === 'locked' && !licStatus.offline) {
        $('licActErr').textContent = '账号已验证，但 24 小时试用已结束，请激活完整版。';
      }
    } catch { err.textContent = '登录服务不可用，请重启软件'; }
  });

  $('licActBtn').addEventListener('click', async () => {
    const err = $('licActErr');
    err.textContent = '';
    const code = $('licCode').value.trim();
    if (!code) { err.textContent = '请先粘贴激活码'; return; }
    const r = await api.license.activate(code);
    if (!r.ok) { err.textContent = r.error || '激活失败'; return; }
    toast('激活成功，感谢购买！', 'ok');
    await refreshLicense();
  });
  $('licMidCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('licMid').textContent); toast('机器码已复制', 'ok'); }
    catch { toast('复制失败，请手动选中复制', 'err'); }
  });
  if (api.license.onUpdated) api.license.onUpdated(() => refreshLicense());
}

async function boot() {
  const info = await api.info();
  state.info = info;
  state.platforms = info.platforms;
  state.platformMap = new Map(info.platforms.map((p) => [p.key.toLowerCase(), p]));
  state.settings = info.settings;
  // 主题迁移：旧默认金色（用户大多从未主动改过）视为未设置，切到 Steam 大屏蓝
  var acc = info.settings.accent;
  if (!acc || acc === '#e8c37a') acc = DEFAULT_ACCENT;
  applyAccent(acc);
  document.body.classList.toggle('reduce-blur', info.settings.backdropBlur === false);
  applyLivingRoom();
  renderPadHints();
  state.libraryLayout = info.settings.libraryLayout === 'grid' ? 'grid' : 'hall';
  state.gamepadNav = info.settings.gamepadNav !== false;
  state.padHomeExit = info.settings.padHomeExit !== false;
  state.gameHints = info.settings.gameHints !== false;

  // 授权检查：锁定状态下先展示门禁，阻断后续交互
  if (api.license) {
    bindLicenseUi();
    await refreshLicense();
  }

  const lib = await api.library.get();
  state.games = lib.games;

  renderAll();
  bindUi();
  updateClock();
  setInterval(updateClock, 15000);
  // 手柄轮询改用 rAF（约 16ms 一帧）：原来 90ms 的定时器意味着按下到响应
  // 最多要等 90ms，快速点按还会整帧漏读，手上就是"粘滞、按了不动"。
  // 窗口不可见时 rAF 自动暂停，不空转耗电。
  // 注意：这里必须 try/catch —— rAF 是自己续帧的，某一帧抛错就会永久停摆，
  // 而原来的 setInterval 不会（单次异常下次照跑）。
  (function padLoop() {
    try {
      pollGamepad();
    } catch (e) {
      /* 单帧异常不能停掉整个手柄轮询 */
    }
    requestAnimationFrame(padLoop);
  })();

  if (lib.scannedAt) {
    setStatus(`${state.games.length} 个游戏 · 上次扫描 ${fmtDate(lib.scannedAt)}`);
  } else {
    setStatus('等待扫描');
  }

  // IPC 事件
  if (api.window.onHotkey) {
    api.window.onHotkey(({ key }) => {
      if (key === 'F10') toggleLivingRoom();
      else if (key === 'F11') api.window.action('fullscreen');
    });
  }
  if (api.sources.onUpdated) {
    api.sources.onUpdated((r) => { state.sourceStatus = r; renderSourceGrid(); });
  }
  if (api.catalog && api.catalog.onProgress) {
    api.catalog.onProgress((p) => {
      const hint = $('catalogHint');
      if (hint && p.message) {
        hint.dataset.busy = '1';
        hint.textContent = p.message;
        if (p.phase === 'done' || p.phase === 'error') delete hint.dataset.busy;
      }
      if (p.phase === 'done') toast(p.message || '官方目录已更新', 'ok');
      if (p.phase === 'error') toast(p.message || '目录刷新失败', 'err');
    });
  }
  api.library.onProgress((p) => {
    if (p.phase === 'start' || p.phase === 'scan') setStatus(p.message || '扫描中…', 'busy');
    if (p.phase === 'done') { setStatus(p.message, ''); }
    if (p.phase === 'error') { setStatus(p.message, 'error'); toast(p.message, 'err'); }
  });

  api.library.onUpdated(async ({ games, scannedAt }) => {
    state.games = games;
    renderAll();
    setStatus(`${games.length} 个游戏 · 刚刚扫描完成`);
  });

  api.game.onCover(({ id, coverUrl }) => {
    const g = state.games.find((x) => x.id === id);
    if (!g) return;
    g.coverUrl = coverUrl;
    const nodes = document.querySelectorAll(`.card[data-id="${id}"]`);
    nodes.forEach((node) => {
      const img = node.querySelector('img');
      if (img) { img.src = coverUrl; return; }
      const fresh = makeCard(g);
      node.replaceWith(fresh);
    });
    if (g.id === state.featuredId) { renderHero(g); renderFeatureCard(); }
    if (state.view === 'home') renderLibraryCard();
    if (state.view === 'platforms') renderPlatformPage();
  });

  api.covers.onProgress((p) => {
    const el = $('coverStatus');
    const box = $('coverProgress');
    const bar = $('coverProgBar');
    const label = $('coverProgLabel');
    const count = $('coverProgCount');
    if (p.running) {
      const done = p.done || 0, total = p.total || 0;
      if (el) { el.hidden = false; el.textContent = `封面补齐 ${done}/${total}`; }
      if (box) {
        box.hidden = false;
        if (label) label.textContent = '正在联网补齐封面…（找不到图的会跳过）';
        if (count) count.textContent = `${done}/${total}`;
        if (bar) bar.style.width = total > 0 ? `${Math.round(done / total * 100)}%` : '0%';
      }
    } else {
      // 结束：给出明确结果。Tauri 发 added/total，Electron 发 remaining。
      const added = typeof p.added === 'number' ? p.added : null;
      const total = p.total || 0;
      let msg;
      if (added !== null) {
        msg = added > 0
          ? `封面补齐完成：新补 ${added} 张（共尝试 ${total} 张）`
          : (total > 0 ? `本次没补到新封面（已尝试 ${total} 张，这些游戏商店里可能没有图）` : '没有需要补封面的游戏');
      } else if (typeof p.remaining === 'number') {
        msg = p.remaining > 0 ? `封面已补，还剩 ${p.remaining} 张待补（可再次点击继续）` : '封面已全部补齐';
      } else {
        msg = '封面补齐已结束';
      }
      if (label) label.textContent = msg;
      if (bar && added !== null && total > 0) bar.style.width = '100%';
      if (count) count.textContent = added !== null ? `+${added}` : '';
      if (el) el.textContent = msg;
      setStatus(msg);
      toast(msg, added !== null && added > 0 ? 'ok' : '');
      setTimeout(() => { if (box) box.hidden = true; if (el) el.hidden = true; }, 6000);
    }
  });

  api.game.onHostStatus((p) => {
    state.hostPhase = p.phase;
    state.hostMode = p.mode || state.hostMode;
    state.hostMessage = p.message || '';
    applyHostStatus(p);
  });

  api.game.onHostEnded(({ reason }) => {
    // 重开游戏时旧进程会先结束，不要因此关掉新游戏舞台
    if (state.restarting) return;
    state.hostEnded = true;
    state.playingId = null;
    closePlayStage();
    if (reason === 'closed') setStatus('游戏已退出，欢迎回来');
    else if (reason === 'popped') setStatus('游戏已切到独立窗口运行');
    else if (reason === 'stopped') setStatus('已返回点游');
    else if (reason === 'notfound') setStatus('未捕捉到模拟器窗口，游戏以独立窗口运行');
    else if (reason === 'failed') setStatus('窗口接管失败，游戏以独立窗口运行');
    else if (reason === 'crashed') {
      setStatus('模拟器启动后立即退出，请检查模拟器或改用「独立窗口」模式', 'error');
      toast('模拟器启动失败：进程已退出，可在设置 → 外观里切换启动方式', 'err');
    }
  });

  if (api.game.onRestart) api.game.onRestart(() => restartPlaying());
  if (api.game.onRestarting) {
    api.game.onRestarting(() => { state.restarting = true; });
  }
  if (api.game.onRelaunch) {
    api.game.onRelaunch(({ id } = {}) => {
      state.restarting = false;
      state.hosting = false;
      state.busy = false;
      state.hostEnded = false;
      if (id) launchGame(id);
    });
  }

  api.metadata.onUpdated(({ id, metadata: m }) => {
    const g = state.games.find((x) => x.id === id);
    if (g) g.metadata = m;
    if (state.detailId === id && g) renderDetailMeta(g);
  });

  window.addEventListener('gamepadconnected', (e) => {
    toast(`手柄已连接：${(e.gamepad && e.gamepad.id) || 'Gamepad'}`, 'ok');
    state.padConnected = true;
    state.padWasConnected = true;
  });
  window.addEventListener('gamepaddisconnected', () => {
    state.padConnected = false;
    state.activePad = null;
    toast('手柄已断开', 'warn');
  });
  // 鼠标一动就切回鼠标模式，显示系统指针（手柄模式会隐藏）
  ['mousemove', 'pointerdown'].forEach((evt) =>
    window.addEventListener(evt, () => setInputSource('mouse'), { passive: true }));

  api.game.onStarted(({ title }) => setStatus(`正在启动：${title}`));
  api.game.onExited(({ id, playtime }) => {
    const g = state.games.find((x) => x.id === id);
    if (g) g.playtime = playtime;
    if (state.view === 'home') renderHome(); else renderGrid();
    if (state.detailId === id) openDetail(id);
    setStatus('游戏已退出');
  });

  // 深链接（截图 / 快捷入口）
  const hash = decodeURIComponent(location.hash.replace(/^#/, ''));
  if (hash.startsWith('view=')) {
    const v = hash.slice(5);
    const view = ['home', 'all', 'recent', 'favorite', 'platforms'].includes(v) ? v : 'home';
    switchView(view, 'all');
  } else if (hash.startsWith('settings') || hash.startsWith('living')) {
    setTimeout(() => {
      if (hash.startsWith('living')) { openSettings('look'); return; }
      openSettings(hash.split(':')[1]);
    }, 900);
  }
  else if (hash.startsWith('detail=')) {
    const id = hash.slice(7);
    const target = state.games.find((g) => g.id === id) || state.games[0];
    if (target) setTimeout(() => openDetail(target.id), 1200);
  }

  // 初始焦点：首页落在「开始游戏」，列表页落在第一张卡
  setTimeout(() => {
    if (!state.focusEl) {
      const first = document.querySelector('.hg-play') || document.querySelector('.card');
      if (first) focusEl(first);
    }
  }, 2000);

  // 退场
  setTimeout(() => {
    $('boot').classList.add('done');
    $('app').classList.remove('is-hidden');
    state.booted = true;
    if (state.games.length) setStatus(`${state.games.length} 个游戏 · 就绪`);
    // 海报漫游：绑定空闲检测并启动首次 60 秒倒计时
    bindScreenSaver();
    ssKickSchedule();
    // 首屏就绪：通知 Rust 显示窗口（窗口初始隐藏，避免闪空白小窗）
    if (api.windowReady) api.windowReady().catch(() => {});
  }, 1650);
}

function updateClock() {
  const d = new Date();
  const text = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  $('clock').textContent = text;
  const home = $('homeClock');
  if (home) home.textContent = text;
  const bootClock = $('bootClock');
  if (bootClock) bootClock.textContent = text;
}

window.addEventListener('contextmenu', (e) => e.preventDefault());

// 兜底：任何异常都不该把用户困在启动页
const bootFallback = setTimeout(() => {
  const b = document.getElementById('boot');
  const a = document.getElementById('app');
  if (b) b.classList.add('done');
  if (a) a.classList.remove('is-hidden');
  // 兜底也要显示窗口，否则首屏卡住时用户会看到「双击没反应」
  if (api.windowReady) api.windowReady().catch(() => {});
}, 5500);

boot();

'use strict';

const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, Menu, globalShortcut, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { pathToFileURL } = require('url');

const { Store } = require('./store');
const { PLATFORMS, getPlatform } = require('./platforms');
const { scanLibrary, scanLocalFolder, hashId, findArt, cleanTitle } = require('./scanner');
const { scanSteamGames } = require('./steam');
const { detectEmulators, listCores, launchGame, buildLaunch, EMULATOR_LABELS } = require('./emulators');
const covers = require('./covers');
const applist = require('./applist');
const win32 = require('./win32');
const { GameHost } = require('./gamehost');
const sources = require('./sources');
const metadata = require('./metadata');
const catalog = require('./catalog');
const hanhua = require('./hanhua');
const cheatsLib = require('./cheats');
const emuperf = require('./emuperf');
const { scanSourcesAsync } = require('./source-worker');
const license = require('./license');
const guard = require('./guard');

protocol.registerSchemesAsPrivileged([
  { scheme: 'dyimg', privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: false } }
]);

// ---------------------------------------------------------------- 路径准备
const isDev = !app.isPackaged || process.argv.includes('--dev');
const shotMode = process.argv.includes('--shot');
const shotTarget = (() => {
  const i = process.argv.indexOf('--shot');
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : path.join(__dirname, '..', 'data', 'shot.png');
})();
const installDir = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..');
const dataDir = app.isPackaged ? path.join(installDir, 'data') : path.join(__dirname, '..', 'data');
app.setPath('userData', path.join(dataDir, 'userdata'));

// ---------------------------------------------------------------- 完整性守卫
// 打包版启动时逐文件校验哈希（签名清单），失败直接进锁定态；开发版跳过。
let guardBoot = { ok: true, reason: null };
try {
  // 注意：这里只看 app.isPackaged，不看 --dev。
  // 否则加一个 --dev 参数就能跳过完整性校验，等于没有。
  guardBoot = guard.init({ dev: !app.isPackaged });
} catch (err) {
  console.error('[guard] 初始化异常', err);
  if (app.isPackaged) guardBoot = { ok: false, reason: 'guard-init' };
}
if (app.isPackaged && !guardBoot.ok) console.error('[guard] 完整性校验未通过：' + guardBoot.reason);

// ---------------------------------------------------------------- 全局授权门禁
// 渲染层的全屏遮罩只挡鼠标，仍可能被从 devtools 直接调 IPC 绕过；
// 这里在主进程统一拦截：locked 状态只放行「只读 / 账号 / 激活」白名单频道。
const LOCKED_ALLOW = new Set([
  'license:status', 'license:register', 'license:login', 'license:activate',
  'license:cloud', 'license:restore',
  'app:info', 'app:openPath', 'library:get', 'catalog:status', 'sources:status',
  'perf:status', 'window:action', 'window:state', 'help:open', 'import:info',
  'game:hostState', 'game:hostBack', 'game:hostPop', 'game:reveal',
  'cheats:info', 'cheats:load', 'dialog:pickFolder', 'emulators:refresh',
  'update:check', 'update:download', 'update:openPage'
]);
const rawIpcHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => rawIpcHandle(channel, (event, ...args) => {
  if (!LOCKED_ALLOW.has(channel)) {
    // 文件被改过时，连试用也不给：一律按锁定处理
    const g = guard.verdict();
    if (!g.ok) return { ok: false, locked: true, tamper: true, error: guard.message() };
    try {
      if (license.mode(dataDir) === 'locked') {
        return { ok: false, locked: true, error: '试用已结束，请激活完整版后使用' };
      }
    } catch (err) {
      // 授权模块异常时按锁定处理（失败即关闭，不放行）
      return { ok: false, locked: true, error: '授权校验异常，请重启软件' };
    }
  }
  return listener(event, ...args);
});

const DEFAULT_GAME_ROOTS = ['D:\\wingamepros\\GAME'];
const DEFAULT_EMULATOR_ROOT = 'D:\\wingamepros\\emulators';

/**
 * ABXY 布局表：键是「物理位置」在 Gamepad Standard Mapping 里的 index，
 * 值是这个名字在当前布局下显示成什么字母。
 *   buttons[0] = 下（南）  buttons[1] = 右（东）
 *   buttons[2] = 左（西）  buttons[3] = 上（北）
 * 同一份表在 renderer/app.js 里有一份，改动请两边同步。
 */
const PAD_LAYOUTS = {
  xbox: { south: 'A', east: 'B', west: 'X', north: 'Y' },
  nintendo: { south: 'B', east: 'A', west: 'Y', north: 'X' },
  swapAB: { south: 'B', east: 'A', west: 'X', north: 'Y' },
  swapXY: { south: 'A', east: 'B', west: 'Y', north: 'X' }
};


fs.mkdirSync(dataDir, { recursive: true });
const coverDir = path.join(dataDir, 'covers');
fs.mkdirSync(coverDir, { recursive: true });

/**
 * Steam 名称索引（名字 → appid）。
 * 先看 data 下的（可通过设置里的「更新名称库」覆盖），再回落到随包 assets 的那份。
 * 延迟到第一次找封面时才读，别拖慢启动。
 */
let appListReady = false;
function ensureAppList() {
  if (appListReady) return;
  appListReady = true;
  try {
    const idx = applist.load([
      path.join(dataDir, 'steam-applist.json.gz'),
      path.join(__dirname, '..', 'assets', 'steam-applist.json.gz')
    ]);
    console.log(`[covers] Steam 名称索引 ${idx.size} 条（${idx.file || '未找到'}）`);
  } catch (err) {
    console.warn('[covers] 名称索引加载失败', err.message);
  }
}

const settingsStore = new Store(path.join(dataDir, 'settings.json'), {
  version: 1,
  gameRoots: DEFAULT_GAME_ROOTS,
  emulatorRoot: DEFAULT_EMULATOR_ROOT,
  emulators: {},
  detectedEmulators: {},
  availableCores: [],
  platformEmulator: {},
  platformCore: {},
  platformArgs: {},
  accent: '#66c0f4',
  backdropBlur: true,
  startFullscreen: true,
  windowBounds: null,
  soundEnabled: true,
  sfxVolume: 100,
  extraGames: [],
  localFolders: [],
  hiddenLocal: [],
  importSteam: true,
  launchMode: 'embed',
  sources: {},
  customLibrary: [],
  livingRoom: false,
  gamepadDeadzone: 0.55,
  metadataAuto: true,
  catalogEnabled: true,
  gamepadNav: true,
  gameHints: true,
  padHomeExit: true,
  padLayout: 'xbox',
  padConfirm: 'a',
  hanhua: true,
  libraryLayout: 'hall'
});

const libraryStore = new Store(path.join(dataDir, 'library.json'), {
  version: 1,
  scannedAt: 0,
  games: []
});

// 平台来源扫描结果落盘缓存：启动时不阻塞主线程，也不至于让统一库短暂丢条目
const SOURCE_CACHE_FILE = path.join(dataDir, 'sources-status.json');
const SOURCE_CACHE_TTL = 30 * 60 * 1000;
let sourceScanCache = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(SOURCE_CACHE_FILE, 'utf8'));
    if (raw && raw.status && Date.now() - raw.at < SOURCE_CACHE_TTL) return raw.status;
  } catch { /* 首次运行 */ }
  return null;
})();
let sourceScanPending = null;

function saveSourceScanCache(status) {
  try {
    const tmp = SOURCE_CACHE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), status }), 'utf8');
    fs.renameSync(tmp, SOURCE_CACHE_FILE);
  } catch (err) {
    console.warn('[sources] 缓存写入失败', err.message);
  }
}

/** 拿到可用的扫描结果（优先缓存，否则交给 Worker 后台跑，主线程不阻塞） */
async function ensureSourceScan(force = false) {
  if (!force && sourceScanCache) return sourceScanCache;
  if (sourceScanPending) return sourceScanPending;
  sourceScanPending = scanSourcesAsync(settingsStore.data, !!force)
    .then((status) => {
      if (status) {
        sourceScanCache = status;
        saveSourceScanCache(status);
        // 扫描完成时主动刷新已打开的「连接」页，界面无需等待 Worker
        sourceStatusCache = null;
        send('sources:updated', buildSourceStatusData(status));
      }
      return sourceScanCache;
    })
    .finally(() => { sourceScanPending = null; });
  return sourceScanPending;
}

let mainWindow = null;
let scanning = false;
let host = null;
const running = new Map();

function registerHostHotkey() {
  try {
    if (!globalShortcut.isRegistered('Alt+Q')) {
      globalShortcut.register('Alt+Q', () => {
        if (host && host.active) host.stop({ closeGame: true });
      });
    }
  } catch { /* 热键被占用时忽略，控制条按钮仍可用 */ }
}

function unregisterHostHotkey() {
  try { globalShortcut.unregister('Alt+Q'); } catch { /* noop */ }
}

// ---------------------------------------------------------------- 工具
function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function refreshDetected() {
  const s = settingsStore.data;
  const detected = detectEmulators(s.emulatorRoot);
  const merged = Object.assign({}, detected, s.emulators || {});
  const cores = listCores(merged);
  settingsStore.merge({ detectedEmulators: detected, availableCores: cores });
  return { detected, cores };
}

function publicSettings() {
  const s = settingsStore.data;
  return {
    gameRoots: s.gameRoots,
    emulatorRoot: s.emulatorRoot,
    emulators: s.emulators,
    detectedEmulators: s.detectedEmulators,
    availableCores: s.availableCores,
    platformEmulator: s.platformEmulator,
    platformCore: s.platformCore,
    platformArgs: s.platformArgs,
    accent: s.accent,
    backdropBlur: s.backdropBlur,
    startFullscreen: s.startFullscreen,
    soundEnabled: s.soundEnabled,
    extraGames: s.extraGames || [],
    localFolders: s.localFolders || [],
    importSteam: s.importSteam !== false,
    launchMode: s.launchMode || 'embed',
    sources: s.sources || {},
    customLibrary: s.customLibrary || [],
    livingRoom: !!s.livingRoom,
    gamepadDeadzone: typeof s.gamepadDeadzone === 'number' ? s.gamepadDeadzone : 0.55,
    metadataAuto: s.metadataAuto !== false,
    catalogEnabled: s.catalogEnabled !== false,
    gamepadNav: s.gamepadNav !== false,
    gameHints: s.gameHints !== false,
    padHomeExit: s.padHomeExit !== false,
    padLayout: PAD_LAYOUTS[s.padLayout] ? s.padLayout : 'xbox',
    padConfirm: s.padConfirm === 'b' ? 'b' : 'a',
    libraryLayout: s.libraryLayout === 'grid' ? 'grid' : 'hall',
    emulatorLabels: EMULATOR_LABELS
  };
}

function coverUrlFor(game) {
  // cover 只是库里的相对路径，文件可能没下载成功；
  // 不检查存在性的话，界面会拿到 404 的 dyimg 地址，主视觉和卡片会空一块。
  if (game.cover) {
    const p = path.join(coverDir, game.cover);
    if (fs.existsSync(p)) return `dyimg://local/?p=${encodeURIComponent(p)}`;
  }
  if (game.localCover && fs.existsSync(game.localCover)) {
    return `dyimg://local/?p=${encodeURIComponent(game.localCover)}`;
  }
  return null;
}

function decorate(g) {
  return Object.assign({}, g, {
    coverUrl: coverUrlFor(g),
    sizeText: null
  });
}

// ---------------------------------------------------------------- 外部游戏同步
function buildExternalGames() {
  const s = settingsStore.data;
  const out = [];

  // 六大平台 + 自定义清单：结果来自 Worker 扫描缓存，绝不在主线程做重活
  // 没有可用结果时返回 null，让同步跳过（避免误删统一库里已有的外部游戏）
  if (!sourceScanCache) return null;
  try {
    out.push(...sources.toLibraryGames(sourceScanCache));
  } catch (err) {
    console.warn('[sources] 平台扫描结果解析失败', err.message);
  }

  // 官方游戏目录：只有「未安装」的目录条目，封面来自官方 CDN，不含游戏文件
  if (s.catalogEnabled !== false) {
    try {
      out.push(...catalog.toGames(catalog.load(dataDir)));
    } catch (err) {
      console.warn('[catalog] 游戏目录读取失败', err.message);
    }
  }

  // 手动添加的本地游戏文件夹（「本地游戏」分类）
  try {
    // 用户手动「移出游戏库」的条目（按启动程序路径记），重新扫描也不会再冒出来
    const hiddenSet = new Set((s.hiddenLocal || []).map((x) => String(x).toLowerCase()));
    for (const dir of (s.localFolders || [])) {
      if (!dir || !fs.existsSync(dir)) continue;
      for (const g of scanLocalFolder(dir)) {
        if (hiddenSet.has(String(g.path).toLowerCase())) continue;
        out.push(g);
      }
    }
  } catch (err) {
    console.warn('[local] 本地游戏文件夹读取失败', err.message);
  }

  // 兼容旧版手动导入的快捷方式
  for (const p of (s.extraGames || [])) {
    if (!p || !fs.existsSync(p)) continue;
    const name = path.basename(p).replace(/\.(lnk|url|exe|bat)$/i, '');
    out.push({
      id: hashId('EXTRA|' + p.toLowerCase()),
      title: name, sortTitle: name, platform: 'windows', path: p, entry: null, size: 0,
      added: Date.now(), playtime: 0, playCount: 0, lastPlayed: 0,
      favorite: false, hidden: false, cover: null, localCover: null,
      source: path.dirname(p),
      external: 'extra'
    });
  }
  return out;
}

let syncing = false;
function syncExternalGames({ notify = false } = {}) {
  if (syncing) return { changed: false };
  syncing = true;
  try {
    const library = libraryStore.data;
    const ext = buildExternalGames();
    if (!ext) return { changed: false, total: (library.games || []).length, skipped: true };
    const keep = [];
    const extIds = new Set(ext.map((g) => g.id));
    let changed = false;

    const isExternal = (g) => g.external === 'steam' || g.external === 'extra' || g.external === 'local' ||
      String(g.external || '').startsWith('src:');
    const SYNC_FIELDS = ['title', 'path', 'size', 'appid', 'source', 'installed',
      'launch', 'note', 'external', 'sourceKey', 'nativeId', 'entry'];

    for (const g of library.games || []) {
      if (isExternal(g)) {
        // 来源里已经消失的游戏就移除；仍在的合并最新字段，但保留收藏/封面/时长
        if (!extIds.has(g.id)) { changed = true; continue; }
        const fresh = ext.find((x) => x.id === g.id);
        const merged = Object.assign({}, g);
        for (const k of SYNC_FIELDS) if (fresh && fresh[k] !== undefined) merged[k] = fresh[k];
        if (SYNC_FIELDS.some((k) => JSON.stringify(g[k]) !== JSON.stringify(merged[k]))) changed = true;
        keep.push(merged);
        continue;
      }
      keep.push(g);
    }

    const existing = new Set(keep.map((g) => g.id));
    for (const g of ext) {
      if (!existing.has(g.id)) { keep.push(g); changed = true; }
    }

    if (changed) {
      libraryStore.merge({ games: keep, scannedAt: library.scannedAt });
      if (notify) send('library:updated', { games: keep.map(decorate), scannedAt: library.scannedAt });
      fetchMissingCovers();
    }
    return { changed, total: keep.length };
  } finally {
    syncing = false;
  }
}

// ---------------------------------------------------------------- 扫描
async function runScan({ silent = false } = {}) {
  if (scanning) return { ok: false, error: '正在扫描中' };
  scanning = true;
  if (!silent) send('library:progress', { phase: 'start', message: '准备扫描游戏目录…' });

  try {
    const s = settingsStore.data;
    const roots = (s.gameRoots || []).filter(Boolean);
    const found = scanLibrary(roots, (msg) => send('library:progress', { phase: 'scan', message: msg }));

    // 平台连接器统一构造外部游戏（与 syncExternalGames 同源，避免重复条目）
    await ensureSourceScan(false);
    found.push(...(buildExternalGames() || []));

    // 合并历史数据（游玩时长/收藏/封面）
    const old = new Map((libraryStore.data.games || []).map((g) => [g.id, g]));
    const games = found.map((g) => {
      const prev = old.get(g.id);
      if (!prev) return g;
      return Object.assign({}, g, {
        added: prev.added || g.added,
        playtime: prev.playtime || 0,
        playCount: prev.playCount || 0,
        lastPlayed: prev.lastPlayed || 0,
        favorite: !!prev.favorite,
        hidden: !!prev.hidden,
        cover: prev.cover || null,
        localCover: prev.localCover || g.localCover,
        titleOverride: prev.titleOverride || null
      });
    }).map((g) => (g.titleOverride ? Object.assign(g, { title: g.titleOverride }) : g));

    // 自动汉化：只在词典有把握时才改名，原名存进 titleEn 供搜索
    if (s.hanhua !== false) {
      for (const g of games) {
        if (g.titleOverride) continue;
        hanhua.localize(g);
      }
    }

    libraryStore.merge({ games, scannedAt: Date.now(), version: 1 });
    send('library:updated', { games: games.map(decorate), scannedAt: Date.now() });
    send('library:progress', { phase: 'done', message: `扫描完成，共 ${games.length} 个游戏`, total: games.length });

    // 后台补封面（每次会话限量，避免长时间占用网络）
    coverSessionTried = 0;
    fetchMissingCovers();

    return { ok: true, count: games.length };
  } catch (err) {
    send('library:progress', { phase: 'error', message: '扫描失败：' + err.message });
    return { ok: false, error: err.message };
  } finally {
    scanning = false;
  }
}

let coverTaskRunning = false;
let coverSessionTried = 0;
const COVER_SESSION_LIMIT = 40;
const COVER_RETRY_MS = 7 * 24 * 3600 * 1000;

async function fetchMissingCovers(opts = {}) {
  if (coverTaskRunning) return;
  const force = opts.force === true;
  coverTaskRunning = true;
  try {
    const now = Date.now();
    const games = libraryStore.data.games
      .filter((g) => !g.cover && !g.localCover && !g.hidden
        && g.sourceKey !== 'catalog'
        && (force || !(g.coverTried && now - g.coverTried < COVER_RETRY_MS))
        && (force || coverSessionTried < COVER_SESSION_LIMIT))
      // Steam 封面走官方 CDN，快，优先补
      .sort((a, b) => (b.platform === 'STEAM' ? 1 : 0) - (a.platform === 'STEAM' ? 1 : 0));
    if (!games.length) {
      const left = libraryStore.data.games.filter((g) => !g.cover && !g.localCover && g.sourceKey !== 'catalog').length;
      send('covers:progress', { running: false, remaining: left });
      return;
    }
    send('covers:progress', { done: 0, total: games.length, running: true });
    const batch = force ? games : games.slice(0, COVER_SESSION_LIMIT);
    await covers.fetchAll(batch, coverDir, dataDir, (game, rel, done, total) => {
      if (game) {
        coverSessionTried += 1;
        if (!rel) game.coverTried = Date.now();
      }
      if (game && rel) {
        const all = libraryStore.data.games;
        const hit = all.find((x) => x.id === game.id);
        if (hit) {
          hit.cover = rel;
          libraryStore.save();
          send('game:cover', { id: game.id, coverUrl: coverUrlFor(hit) });
        }
      }
      if (done && total) send('covers:progress', { done, total, running: done < total });
    }, 6);
  } finally {
    coverTaskRunning = false;
    const left = libraryStore.data.games.filter((g) => !g.cover && !g.localCover && g.sourceKey !== 'catalog').length;
    libraryStore.save();
    send('covers:progress', { running: false, remaining: left });
  }
}

// ---------------------------------------------------------------- 元数据
let metaRunning = false;
async function fetchMetadata(limit = 8) {
  if (metaRunning || settingsStore.data.metadataAuto === false) return { done: 0, total: 0 };
  metaRunning = true;
  try {
    // 目录条目只有 AppID 没有本机文件，优先补它们的官方资料
    const games = (libraryStore.data.games || []).filter((g) => !g.hidden)
      .sort((a, b) => {
        const score = (g) => (g.sourceKey === 'catalog' && g.platform === 'STEAM' ? 1 : 0);
        return score(b) - score(a);
      });
    const res = await metadata.enrichGames(games, dataDir, coverDir, (game, r) => {
      const hit = (libraryStore.data.games || []).find((x) => x.id === game.id);
      if (!hit) return;
      if (r.metadata) {
        hit.metadata = r.metadata;
        send('metadata:updated', { id: hit.id, metadata: r.metadata });
      }
      if (r.cover && !hit.cover) {
        hit.cover = r.cover;
        send('game:cover', { id: hit.id, coverUrl: coverUrlFor(hit) });
      }
    }, limit);
    libraryStore.save();
    return res;
  } finally {
    metaRunning = false;
  }
}

// ---------------------------------------------------------------- 游戏中按键提示
// 模拟器窗口是原生子窗口，会盖住主窗口里的 HTML，所以提示放在独立的透明置顶小窗里。
let hintWindow = null;
let hintTimer = null;

/* ------------------------------------------------------------ 启动遮罩
 * 模拟器是独立 exe，窗口先于我们接管出现，用户会看到「模拟器窗口闪一下再被吸进客户端」。
 * 这里在启动期间盖一层置顶的启动页（只在游戏区，保留顶部返回条），
 * 接管完成后再撤掉，用户看到的就是：点开始 → 启动页 → 游戏画面。
 */
let launchCover = null;
let launchCoverTimer = null;

function launchCoverRect() {
  // 覆盖主窗口所在的整块显示器（而不是只盖客户端游戏区）：
  // 模拟器第一次弹出的窗口位置、尺寸都不受我们控制，常常跑到客户端矩形外面，
  // 只有整屏覆盖才能保证启动期间任何角落都看不到它。
  try {
    const d = screen.getDisplayMatching(mainWindow.getBounds());
    const b = d.bounds;
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  } catch { /* 取不到显示器信息就退回主窗口矩形 */ }
  const b = mainWindow.getContentBounds();
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

function positionLaunchCover() {
  if (!launchCover || launchCover.isDestroyed()) return;
  const r = launchCoverRect();
  try { launchCover.setBounds({ x: r.x, y: r.y, width: r.width, height: r.height }); } catch { /* noop */ }
}

function showLaunchCover(title) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const r = launchCoverRect();
  if (!launchCover || launchCover.isDestroyed()) {
    launchCover = new BrowserWindow({
      x: r.x, y: r.y, width: r.width, height: r.height,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      parent: mainWindow,
      backgroundColor: '#07070a',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    launchCover.setIgnoreMouseEvents(true);
    launchCover.setAlwaysOnTop(true, 'screen-saver');
    launchCover.loadFile(path.join(__dirname, '..', 'renderer', 'launch.html'), {
      hash: encodeURIComponent(title || '')
    });
    launchCover.once('ready-to-show', () => {
      if (!launchCover || launchCover.isDestroyed()) return;
      positionLaunchCover();
      try { launchCover.showInactive(); } catch { /* noop */ }
      // 调试：把遮罩自身截下来（不依赖屏幕截图，后台窗口也能验证）
      if (process.env.COVER_SHOT) {
        setTimeout(() => {
          if (!launchCover || launchCover.isDestroyed()) return;
          launchCover.webContents.capturePage().then((img) => {
            try { fs.writeFileSync(process.env.COVER_SHOT, img.toPNG()); } catch { /* noop */ }
            if (process.env.DY_DEBUG) console.log('[cover] captured');
          }).catch(() => {});
        }, 500);
      }
    });
    launchCover.on('closed', () => { launchCover = null; });
  } else {
    positionLaunchCover();
    try { if (!launchCover.isVisible()) launchCover.showInactive(); } catch { /* noop */ }
  }
  if (process.env.DY_DEBUG) console.log('[cover] show', title);
  // 兜底：万一托管一直没成功，20 秒后也要把遮罩撤掉
  clearTimeout(launchCoverTimer);
  launchCoverTimer = setTimeout(hideLaunchCover, 20000);
}

function hideLaunchCover() {
  if (process.env.DY_DEBUG && launchCover) console.log('[cover] hide');
  clearTimeout(launchCoverTimer);
  launchCoverTimer = null;
  if (launchCover && !launchCover.isDestroyed()) {
    try { launchCover.destroy(); } catch { /* noop */ }
    launchCover = null;
  }
}

function ensureHintWindow() {
  if (hintWindow && !hintWindow.isDestroyed()) return hintWindow;
  hintWindow = new BrowserWindow({
    width: 560,
    height: 96,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    parent: mainWindow,
    backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  hintWindow.setIgnoreMouseEvents(true, { forward: true });
  hintWindow.loadFile(path.join(__dirname, '..', 'renderer', 'hint.html'));
  hintWindow.on('closed', () => { hintWindow = null; });
  return hintWindow;
}

function positionHintWindow() {
  if (!hintWindow || hintWindow.isDestroyed()) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const b = mainWindow.getContentBounds();
  const [w, h] = hintWindow.getSize();
  hintWindow.setPosition(
    Math.round(b.x + b.width - w - 24),
    Math.round(b.y + b.height - h - 24),
    false
  );
}

function showGameHints(title) {
  if (settingsStore.get('gameHints', true) === false) return;
  const win = ensureHintWindow();
  positionHintWindow();
  const run = () => {
    win.webContents
      .executeJavaScript(`window.setHint && window.setHint(${JSON.stringify(String(title || ''))})`)
      .catch(() => {});
    try { win.showInactive(); } catch { /* noop */ }
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch { /* noop */ }
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', run);
  else run();
  // 常驻显示：用户在游戏里随时能看到按键提示，退出游戏时再隐藏
  clearTimeout(hintTimer);
  hintTimer = null;
}

function hideGameHints() {
  clearTimeout(hintTimer);
  hintTimer = null;
  if (hintWindow && !hintWindow.isDestroyed()) hintWindow.hide();
}

// ---------------------------------------------------------------- 按键说明
let helpWindow = null;
let helpQueryKey = '';

const HELP_FILE = path.join(__dirname, '..', 'renderer', 'help.html');

/** 按键说明窗口要跟着手柄布局走，这里把手柄上四个字母一起传进去 */
function helpQuery() {
  const s = settingsStore.data;
  const table = PAD_LAYOUTS[s.padLayout] || PAD_LAYOUTS.xbox;
  const confirm = s.padConfirm === 'b' ? 'b' : 'a';
  const byLetter = {};
  for (const [pos, letter] of Object.entries(table)) byLetter[letter] = pos;
  // 确认键固定按「字母」找物理位置：selected 为确认，另一个为返回
  const confirmLetter = confirm === 'b' ? 'B' : 'A';
  const cancelLetter = confirm === 'b' ? 'A' : 'B';
  return {
    south: table.south, east: table.east, west: table.west, north: table.north,
    confirm: confirmLetter, cancel: cancelLetter,
    confirmPos: byLetter[confirmLetter] || 'south',
    cancelPos: byLetter[cancelLetter] || 'east',
    homePos: byLetter.Y || 'north',
    favPos: byLetter.X || 'west'
  };
}

function helpKeyOf(q) {
  return `${q.south}${q.east}${q.west}${q.north}/${q.confirm}`;
}

function openHelpWindow() {
  const q = helpQuery();
  const key = helpKeyOf(q);
  if (helpWindow && !helpWindow.isDestroyed()) {
    // 布局改过就重载，别让用户看到旧的按键对照表
    if (helpQueryKey !== key) {
      helpQueryKey = key;
      helpWindow.loadFile(HELP_FILE, { query: q });
    }
    try { helpWindow.show(); helpWindow.focus(); } catch { /* noop */ }
    return { ok: true };
  }
  helpQueryKey = key;
  helpWindow = new BrowserWindow({
    width: 940,
    height: 700,
    minWidth: 720,
    minHeight: 520,
    parent: mainWindow,
    modal: false,
    show: false,
    frame: false,
    backgroundColor: '#0b0b10',
    resizable: true,
    alwaysOnTop: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  helpWindow.loadFile(HELP_FILE, { query: q });
  helpWindow.once('ready-to-show', () => {
    try { helpWindow.show(); helpWindow.focus(); } catch { /* noop */ }
  });
  helpWindow.on('closed', () => { helpWindow = null; helpQueryKey = ''; });
  return { ok: true };
}

ipcMain.handle('help:open', () => openHelpWindow());

// ---------------------------------------------------------------- 模拟器性能
function perfEntries() {
  const s = settingsStore.data;
  return emuperf.findConfigs(s.emulatorRoot, Object.assign({}, s.detectedEmulators, s.emulators));
}

/** 只允许操作我们自己扫描到的配置文件，避免渲染层传任意路径来写文件 */
function perfEntryOf(file) {
  if (!file) return null;
  const target = path.resolve(String(file)).toLowerCase();
  return perfEntries().find((e) => path.resolve(e.file).toLowerCase() === target) || null;
}

ipcMain.handle('perf:status', () => {
  const s = settingsStore.data;
  return emuperf.status(s.emulatorRoot, Object.assign({}, s.detectedEmulators, s.emulators));
});

ipcMain.handle('perf:apply', (e, { file, preset } = {}) => {
  const entry = perfEntryOf(file);
  if (!entry) return { ok: false, error: '这个配置文件不在可修改范围内' };
  const r = emuperf.apply(entry, preset);
  if (process.env.DY_DEBUG) console.log('[perf] apply', preset, JSON.stringify(r));
  return r;
});

ipcMain.handle('perf:restore', (e, { file } = {}) => {
  const entry = perfEntryOf(file);
  if (!entry) return { ok: false, error: '这个配置文件不在可修改范围内' };
  const r = emuperf.restore(entry);
  if (process.env.DY_DEBUG) console.log('[perf] restore', JSON.stringify(r));
  return r;
});

// ---------------------------------------------------------------- 金手指
let cheatWindow = null;
let cheatGameId = null;
let pendingCheat = null;

/** 等模拟器进程真正退出（RetroArch 退出时会把内存里的金手指状态写回 cht） */
function waitPidGone(pid, ms = 5000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (!pid || !win32.processAlive(pid) || Date.now() - t0 > ms) return resolve();
      setTimeout(tick, 120);
    };
    tick();
  });
}

/** 进程退出后再写金手指，否则会被 RetroArch 的退出保存覆盖 */
function flushPendingCheat() {
  if (!pendingCheat) return null;
  try {
    const target = cheatsLib.saveCht(pendingCheat);
    if (process.env.DY_DEBUG) {
      const back = fs.readFileSync(target, 'utf8');
      console.log('[cheats] flushed', path.basename(target), 'true', (back.match(/enable = "true"/g) || []).length);
    }
    pendingCheat = null;
    return target;
  } catch (err) {
    console.warn('[cheats] 写入失败', err.message);
    return null;
  }
}

function cheatContext() {
  const game = libraryStore.data.games.find((g) => g.id === cheatGameId);
  if (!game) return { ok: false, error: '找不到正在运行的游戏' };

  const s = settingsStore.data;
  const settings = Object.assign({}, s, {
    availableCores: listCores(Object.assign({}, s.detectedEmulators, s.emulators))
  });
  const plan = buildLaunch(game, settings);
  if (plan.error) return { ok: false, error: plan.error };
  if (plan.emulator !== 'retroarch') {
    return { ok: false, error: '这个模拟器暂时不支持金手指面板（目前支持 RetroArch 系）', emulator: plan.emulator };
  }

  const cheatRoot = path.join(path.dirname(plan.cmd), 'cheats');
  const romBase = path.basename(game.path).replace(/\.[^.]+$/, '');
  return { ok: true, game, plan, cheatRoot, romBase };
}

function openCheatWindow(gameId) {
  cheatGameId = gameId;
  if (cheatWindow && !cheatWindow.isDestroyed()) {
    try { cheatWindow.show(); cheatWindow.focus(); } catch { /* noop */ }
    return { ok: true };
  }
  cheatWindow = new BrowserWindow({
    width: 900,
    height: 680,
    minWidth: 680,
    minHeight: 480,
    parent: mainWindow,
    modal: false,
    show: false,
    frame: false,
    backgroundColor: '#0b0b10',
    resizable: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'cheat-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  cheatWindow.loadFile(path.join(__dirname, '..', 'renderer', 'cheats.html'));
  cheatWindow.once('ready-to-show', () => {
    try { cheatWindow.show(); cheatWindow.focus(); } catch { /* noop */ }
  });
  cheatWindow.on('closed', () => { cheatWindow = null; cheatGameId = null; });
  return { ok: true };
}

function inCheatRoot(root, file) {
  const r = path.resolve(root) + path.sep;
  const f = path.resolve(String(file || ''));
  return f.startsWith(r) && /\.cht$/i.test(f);
}

ipcMain.handle('cheats:open', (e, { id } = {}) => {
  if (!id) return { ok: false, error: '没有正在运行的游戏' };
  return openCheatWindow(id);
});

ipcMain.handle('cheats:info', () => {
  const ctx = cheatContext();
  if (!ctx.ok) return ctx;
  const { coreFolder, candidates } = cheatsLib.listCandidates({
    cheatRoot: ctx.cheatRoot,
    corePath: ctx.plan.core,
    title: ctx.game.title
  });
  const first = candidates[0] || null;
  const entries = first ? cheatsLib.parseCht(first.file) : [];
  return {
    ok: true,
    game: { id: ctx.game.id, title: ctx.game.title },
    core: path.basename(ctx.plan.core || '').replace(/_libretro\.dll$/i, ''),
    coreFolder,
    cheatRoot: ctx.cheatRoot,
    candidates,
    active: first ? first.file : null,
    entries
  };
});

ipcMain.handle('cheats:load', (e, { file } = {}) => {
  const ctx = cheatContext();
  if (!ctx.ok) return ctx;
  if (!inCheatRoot(ctx.cheatRoot, file)) return { ok: false, error: '只允许读取金手指目录里的 .cht 文件' };
  return { ok: true, entries: cheatsLib.parseCht(file) };
});

ipcMain.handle('cheats:save', (e, { file, enables } = {}) => {
  const blocked = gate();
  if (blocked) return blocked;
  const ctx = cheatContext();
  if (!ctx.ok) return ctx;
  if (!inCheatRoot(ctx.cheatRoot, file)) return { ok: false, error: '只允许读取金手指目录里的 .cht 文件' };
  const on = Object.values(enables || {}).filter(Boolean).length;
  if (process.env.DY_DEBUG) {
    console.log('[cheats] pending', path.basename(file), 'enabled', on, '/', Object.keys(enables || {}).length);
  }
  pendingCheat = {
    srcFile: file,
    enables: enables || {},
    cheatRoot: ctx.cheatRoot,
    coreFolder: cheatsLib.coreFolderName(ctx.cheatRoot, ctx.plan.core),
    romBase: ctx.romBase
  };
  return { ok: true, pending: true };
});

ipcMain.handle('cheats:openFolder', () => {
  const ctx = cheatContext();
  if (!ctx.ok) return ctx;
  shell.openPath(ctx.cheatRoot);
  return { ok: true };
});

ipcMain.handle('cheats:close', () => {
  if (cheatWindow && !cheatWindow.isDestroyed()) cheatWindow.close();
  return { ok: true };
});

ipcMain.handle('cheats:restart', async () => {
  const id = cheatGameId;
  if (cheatWindow && !cheatWindow.isDestroyed()) cheatWindow.close();

  if (!id) return { ok: false, error: '没有正在运行的游戏' };

  if (host && host.active) {
    send('game:restarting');
    const pid = host.pid;
    host.stop({ closeGame: true, quiet: true });
    await waitPidGone(pid, 6000);
  }
  const target = flushPendingCheat();
  send('game:relaunch', { id });
  return { ok: true, target };
});

// ---------------------------------------------------------------- 窗口
function createWindow() {
  const s = settingsStore.data;
  const bounds = s.windowBounds || { width: 1440, height: 900 };

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 1100,
    minHeight: 680,
    frame: false,
    show: false,
    useContentSize: true,
    // 苹果风格玻璃：Win11 交给系统画亚克力底，页面自身再用半透明面板叠一层毛玻璃。
    // 不设 transparent（会破坏模拟器窗口嵌入），只把底色设为全透明让材质透出来。
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',
    roundedCorners: true,
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  });

  // 正式版禁开发者工具：少一个现成的改包入口（按 isPackaged 判，--dev 参数绕不过）
  if (app.isPackaged && !shotMode) {
    mainWindow.webContents.on('devtools-opened', () => {
      try { mainWindow.webContents.closeDevTools(); } catch { /* noop */ }
    });
  }

  if (shotMode) {
    mainWindow.setContentSize(1440, 900);
    mainWindow.center();
  }

  Menu.setApplicationMenu(null);

  host = new GameHost(mainWindow, {
    status: (p) => {
      if (process.env.DY_DEBUG) console.log('[host]', Date.now(), JSON.stringify(p));
      send('game:hostStatus', p);
      if (p.phase === 'attached') {
        // 沉浸模式会把模拟器窗口铺满整屏，遮罩必须立刻撤掉，否则盖住游戏画面；
        // 内嵌模式稍等一帧再撤，避免露出还没画完的空白舞台。
        if (p.mode === 'immersive') hideLaunchCover();
        else setTimeout(hideLaunchCover, 450);
        showGameHints((host && host.title) || '');
      } else if (p.phase === 'fallback') {
        hideLaunchCover();
      }
    },
    ended: (p) => {
      if (process.env.DY_DEBUG) console.log('[host:end]', JSON.stringify(p));
      unregisterHostHotkey();
      hideGameHints();
      hideLaunchCover();
      send('game:hostEnded', p);
    }
  });
  // 拖拽 / 缩放窗口时 resize+move 会连发几十次，每次都 SetWindowPos 会让游戏画面抖，
  // 这里合并成一次尾随调用（80ms 内只处理最后一次）。
  let hostSyncTimer = null;
  const syncHostBox = () => {
    if (hostSyncTimer) return;
    hostSyncTimer = setTimeout(() => {
      hostSyncTimer = null;
      if (host) host.resize();
      positionHintWindow();
      positionLaunchCover();
    }, 80);
  };
  mainWindow.on('resize', syncHostBox);
  mainWindow.on('move', syncHostBox);
  mainWindow.on('resized', syncHostBox);
  mainWindow.on('moved', syncHostBox);

  if (shotMode && process.env.SHOT_ZOOM) {
    mainWindow.webContents.setZoomFactor(Number(process.env.SHOT_ZOOM) || 1);
  }

  const viewHash = shotMode ? (process.env.SHOT_VIEW || '') : '';
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), viewHash ? { hash: viewHash } : undefined);

  // F10 / F11 属于 Chromium 保留的系统键，页面 keydown 有时收不到。
  // 在 BrowserWindow 输入层提前接管，转成 IPC 交给渲染层，保证手柄/客厅环境可用。
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (shotMode && process.env.SHOT_KEYDEBUG && input.type === 'keyDown') {
      console.log('[key]', input.key, input.code, input.keyCode);
    }
    // 正式版屏蔽 F12 / Ctrl+Shift+I/J/C（Electron 默认会开 DevTools）
    if (app.isPackaged && input.type === 'keyDown') {
      const k = String(input.key || '').toUpperCase();
      const combo = input.control && input.shift && (k === 'I' || k === 'J' || k === 'C');
      if (k === 'F12' || combo) { event.preventDefault(); return; }
    }
    // 游戏托管中把全部按键交给模拟器，不抢 F10 / F11
    if (host && host.active) return;
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    if (input.key !== 'F10' && input.key !== 'F11') return;
    event.preventDefault();
    send('app:hotkey', { key: input.key });
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (settingsStore.get('startFullscreen') && !shotMode) {
      mainWindow.setFullScreen(true);
    }
    if (shotMode && process.env.SHOT_FULLSCREEN) {
      mainWindow.setFullScreen(true);
    }
    // 启动同步：来源扫描走 Worker，主线程不阻塞，热键和设置立即有响应
    if (!libraryStore.data.games.length) {
      setTimeout(() => runScan({ silent: false }), 900);
    } else {
      setTimeout(async () => {
        const hadCache = !!sourceScanCache;
        await ensureSourceScan(!hadCache);
        syncExternalGames({ notify: true });
        // 有旧缓存时再后台刷新一次，拿到平台最新安装状态
        if (hadCache) {
          await ensureSourceScan(true);
          syncExternalGames({ notify: true });
        }
      }, 900);
      setTimeout(() => fetchMissingCovers(), 2600);
      // 后台补一点简介 / 年份 / 官方封面（异步，不阻塞界面）
      setTimeout(() => fetchMetadata(12), 4200);
    }

    // 官方游戏目录：数据过期或封面不足时后台补齐；截图模式不跑，保证回归画面稳定
    if (!shotMode && settingsStore.get('catalogEnabled', true) !== false) {
      setTimeout(() => {
        const st = catalog.status(dataDir);
        const fresh = !st.offline && Date.now() - st.fetchedAt < 24 * 3600 * 1000;
        if (fresh && st.coverCount >= st.total * 0.6) return;
        refreshCatalogFlow({ quiet: true }).catch(() => {});
      }, 6500);
    }

    // 测试用：模拟按键后再截图
    if (shotMode && process.env.SHOT_KEYS) {
      const keys = process.env.SHOT_KEYS.split(',');
      let t = 2400;
      for (const key of keys) {
        const [k, times] = key.split('*');
        const n = Number(times || 1);
        for (let i = 0; i < n; i++) {
          setTimeout(() => {
            // F10 等功能键只给 keyCode 时，Chromium 有时不会派发到 renderer；
            // 补齐 DOM key / code 与 Windows 虚拟键码，保证 e.key === 'F10'
            const ev = { type: 'keyDown', keyCode: k };
            const fnum = /^F(\d{1,2})$/.exec(k);
            if (fnum) {
              const vk = 111 + Number(fnum[1]); // F1=112 ... F10=121
              Object.assign(ev, { key: k, code: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
            } else if (['Enter', 'Escape', 'Tab', 'Space', 'Backspace'].includes(k)) {
              Object.assign(ev, { key: k === 'Space' ? ' ' : k, code: k });
            }
            mainWindow.webContents.sendInputEvent(ev);
            mainWindow.webContents.sendInputEvent(Object.assign({}, ev, { type: 'keyUp' }));
          }, t);
          t += 260;
        }
      }
    }

    // 测试用：在正常模式下执行一段页面脚本（验证按钮等交互）
    if (!shotMode && process.env.AUTO_JS) {
      setTimeout(() => {
        mainWindow.webContents.executeJavaScript(process.env.AUTO_JS).catch((err) => {
          console.log('[auto:js] 失败', err.message);
        });
      }, Number(process.env.AUTO_JS_DELAY || 8000));
    }

    // 测试用：跳过文件选择对话框，按路径验证「添加本地游戏」+「本地游戏」分类
    if (!shotMode && process.env.AUTO_LOCAL_FOLDER) {
      setTimeout(async () => {
        try {
          const fns = await mainWindow.webContents.executeJavaScript(
            "typeof addLocalFolder + '|' + typeof handleHomeAction + '|' + typeof switchView"
          );
          console.log('[test] ui-fns', fns);
        } catch (err) { console.log('[test] ui-fns 检查失败', err.message); }
        const r = addLocalFolderPath(process.env.AUTO_LOCAL_FOLDER);
        console.log('[test] 本地文件夹', JSON.stringify(r));
        if (r.ok) {
          try { await mainWindow.webContents.executeJavaScript("switchView('local', 'all')"); }
          catch (err) { console.log('[test] 切换视图失败', err.message); }
        }
      }, Number(process.env.AUTO_LOCAL_FOLDER_DELAY || 3000));
    }

    // 测试用：跳过文件选择对话框，按路径验证「添加游戏程序(.exe)」
    if (!shotMode && process.env.AUTO_LOCAL_EXE) {
      setTimeout(async () => {
        const paths = String(process.env.AUTO_LOCAL_EXE).split('|').filter(Boolean);
        const r = addLocalExePaths(paths);
        console.log('[test] 添加exe', JSON.stringify(r));
        if (r.ok && r.added) {
          try { await mainWindow.webContents.executeJavaScript("switchView('local', 'all')"); }
          catch (err) { console.log('[test] 切换视图失败', err.message); }
        }
      }, Number(process.env.AUTO_LOCAL_EXE_DELAY || 3000));
    }

    // 测试用：自动启动一款游戏（不进入截图模式，保留真实窗口接管）
    if (!shotMode && process.env.AUTO_LAUNCH) {
      setTimeout(async () => {
        const q = String(process.env.AUTO_LAUNCH).toLowerCase();
        const g = libraryStore.data.games.find(
          (x) => String(x.title || '').toLowerCase().includes(q)
        );
        if (!g) { console.log('[test] 未找到游戏', q); return; }
        console.log('[test] 启动', g.title, g.id, g.platform);
        try {
          await mainWindow.webContents.executeJavaScript(
            `window.launchGame && window.launchGame(${JSON.stringify(g.id)})`
          );
        } catch (err) {
          console.log('[test] 启动失败', err.message);
        }
        if (process.env.AUTO_CHEATS) {
          setTimeout(() => {
            mainWindow.webContents
              .executeJavaScript('window.openCheats && window.openCheats()')
              .catch(() => {});
            if (process.env.AUTO_CHEAT_APPLY) {
              setTimeout(() => {
                if (!cheatWindow || cheatWindow.isDestroyed()) return;
                cheatWindow.webContents
                  .executeJavaScript(
                    "document.getElementById('allOn').click();" +
                    "setTimeout(function(){document.getElementById('apply').click();}, 400);"
                  )
                  .catch(() => {});
              }, Number(process.env.AUTO_CHEAT_APPLY_DELAY || 5000));
            }
          }, Number(process.env.AUTO_CHEATS_DELAY || 6000));
        }
      }, Number(process.env.AUTO_LAUNCH_DELAY || 3600));
    }

    if (shotMode && process.env.SHOT_JS) {
      // 仅截图模式：在截图前执行一段页面脚本，便于回归具体视图
      setTimeout(() => {
        mainWindow.webContents.executeJavaScript(process.env.SHOT_JS).catch((err) => {
          console.log('[shot:js] 失败', err.message);
        });
      }, Math.max(1200, Number(process.env.SHOT_DELAY || 4200) - 1600));
    }

    if (shotMode && process.env.SHOT_TRACE) {
      mainWindow.webContents.on('console-message', (_e, level, message) => {
        console.log('[renderer]', level, message);
      });
      setTimeout(() => {
        mainWindow.webContents.executeJavaScript(`
          window.__dyClassLog = [];
          window.__dyTrace = [];
          const _a = window.applyLivingRoom;
          window.applyLivingRoom = function (on) { window.__dyTrace.push('apply:' + on); return _a(on); };
          const _t = window.toggleLivingRoom;
          window.toggleLivingRoom = function (f) { window.__dyTrace.push('toggle:' + f); return _t(f); };
          const _s = window.saveSettings;
          window.saveSettings = function (p) {
            window.__dyTrace.push('save:start');
            return Promise.resolve(_s(p)).then(
              (r) => { window.__dyTrace.push('save:ok'); return r; },
              (e) => { window.__dyTrace.push('save:err:' + (e && e.message)); throw e; }
            );
          };
          window.addEventListener('unhandledrejection', (e) => window.__dyTrace.push('reject:' + (e.reason && e.reason.message)));
          new MutationObserver(() => window.__dyClassLog.push(document.body.className + ' @' + Math.round(performance.now())))
            .observe(document.body, { attributes: true, attributeFilter: ['class'] });
        `).catch((err) => console.log('[trace] 注入失败', err.message));
      }, 1500);
    }

    if (shotMode && process.env.SHOT_DEBUG) {
      setTimeout(async () => {
        try {
          const info = await mainWindow.webContents.executeJavaScript(
            `({ cls: document.body.className, bar: getComputedStyle(document.querySelector('.statusbar')).display, toast: (document.querySelector('.toast') || {}).textContent || '', tab: (document.querySelector('.set-tab.is-active') || {}).dataset || null, srcCards: document.querySelectorAll('.src-card').length, srcText: ((document.querySelector('#sourceGrid') || {}).textContent || '').slice(0, 160), rail: [...document.querySelectorAll('.rail-label')].map((e) => e.textContent + ':' + e.clientWidth + '/' + e.scrollWidth), log: window.__dyClassLog || [], trace: window.__dyTrace || [], fns: typeof window.toggleLivingRoom + '/' + typeof window.applyLivingRoom })`
          );
          console.log('[shot:debug]', JSON.stringify(info));
        } catch (err) {
          console.log('[shot:debug] 失败', err.message);
        }
      }, Math.max(500, Number(process.env.SHOT_DELAY || 4200) - 400));
    }

    if (shotMode && process.env.SHOT_HINT) {
      // 仅截图模式：验证游戏中按键提示浮层的渲染
      setTimeout(() => {
        showGameHints(process.env.SHOT_HINT === '1' ? '测试游戏 · 按键提示' : process.env.SHOT_HINT);
        setTimeout(async () => {
          try {
            const img = await hintWindow.webContents.capturePage();
            const p = path.join(dataDir, 'shot-hint.png');
            fs.writeFileSync(p, img.toPNG());
            console.log('[shot] 提示浮层已保存', p);
          } catch (err) {
            console.log('[shot:hint] 失败', err.message);
          }
        }, 900);
      }, Math.max(800, Number(process.env.SHOT_DELAY || 4200) - 2400));
    }

    if (shotMode) {
      const delay = Number(process.env.SHOT_DELAY || 4200);
      setTimeout(async () => {
        try {
          const img = await mainWindow.webContents.capturePage();
          fs.mkdirSync(path.dirname(shotTarget), { recursive: true });
          fs.writeFileSync(shotTarget, img.toPNG());
          console.log('[shot] 已保存', shotTarget);
        } catch (err) {
          console.error('[shot] 失败', err.message);
        }
        app.exit(0);
      }, delay);
    }
  });

  mainWindow.on('close', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen()) {
      settingsStore.set('windowBounds', mainWindow.getBounds());
    }
  });

  mainWindow.on('closed', () => {
    if (host) { host.release(); host = null; }
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------------------------------------------------------------- IPC
// ---------------------------------------------------------------- 在线更新
// 更新清单是一份很小的 JSON（放在官网），里面写最新版本号、更新说明和安装包地址。
// 安装包地址可以留空：留空时界面只提示「有新版本」，不提供下载按钮。
// 更新清单默认从 Gitee 仓库读（发版脚本会写 main/update-source.json）；
// 旧版本没有这个配置文件时，自动回退到官网那份。两个都连不上才报错。
let updateSource = {};
try {
  updateSource = JSON.parse(fs.readFileSync(path.join(__dirname, 'update-source.json'), 'utf8'));
} catch { /* 没配置就走回退 */ }
const GITEE_UPDATE_URL = updateSource.owner
  ? `https://gitee.com/${updateSource.owner}/${updateSource.repo}/raw/${updateSource.branch || 'master'}/update.json`
  : '';
const LEGACY_UPDATE_URL = 'https://dianyou-littlegame.app.workbuddy.host/update.json?sharecode=ZFC5Y6GK34';
const UPDATE_SOURCES = [process.env.DIANYOU_UPDATE_URL, GITEE_UPDATE_URL, LEGACY_UPDATE_URL].filter(Boolean);

function cmpVersion(a, b) {
  const pa = String(a).split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function fetchJson(url, redirects) {
  const hop = redirects || 0;
  return new Promise((resolve, reject) => {
    if (!/^https?:/i.test(url)) {
      const local = String(url).startsWith('file:') ? String(url).slice(7) : String(url);
      try { resolve(JSON.parse(fs.readFileSync(local, 'utf8'))); } catch (err) { reject(err); }
      return;
    }
    const lib = url.startsWith('http://') ? http : https;
    // 连不上时 socket 超时不会触发（TCP 握手阶段没有活动），必须自己兜一个硬超时
    let hardTimer = setTimeout(() => req.destroy(new Error('连接超时')), 8000);
    const done = () => { clearTimeout(hardTimer); hardTimer = null; };
    const req = lib.get(url, { headers: { 'User-Agent': 'DianYou/' + app.getVersion(), 'Cache-Control': 'no-cache' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hop < 3) {
        res.resume();
        resolve(fetchJson(new URL(res.headers.location, url).toString(), hop + 1));
        return;
      }
      done();
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 262144) req.destroy(new Error('更新清单过大'));
      });
      res.on('end', () => { try { resolve(JSON.parse(raw)); } catch (err) { reject(err); } });
    });
    req.on('error', (err) => { done(); reject(err); });
  });
}

ipcMain.handle('update:check', async () => {
  const current = app.getVersion();
  let info = null;
  let lastErr = null;
  // 逐个试更新源：Gitee 优先，官网那份兜底（老版本客户端也能看到新版）
  for (const url of UPDATE_SOURCES) {
    try {
      const got = await fetchJson(url);
      if (got && got.version) { info = got; break; }
    } catch (err) { lastErr = err; }
  }
  if (!info) return { ok: false, current, error: '连不上更新地址' + (lastErr ? '：' + lastErr.message : '') };
  const latest = String(info.version || '').trim();
  if (!latest) return { ok: false, current, error: '更新清单里没有版本号' };
  const parts = Array.isArray(info.parts)
    ? info.parts.filter((p) => p && /^https?:/i.test(String(p.url))).slice(0, 8)
    : [];
  return {
    ok: true,
    current,
    latest,
    newer: cmpVersion(latest, current) > 0,
    notes: Array.isArray(info.notes) ? info.notes.slice(0, 12) : [],
    url: typeof info.url === 'string' ? info.url.trim() : '',
    page: typeof info.page === 'string' ? info.page.trim() : '',
    size: Number(info.size) || 0,
    parts,
    name: String(info.name || ''),
    date: String(info.date || '')
  };
});

ipcMain.handle('update:openPage', async (e, url) => {
  if (!/^https?:/i.test(String(url || ''))) return { ok: false, error: '地址无效' };
  await shell.openExternal(String(url));
  return { ok: true };
});

let updateJob = null;

/**
 * 下载一个 URL 到 dest。
 * Gitee 附件会 302 跳到 CDN，所以必须跟随重定向；同时保留断点续传（Range）。
 */
function downloadOne(url, dest, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    if (!/^https?:/i.test(String(url || ''))) { reject(new Error('下载地址无效')); return; }
    const lib = String(url).startsWith('http://') ? http : https;
    const resumeAt = Number(o.resumeAt) || 0;
    const headers = { 'User-Agent': 'DianYou/' + app.getVersion() };
    if (resumeAt > 0) headers.Range = 'bytes=' + resumeAt + '-';
    let hardTimer = null;
    let idle = null;
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer); clearTimeout(idle);
      if (err) reject(err); else resolve();
    };
    const req = lib.get(url, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (o.hops || 0) < 5) {
        res.resume();
        clearTimeout(hardTimer);
        settled = true;
        downloadOne(new URL(res.headers.location, url).toString(), dest,
          Object.assign({}, o, { hops: (o.hops || 0) + 1, resumeAt: 0 }))
          .then(resolve, reject);
        return;
      }
      clearTimeout(hardTimer);
      const resuming = resumeAt > 0 && res.statusCode === 206;
      if (res.statusCode !== 200 && res.statusCode !== 206) {
        res.resume();
        done(new Error('HTTP ' + res.statusCode));
        return;
      }
      const base = resuming ? resumeAt : 0;
      const total = base + (Number(res.headers['content-length']) || 0);
      let got = base;
      const out = fs.createWriteStream(dest, resuming ? { flags: 'a' } : {});
      const bite = () => {
        clearTimeout(idle);
        idle = setTimeout(() => req.destroy(new Error('下载卡住，已停止')), 30000);
      };
      bite();
      res.on('data', (chunk) => {
        got += chunk.length;
        bite();
        if (o.onChunk) o.onChunk(got, total);
      });
      res.on('error', done);
      res.pipe(out);
      out.on('finish', () => out.close(() => done()));
      out.on('error', done);
    });
    hardTimer = setTimeout(() => req.destroy(new Error('连接超时')), 20000);
    req.on('error', done);
  });
}

ipcMain.handle('update:download', async (e, url, version, parts) => {
  if (updateJob) return { ok: false, error: '正在下载中，请稍等' };
  const list = Array.isArray(parts) ? parts.filter((p) => p && /^https?:/i.test(String(p.url))) : [];
  if (!list.length && !/^https?:/i.test(String(url || ''))) return { ok: false, error: '下载地址无效' };
  const dir = app.getPath('downloads');
  const name = 'dianyou-' + String(version || 'update').replace(/[^\w.\-]/g, '') + '-win64.zip';
  const target = path.join(dir, name);
  const tmp = target + '.part';
  updateJob = true;
  try {
    fs.mkdirSync(dir, { recursive: true });

    if (list.length) {
      // Gitee 单附件限 100MB，安装包被切成多卷：逐卷下载（每卷可续传），最后合成完整 zip
      const totalAll = list.reduce((a, p) => a + (Number(p.size) || 0), 0);
      let doneBytes = 0;
      const chunkFiles = [];
      for (let i = 0; i < list.length; i += 1) {
        const f = `${target}.p${i + 1}`;
        chunkFiles.push(f);
        let resume = 0;
        try { if (fs.existsSync(f)) resume = fs.statSync(f).size; } catch { resume = 0; }
        const expect = Number(list[i].size) || 0;
        if (expect && resume === expect) { doneBytes += resume; continue; }
        if (expect && resume > expect) { try { fs.unlinkSync(f); } catch { /* noop */ } resume = 0; }
        let last = 0;
        await downloadOne(list[i].url, f, {
          resumeAt: resume,
          onChunk: (got) => {
            const now = Date.now();
            if (now - last > 220) {
              last = now;
              send('update:progress', {
                received: doneBytes + got,
                total: totalAll,
                percent: totalAll ? Math.round(((doneBytes + got) / totalAll) * 100) : 0
              });
            }
          }
        });
        const actual = fs.statSync(f).size;
        if (expect && actual !== expect) throw new Error(`第 ${i + 1} 卷大小不对（${actual}/${expect}），点重试接着下`);
        doneBytes += actual;
      }
      const w = fs.openSync(tmp, 'w');
      const buf = Buffer.alloc(1 << 20);
      try {
        for (const f of chunkFiles) {
          const r = fs.openSync(f, 'r');
          let n;
          while ((n = fs.readSync(r, buf, 0, buf.length, null)) > 0) fs.writeSync(w, buf, 0, n);
          fs.closeSync(r);
        }
      } finally { fs.closeSync(w); }
      for (const f of chunkFiles) { try { fs.unlinkSync(f); } catch { /* noop */ } }
      send('update:progress', { received: doneBytes, total: doneBytes, percent: 100 });
    } else {
      // 单文件（老版本清单 / 直链），保留原来的续传行为
      let resumeAt = 0;
      try { if (fs.existsSync(tmp)) resumeAt = fs.statSync(tmp).size; } catch { resumeAt = 0; }
      let last = 0;
      await downloadOne(url, tmp, {
        resumeAt,
        onChunk: (got, total) => {
          const now = Date.now();
          if (now - last > 220) {
            last = now;
            send('update:progress', {
              received: got, total,
              percent: total ? Math.round((got / total) * 100) : 0
            });
          }
        }
      });
    }
    fs.renameSync(tmp, target);
    return { ok: true, path: target, name };
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* noop */ }
    return { ok: false, error: err.message || '下载失败' };
  } finally {
    updateJob = null;
  }
});

ipcMain.handle('app:info', () => {
  const s = settingsStore.data;
  return {
    version: app.getVersion(),
    name: '点游',
    nameEn: 'LittleGame',
    installDir,
    dataDir,
    coverDir,
    platforms: PLATFORMS,
    settings: publicSettings(),
    scannedAt: libraryStore.data.scannedAt,
    emulatorCount: Object.keys(s.detectedEmulators || {}).length,
    sourceDefs: sources.SOURCES
  };
});

// ---------------------------------------------------------------- 授权（账号 / 试用 / 激活）
function gate() {
  // 测试用：跳过试用锁，只在明确设置该变量时生效（发布包不带此环境变量）
  if (process.env.DIANYOU_TEST_UI) return null;
  // 与 IPC 包装层重复判一次：包装层被改掉时这里仍然拦得住
  if (!guard.verdict().ok) {
    return { ok: false, locked: true, tamper: true, error: guard.message() };
  }
  const m = license.mode(dataDir);
  if (m !== 'locked') return null;
  return { ok: false, locked: true, error: '试用已结束，请注册账号并激活完整版' };
}

ipcMain.handle('license:status', () => {
  try { license.touch(dataDir); } catch { /* noop */ }
  const g = guard.verdict();
  return {
    mode: g.ok ? license.mode(dataDir) : 'locked',
    remainingMs: g.ok ? license.remainingMs(dataDir) : 0,
    trialMs: license.TRIAL_MS,
    machineId: license.machineId(),
    email: license.state(dataDir).email,
    licenseEmail: license.state(dataDir).licenseEmail,
    tamper: !g.ok,
    blockReason: g.ok ? null : guard.message()
  };
});

ipcMain.handle('license:register', async (e, { email, password } = {}) => {
  const r = await license.register(dataDir, email, password);
  if (r.ok) send('license:updated', { mode: r.mode, remainingMs: r.remainingMs });
  return r;
});

ipcMain.handle('license:login', async (e, { email, password } = {}) => {
  const r = await license.login(dataDir, email, password);
  if (r.ok) {
    // 换机后登录：账号里买过的话，自动把本机补激活
    if (license.mode(dataDir) !== 'licensed') {
      const rb = await license.restoreOnThisMachine(dataDir);
      if (rb.ok) send('license:updated', { mode: 'licensed' });
    }
    send('license:updated', { mode: license.mode(dataDir), remainingMs: license.remainingMs(dataDir) });
  }
  return r;
});

ipcMain.handle('license:activate', async (e, { code } = {}) => {
  const r = await license.activate(dataDir, code);
  if (r.ok) send('license:updated', { mode: 'licensed' });
  return r;
});

ipcMain.handle('license:cloud', () => license.cloudInfo(dataDir));

ipcMain.handle('license:restore', async () => {
  const r = await license.restoreOnThisMachine(dataDir);
  if (r.ok) send('license:updated', { mode: 'licensed' });
  return r;
});

ipcMain.handle('library:get', () => ({
  games: (libraryStore.data.games || []).filter((g) => !g.hidden).map(decorate),
  scannedAt: libraryStore.data.scannedAt
}));

ipcMain.handle('library:scan', () => {
  const blocked = gate();
  if (blocked) return blocked;
  return runScan({ silent: false });
});

/** 统一的改名逻辑：单个改、批量改走同一套，保证拼音/封面/汉化字段一致 */
function applyRename(hit, raw) {
  const next = String(raw || '').trim().slice(0, 60);
  if (!next || next === hit.title) return false;
  hit.title = next;
  hit.titleOverride = next;   // 下次扫描不要把我的改名冲掉
  hit.coverTried = 0;         // 名字变了，允许按新名字重新找封面
  // 重命名后同步刷新拼音，旧拼音不能留着
  const pz = hanhua.pinyinOf(next);
  hit.py = pz.py;
  hit.pyShort = pz.pyShort;
  if (/[\u4e00-\u9fa5]/.test(next)) delete hit.titleEn;
  return true;
}

ipcMain.handle('library:update', (e, { id, patch }) => {
  const games = libraryStore.data.games;
  const hit = games.find((g) => g.id === id);
  if (!hit) return { ok: false };
  let renamed = false;
  if (patch && typeof patch === 'object') {
    for (const [k, v] of Object.entries(patch)) {
      if (['favorite', 'hidden', 'cover', 'title', 'playtime', 'metadata', 'installed'].includes(k)) {
        if (k === 'title') {
          renamed = applyRename(hit, v);
        } else {
          hit[k] = v;
        }
      }
    }
  }
  libraryStore.save();
  return { ok: true, game: decorate(hit), renamed };
});

/** 批量改名：一次提交多条 {id, title}，返回真正改动的 id，供随后自动搜海报 */
ipcMain.handle('library:renameBatch', (e, { items } = {}) => {
  const games = libraryStore.data.games || [];
  const byId = new Map(games.map((g) => [g.id, g]));
  const ids = [];
  for (const it of Array.isArray(items) ? items : []) {
    const hit = it && byId.get(String(it.id));
    if (!hit) continue;
    if (applyRename(hit, it.title)) ids.push(hit.id);
  }
  if (ids.length) {
    libraryStore.save();
    send('library:updated', { games: games.map(decorate), scannedAt: libraryStore.data.scannedAt });
  }
  return { ok: true, renamed: ids.length, ids };
});

/** 给指定的一批游戏联网找海报（批量改名后自动调用；只补没有封面的） */
ipcMain.handle('covers:fetchFor', async (e, ids) => {
  const set = new Set((Array.isArray(ids) ? ids : []).map(String));
  const games = (libraryStore.data.games || [])
    .filter((g) => set.has(g.id) && !g.cover && !g.localCover);
  if (!games.length) return { ok: true, total: 0, added: 0 };
  ensureAppList();
  send('covers:progress', { done: 0, total: games.length, running: true });
  let added = 0;
  try {
    await covers.fetchAll(games, coverDir, dataDir, (game, rel, done, total) => {
      if (game && rel) {
        const hit = (libraryStore.data.games || []).find((x) => x.id === game.id);
        if (hit) {
          hit.cover = rel;
          hit.coverTried = 0;
          added += 1;
          libraryStore.save();
          send('game:cover', { id: hit.id, coverUrl: coverUrlFor(hit) });
        }
      } else if (game) {
        game.coverTried = Date.now();
      }
      if (done && total) send('covers:progress', { done, total, running: done < total });
    }, 4);
  } finally {
    libraryStore.save();
    const left = libraryStore.data.games.filter((g) => !g.cover && !g.localCover && g.sourceKey !== 'catalog').length;
    send('covers:progress', { running: false, remaining: left });
  }
  return { ok: true, total: games.length, added };
});


ipcMain.handle('game:launch', async (e, id) => {
  const blocked = gate();
  if (blocked) return blocked;
  const games = libraryStore.data.games;
  const game = games.find((g) => g.id === id);
  if (!game) return { ok: false, error: '找不到该游戏' };

  const s = settingsStore.data;
  const settings = Object.assign({}, s, { availableCores: listCores(Object.assign({}, s.detectedEmulators, s.emulators)) });
  // 用户手动指定过启动程序的，用它覆盖自动识别的路径
  const launchView = game.launchPath
    ? Object.assign({}, game, { path: game.launchPath, entry: null })
    : game;
  const plan = buildLaunch(launchView, settings);
  if (plan.error) return { ok: false, error: plan.error, plan };

  // 只有自己 spawn 出来的模拟器才能接管窗口；steam:// 与 .lnk 由系统代启动，保持独立窗口
  let mode = s.launchMode || 'embed';
  // Qt 系模拟器（DuckStation / PCSX2 / PPSSPP / RPCS3）的画面是 Qt 自己管理的，
  // 被 SetParent 成子窗口后只剩黑屏；这类自动改用「沉浸全屏」，画面正常、Alt+Q 返回。
  const QT_EMUS = ['duckstation', 'pcsx2', 'ppsspp', 'rpcs3'];
  // 原生 PC 游戏同理，而且更彻底：Unity / Unreal 的 D3D 交换链在 SetParent 之后不再呈现，
  // 表现为「进游戏有声音、舞台全黑」（实测《茶杯头》《胡闹厨房2》都是这样）。
  // 这类不再嵌入客户端，直接走沉浸全屏；设置里明确选「独立窗口」的仍然照做。
  const PC_DIRECT = ['direct', 'launcher'];
  const forceImmersive = QT_EMUS.includes(plan.emulator) || PC_DIRECT.includes(plan.emulator);
  if (mode === 'embed' && forceImmersive) mode = 'immersive';
  const canHost = plan.kind === 'spawn' && mode !== 'window' && win32.available() && !!host && !shotMode;
  if (host && host.active) host.stop({ closeGame: true, quiet: true });
  const baseline = canHost ? win32.hwndSet() : new Set();

  // 必须在 spawn 之前就把启动页画好：模拟器窗口冒出来与遮罩加载之间不能有空窗。
  // 真正压住「窗口弹出」的是 gamehost 的离屏处理，遮罩负责让用户看到的是启动页。
  if (canHost) showLaunchCover(game.title);

  const res = await launchGame(launchView, settings);
  if (res.error) { hideLaunchCover(); return { ok: false, error: res.error, plan }; }

  const started = Date.now();
  game.playCount = (game.playCount || 0) + 1;
  game.lastPlayed = started;
  libraryStore.save();
  send('game:started', { id, title: game.title, platform: game.platform, coverUrl: coverUrlFor(game) });

  let launchCrashed = false;
  if (res.child) {
    running.set(res.child.pid, { id, started });
    res.child.on('exit', () => {
      const rec = running.get(res.child.pid);
      if (!rec) return;
      running.delete(res.child.pid);
      // 启动 3.5 秒内就退出且还没接管到窗口 = 模拟器自己崩了（例如 .NET 的 0xe0434352）。
      // 停止「等待模拟器窗口」，明确告知用户，而不是让舞台空等 24 秒。
      if (Date.now() - rec.started < 3500 && canHost && host && !host.session) {
        launchCrashed = true;
        try { host.release(true); } catch { /* noop */ }
        send('game:hostEnded', { reason: 'crashed' });
      }
      const mins = Math.max(1, Math.round((Date.now() - rec.started) / 60000));
      const g = libraryStore.data.games.find((x) => x.id === rec.id);
      if (g) {
        g.playtime = (g.playtime || 0) + mins;
        libraryStore.save();
        send('game:exited', { id: rec.id, playtime: g.playtime });
      }
    });
  } else {
    // 通过 shell 打开的快捷方式（.lnk），5 分钟后按 5 分钟计
    setTimeout(() => {
      const g = libraryStore.data.games.find((x) => x.id === id);
      if (g) {
        g.playtime = (g.playtime || 0) + 5;
        libraryStore.save();
        send('game:exited', { id, playtime: g.playtime });
      }
    }, 5 * 60 * 1000);
  }

  let hosting = false;
  if (canHost && res.pid) {
    hosting = true;
    registerHostHotkey();
    const opt = {
      pid: res.pid,
      child: res.child || null,
      mode,
      title: game.title,
      exeDir: plan.cmd ? path.dirname(plan.cmd).toLowerCase() : '',
      baseline
    };
    // 稍晚一点启动，确保渲染层已收到本次 launch 的返回值
    setTimeout(() => { if (host && !launchCrashed) host.start(opt); }, 160);
  }

  return {
    ok: true, plan, emulator: plan.emulator, core: plan.core || null,
    hosting, mode: hosting ? mode : 'window'
  };
});

ipcMain.handle('game:hostBack', () => {
  if (host) host.stop({ closeGame: true });
  else send('game:hostEnded', { reason: 'stopped' });
  return { ok: true };
});

ipcMain.handle('game:hostPop', () => {
  if (host && host.active) host.popOut();
  else send('game:hostEnded', { reason: 'popped' });
  return { ok: true };
});

ipcMain.handle('game:hostState', () => ({
  active: !!(host && host.active),
  mode: host ? host.mode : 'window',
  supported: win32.available()
}));

ipcMain.handle('game:reveal', (e, id) => {
  const game = libraryStore.data.games.find((g) => g.id === id);
  if (!game) return { ok: false };
  const target = game.entry || game.path;
  if (!target || !fs.existsSync(target)) {
    return { ok: false, error: '这是游戏目录条目，本机还没有游戏文件' };
  }
  shell.showItemInFolder(target);
  return { ok: true };
});

ipcMain.handle('game:remove', (e, id, opts = {}) => {
  const remember = opts.remember !== false;
  const game = libraryStore.data.games.find((g) => g.id === id);
  if (!game) return { ok: false };
  if (game.external === 'local') {
    // 记住路径，重新扫描时不再加回来（只从游戏库里删除，磁盘上的文件不动）
    if (remember) {
      const list = new Set(settingsStore.get('hiddenLocal', []) || []);
      list.add(game.path);
      if (game.launchPath) list.add(game.launchPath);
      settingsStore.set('hiddenLocal', [...list]);
    }
  } else if (game.external === 'extra') {
    if (remember) {
      settingsStore.set('extraGames', (settingsStore.get('extraGames', []) || []).filter((p) => p !== game.path));
    }
  } else {
    return { ok: false, error: '这类条目来自平台扫描，不能移出游戏库' };
  }
  const all = libraryStore.data.games.filter((g) => g.id !== id);
  libraryStore.merge({ games: all });
  send('library:updated', { games: all.map(decorate), scannedAt: libraryStore.data.scannedAt });
  return { ok: true, total: all.length };
});

ipcMain.handle('game:pickExe', async (e, id) => {
  const game = libraryStore.data.games.find((g) => g.id === id);
  if (!game) return { ok: false };
  const base = game.entry && fs.existsSync(game.entry) ? game.entry : path.dirname(game.path || '');
  const r = await dialog.showOpenDialog(mainWindow, {
    title: `为《${game.title}》指定启动程序`,
    defaultPath: fs.existsSync(base) ? base : undefined,
    filters: [{ name: '可启动程序', extensions: ['exe', 'bat', 'cmd', 'lnk', 'url'] }],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const picked = r.filePaths[0];
  // 存成 launchPath（而不是改 path）：重新扫描时 id/条目不变，手选的主程序也不会被覆盖
  game.launchPath = picked;
  libraryStore.merge({ games: libraryStore.data.games });
  send('library:updated', { games: libraryStore.data.games.map(decorate), scannedAt: libraryStore.data.scannedAt });
  return { ok: true, path: picked };
});

ipcMain.handle('game:pickCover', async (e, id) => {
  const game = libraryStore.data.games.find((g) => g.id === id);
  if (!game) return { ok: false };
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择封面图片',
    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const src = r.filePaths[0];
  const ext = path.extname(src).toLowerCase() || '.jpg';
  const rel = `custom/${game.id}${ext}`;
  const dest = path.join(coverDir, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  game.cover = rel;
  game.localCover = null;
  libraryStore.save();
  return { ok: true, coverUrl: coverUrlFor(game) };
});

ipcMain.handle('settings:save', (e, patch) => {
  const allow = ['gameRoots', 'emulatorRoot', 'emulators', 'platformEmulator', 'platformCore',
    'platformArgs', 'accent', 'backdropBlur', 'startFullscreen', 'soundEnabled', 'sfxVolume', 'launchMode',
    'livingRoom', 'gamepadDeadzone', 'metadataAuto', 'catalogEnabled',
    'gamepadNav', 'gameHints', 'libraryLayout', 'padHomeExit', 'hanhua',
    'padLayout', 'padConfirm'];
  const clean = {};
  for (const [k, v] of Object.entries(patch || {})) if (allow.includes(k)) clean[k] = v;
  // 手柄布局只接受已知方案，避免脏值让界面拿到 undefined 字母
  if ('padLayout' in clean && !PAD_LAYOUTS[clean.padLayout]) delete clean.padLayout;
  if ('padConfirm' in clean) clean.padConfirm = clean.padConfirm === 'b' ? 'b' : 'a';
  if ('gamepadDeadzone' in clean) {
    const dz = Number(clean.gamepadDeadzone);
    clean.gamepadDeadzone = Number.isFinite(dz) ? Math.min(0.95, Math.max(0.1, dz)) : 0.55;
  }
  settingsStore.merge(clean);
  if ('emulatorRoot' in clean || 'emulators' in clean) refreshDetected();
  return { ok: true, settings: publicSettings() };
});

ipcMain.handle('emulators:refresh', () => {
  const { detected, cores } = refreshDetected();
  return { detected, cores, labels: EMULATOR_LABELS };
});

ipcMain.handle('import:steam', async () => {
  settingsStore.set('importSteam', true);
  await ensureSourceScan(true);
  const r = syncExternalGames({ notify: true });
  return { ok: true, count: r.total, added: r.changed };
});

// 按路径添加一个本地游戏文件夹（对话框入口与自动化测试共用同一套逻辑）
function hiddenLocalSet() {
  return new Set((settingsStore.get('hiddenLocal', []) || []).map((x) => String(x).toLowerCase()));
}

/** 把一批本地游戏并进游戏库（保留收藏 / 时长 / 封面 / 改过的名字），返回合并结果 */
function mergeLocalGames(found) {
  const old2 = new Map((libraryStore.data.games || []).map((g) => [g.id, g]));
  const merged = found.map((g) => {
    const prev = old2.get(g.id);
    if (!prev) return g;
    return Object.assign({}, g, {
      added: prev.added || g.added,
      playtime: prev.playtime || 0, playCount: prev.playCount || 0,
      lastPlayed: prev.lastPlayed || 0,
      favorite: !!prev.favorite, hidden: !!prev.hidden,
      cover: prev.cover || null, localCover: prev.localCover || g.localCover,
      titleOverride: prev.titleOverride || null,
      launchPath: prev.launchPath || null
    });
  }).map((g) => (g.titleOverride ? Object.assign(g, { title: g.titleOverride }) : g));
  const keep = (libraryStore.data.games || []).filter((g) => g.external !== 'local' || !(found.some((x) => x.id === g.id)));
  const all = keep.concat(merged.filter((g) => !keep.some((x) => x.id === g.id)));
  libraryStore.merge({ games: all, scannedAt: libraryStore.data.scannedAt });
  send('library:updated', { games: all.map(decorate), scannedAt: libraryStore.data.scannedAt });
  return { merged, all };
}

function addLocalFolderPath(dir) {
  if (!dir || !fs.existsSync(dir)) return { ok: false };
  // 立即扫描该文件夹并合并进游戏库（保留收藏 / 时长 / 封面）
  // 扫描器只会把「真正的启动程序」当游戏，安装器/运行库/说明文件会被跳过
  const found = scanLocalFolder(dir, (msg) => send('library:progress', { phase: 'scan', message: msg }))
    .filter((g) => !hiddenLocalSet().has(String(g.path).toLowerCase()));
  if (!found.length) {
    return { ok: true, dir, added: 0, total: (libraryStore.data.games || []).length };
  }
  const list = new Set(settingsStore.get('localFolders', []) || []);
  list.add(dir);
  settingsStore.set('localFolders', [...list]);
  const { merged, all } = mergeLocalGames(found);
  return { ok: true, dir, added: merged.length, total: all.length };
}

/** 用户直接点选启动程序（1 个或多个 exe / 快捷方式）→ 记进 extraGames 直接入库 */
function addLocalExePaths(paths) {
  const list = new Set(settingsStore.get('extraGames', []) || []);
  const fresh = [];
  for (const p of (paths || [])) {
    if (!p || !fs.existsSync(p) || !/\.(exe|lnk|bat|cmd)$/i.test(p)) continue;
    const key = String(p).toLowerCase();
    if (hiddenLocalSet().has(key) || list.has(p)) continue;
    list.add(p);
    // 与 buildExternalGames 的 extraGames 条目同 id（'EXTRA|' + 小写路径），
    // 否则下次 syncExternalGames 重建时会当成「来源消失」被清掉
    const name = path.basename(p).replace(/\.(lnk|url|exe|bat|cmd)$/i, '');
    const title = cleanTitle(name);
    fresh.push({
      id: hashId('EXTRA|' + key),
      title, sortTitle: title, platform: 'windows', path: p, entry: null, size: 0,
      added: Date.now(), playtime: 0, playCount: 0, lastPlayed: 0,
      favorite: false, hidden: false, cover: null, localCover: null,
      source: path.dirname(p), external: 'local'
    });
  }
  if (!fresh.length) return { ok: true, added: 0, total: (libraryStore.data.games || []).length };
  settingsStore.set('extraGames', [...list]);
  const { merged, all } = mergeLocalGames(fresh);
  return { ok: true, added: merged.length, total: all.length, titles: merged.map((g) => g.title) };
}

ipcMain.handle('library:addLocalExe', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择游戏启动程序（可多选）',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '游戏启动程序', extensions: ['exe', 'lnk', 'bat', 'cmd'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  return addLocalExePaths(r.filePaths);
});

ipcMain.handle('library:addLocalFolder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择本地游戏文件夹（自动识别游戏启动程序）',
    properties: ['openDirectory']
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  return addLocalFolderPath(r.filePaths[0]);
});

ipcMain.handle('library:removeLocalFolder', async (e, { dir } = {}) => {
  if (!dir) return { ok: false };
  const list = (settingsStore.get('localFolders', []) || []).filter((x) => x !== dir);
  settingsStore.set('localFolders', list);
  // 路径归一化后按「是否在该目录下」判断，兼容合集目录里子文件夹的游戏
  const root = String(dir).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase() + '/';
  const inside = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase().startsWith(root);
  const before = (libraryStore.data.games || []).length;
  const all = (libraryStore.data.games || []).filter((g) =>
    !(g.external === 'local' && (inside(g.path) || inside(g.launchPath) || inside(g.source))));
  libraryStore.merge({ games: all });
  send('library:updated', { games: all.map(decorate), scannedAt: libraryStore.data.scannedAt });
  return { ok: true, total: all.length, removed: before - all.length };
});

ipcMain.handle('import:shortcuts', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择游戏快捷方式或程序（可多选）',
    filters: [{ name: '游戏', extensions: ['lnk', 'url', 'exe', 'bat'] }],
    properties: ['openFile', 'multiSelections']
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  const list = new Set(settingsStore.get('extraGames', []));
  for (const p of r.filePaths) list.add(p);
  settingsStore.set('extraGames', [...list]);
  const res = syncExternalGames({ notify: true });
  return { ok: true, added: r.filePaths.length, count: res.total };
});

ipcMain.handle('import:info', () => {
  const steam = scanSteamGames();
  return {
    steamRoot: steam.steamRoot,
    steamCount: steam.games.length,
    extraCount: (settingsStore.get('extraGames', []) || []).length
  };
});

// ---------------------------------------------------------------- 平台连接器
let sourceStatusCache = null;

function buildSourceStatusData(st) {
  const list = {};
  for (const [k, v] of Object.entries(st || {})) {
    list[k] = {
      key: v.key, label: v.label, platform: v.platform, color: v.color,
      capability: v.capability, hint: v.hint, credentials: v.credentials,
      enabled: v.enabled, root: v.root, note: v.note,
      total: v.total, installed: v.installed, notInstalled: v.notInstalled
    };
  }
  const data = { list, defs: sources.SOURCES, customCount: (settingsStore.get('customLibrary', []) || []).length };
  if (!Object.keys(list).length) {
    // Worker 还没扫完 / 扫描失败时，也要保证连接页有完整卡片可操作
    for (const def of sources.SOURCES) {
      list[def.key] = Object.assign({}, def, {
        enabled: sources.isEnabled(settingsStore.data, def.key),
        root: '', note: '正在后台检测本机…', total: 0, installed: 0, notInstalled: 0
      });
    }
    list.custom = {
      key: 'custom', label: '自定义清单', platform: 'windows', color: '#8fbf7f',
      capability: '已安装 + 未安装', credentials: false, enabled: true,
      root: '', note: '', total: 0, installed: 0, notInstalled: 0
    };
  }
  return data;
}

async function sourceStatus(force = false) {
  if (!force && sourceStatusCache && Date.now() - sourceStatusCache.at < 30000) {
    return sourceStatusCache.data;
  }
  // 最多等 Worker 1.2 秒；超时先返回占位卡片，扫描完成后由 sources:updated 推送刷新
  if (force || !sourceScanCache) {
    await Promise.race([
      ensureSourceScan(force),
      new Promise((r) => setTimeout(() => r(null), 1200))
    ]);
  }
  const data = buildSourceStatusData(sourceScanCache || {});
  sourceStatusCache = { at: Date.now(), data };
  return data;
}

ipcMain.handle('sources:status', async (e, { force } = {}) => sourceStatus(!!force));

ipcMain.handle('sources:save', (e, patch) => {
  const cur = Object.assign({}, settingsStore.get('sources', {}) || {});
  for (const [k, v] of Object.entries(patch || {})) {
    cur[k] = Object.assign({}, cur[k] || {}, v);
  }
  settingsStore.set('sources', cur);
  sourceStatusCache = null;
  sourceScanCache = null;
  return { ok: true, settings: publicSettings() };
});

ipcMain.handle('sources:sync', async () => {
  const s = settingsStore.data;
  const cfg = (s.sources && s.sources.steam) || {};
  let cloud = { games: [], error: '' };
  if (cfg.apiKey && cfg.steamId) {
    cloud = await require('./sources/steam').refreshOwned(cfg);
    if (cloud.games.length) {
      const all = Object.assign({}, s.sources, {
        steam: Object.assign({}, cfg, {
          ownedCache: { games: cloud.games, updatedAt: Date.now() }, lastError: ''
        })
      });
      settingsStore.set('sources', all);
    } else if (cloud.error) {
      const all = Object.assign({}, s.sources, { steam: Object.assign({}, cfg, { lastError: cloud.error }) });
      settingsStore.set('sources', all);
    }
  }
  await ensureSourceScan(true);
  const r = syncExternalGames({ notify: true });
  sourceStatusCache = null;
  return { ok: true, total: r.total, changed: r.changed, cloudCount: cloud.games.length, cloudError: cloud.error };
});

ipcMain.handle('sources:importList', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择游戏清单（CSV 或 JSON）',
    filters: [{ name: '游戏清单', extensions: ['csv', 'json', 'txt'] }],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const file = r.filePaths[0];
  let parsed = sources.parseList(fs.readFileSync(file, 'utf8'), file);
  if (!parsed.ok) {
    try { parsed = sources.parseList(new TextDecoder('gbk').decode(fs.readFileSync(file)), file); }
    catch { /* 保留原错误 */ }
  }
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const list = settingsStore.get('customLibrary', []) || [];
  const map = new Map(list.map((x) => [String(x.title).toLowerCase(), x]));
  for (const row of parsed.rows) map.set(String(row.title).toLowerCase(), row);
  settingsStore.set('customLibrary', [...map.values()]);
  sourceScanCache = null;
  sourceStatusCache = null;
  await ensureSourceScan(true);
  const res = syncExternalGames({ notify: true });
  return { ok: true, added: parsed.rows.length, total: res.total };
});

ipcMain.handle('sources:template', () => {
  const p = path.join(dataDir, '游戏清单模板.csv');
  fs.writeFileSync(p, '\uFEFF' + sources.TEMPLATE_CSV, 'utf8');
  shell.showItemInFolder(p);
  return { ok: true, path: p };
});

ipcMain.handle('sources:clearList', async () => {
  settingsStore.set('customLibrary', []);
  sourceScanCache = null;
  sourceStatusCache = null;
  await ensureSourceScan(true);
  const res = syncExternalGames({ notify: true });
  return { ok: true, total: res.total };
});

// ---------------------------------------------------------------- 官方游戏目录
let catalogBusy = false;
function catalogStatus() {
  return Object.assign(
    { enabled: settingsStore.get('catalogEnabled', true) !== false },
    catalog.status(dataDir)
  );
}

/** 刷新官方目录 → 合并进统一库 → 后台下载官方封面（全程异步，不阻塞界面） */
async function refreshCatalogFlow({ quiet = false } = {}) {
  if (catalogBusy) return { ok: false, busy: true };
  catalogBusy = true;
  try {
    if (!quiet) send('catalog:progress', { phase: 'fetch', message: '正在读取 Steam 官方商店目录…' });
    await catalog.refresh(dataDir, (p) => { if (!quiet) send('catalog:progress', p); });
    await ensureSourceScan(false);
    const sync = syncExternalGames({ notify: true });
    const res = await catalog.downloadCovers(
      dataDir, coverDir,
      (p) => { if (!quiet && p.phase === 'covers') send('catalog:progress', p); },
      ({ id, rel }) => {
        const g = (libraryStore.data.games || []).find((x) => x.id === id);
        if (!g) return;
        g.cover = rel;
        send('game:cover', { id, coverUrl: coverUrlFor(g) });
      }
    );
    libraryStore.save();
    if (!quiet) send('catalog:progress', {
      phase: 'done',
      message: `完成：新增 ${res.added} 张官方封面，统一库共 ${sync.total} 个游戏`
    });
    return Object.assign({ ok: true, libraryTotal: sync.total, added: res.added }, catalogStatus());
  } catch (err) {
    console.warn('[catalog] 刷新失败', err.message);
    if (!quiet) send('catalog:progress', { phase: 'error', message: '目录刷新失败：' + err.message });
    return { ok: false, error: err.message };
  } finally {
    catalogBusy = false;
  }
}

ipcMain.handle('catalog:status', () => catalogStatus());
ipcMain.handle('catalog:refresh', () => refreshCatalogFlow());
ipcMain.handle('catalog:toggle', async (e, { enabled } = {}) => {
  const on = !!enabled;
  settingsStore.set('catalogEnabled', on);
  await ensureSourceScan(false);
  const r = syncExternalGames({ notify: true });
  return { ok: true, enabled: on, total: r.total };
});

// ---------------------------------------------------------------- 元数据
ipcMain.handle('metadata:refresh', async (e, { id, limit } = {}) => {
  if (id) {
    const g = (libraryStore.data.games || []).find((x) => x.id === id);
    if (!g) return { ok: false, error: '找不到游戏' };
    const r = await metadata.fetchFor(g, dataDir, coverDir, { force: true });
    if (r.metadata) g.metadata = r.metadata;
    if (r.cover && !g.cover) g.cover = r.cover;
    libraryStore.save();
    if (r.metadata) send('metadata:updated', { id, metadata: r.metadata });
    if (r.cover) send('game:cover', { id, coverUrl: coverUrlFor(g) });
    return { ok: true, metadata: g.metadata || null, coverUrl: coverUrlFor(g) };
  }
  const res = await fetchMetadata(limit || 20);
  return Object.assign({ ok: true }, res);
});

ipcMain.handle('metadata:save', (e, { id, patch } = {}) => {
  const g = (libraryStore.data.games || []).find((x) => x.id === id);
  if (!g) return { ok: false };
  const allow = ['description', 'year', 'developer', 'publisher', 'genres', 'score'];
  const clean = {};
  for (const [k, v] of Object.entries(patch || {})) if (allow.includes(k)) clean[k] = String(v || '');
  g.metadata = Object.assign({}, g.metadata || {}, clean, { origin: '手动填写', updatedAt: Date.now() });
  libraryStore.save();
  send('metadata:updated', { id, metadata: g.metadata });
  return { ok: true, metadata: g.metadata };
});

ipcMain.handle('app:openPath', (e, which) => {
  const s = settingsStore.data;
  let target = '';
  if (which === 'data') target = dataDir;
  else if (which === 'game') target = (s.gameRoots || [])[0] || '';
  else if (which === 'downloads') {
    target = app.getPath('downloads');
    fs.mkdirSync(target, { recursive: true });
    shell.openPath(target);
    return { ok: true };
  }
  if (!target || !fs.existsSync(target)) return { ok: false };
  shell.openPath(target);
  return { ok: true };
});

ipcMain.handle('dialog:pickFolder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// 启动时把内置目录里的中英对照并进汉化词典（Steam/Switch 的官方中文名）
try { hanhua.absorbCatalog(catalog.load(dataDir)); } catch { /* 目录还没下载 */ }

ipcMain.handle('library:hanhua', async () => {
  const games = libraryStore.data.games || [];
  let changed = 0;
  for (const g of games) {
    if (g.titleOverride) continue;          // 手动改过的名字不动
    const before = g.title;
    const r = hanhua.localize(g);
    if (r === 'zh' && g.title !== before) changed += 1;
  }
  if (changed) {
    libraryStore.save();
    send('library:updated', { games: games.map(decorate), scannedAt: libraryStore.data.scannedAt });
  }
  const untranslated = games.filter((g) => !/[\u4e00-\u9fa5]/.test(String(g.title || ''))).length;
  return { ok: true, changed, total: games.length, untranslated };
});

ipcMain.handle('covers:fetch', async () => {
  fetchMissingCovers({ force: true });
  return { ok: true };
});

/** 给单个游戏强制联网找一次封面（忽略冷却与本次会话上限） */
ipcMain.handle('covers:fetchOne', async (e, id) => {
  const hit = libraryStore.data.games.find((g) => g.id === id);
  if (!hit) return { ok: false, error: '找不到这个游戏' };
  ensureAppList();
  let r = null;
  try {
    r = await covers.fetchCoverDetail(hit, coverDir, dataDir);
  } catch (err) {
    return { ok: false, error: (err && err.message) || '抓取失败' };
  }
  if (!r || !r.rel) {
    hit.coverTried = Date.now();
    libraryStore.save();
    // 分清「名字对不上」和「图库压根没这张图」，用户才知道下一步该做什么
    const isPc = ['windows', 'EPIC', 'GOG', 'EA', 'BATTLENET', 'UBISOFT'].includes(String(hit.platform));
    const error = r && r.how === 'no-art'
      ? '这个游戏在 Steam 上还没有公开封面（多半是还没发售的新作），只能手动选图。'
      : isPc
        ? `没找到「${hit.title}」的封面。这类文件名（缩写、全小写）跟官方名对不上，点「重命名」改成英文原名再试，例如 Monster Hunter: World。`
        : '图库里没有这张图。可点「重命名」改成英文原名（带地区，例如 Pokemon - Emerald Version (USA)）再试。';
    return { ok: false, error, how: r && r.how };
  }
  hit.cover = r.rel;
  hit.coverTried = 0;
  libraryStore.save();
  send('game:cover', { id: hit.id, coverUrl: coverUrlFor(hit) });
  return { ok: true, coverUrl: coverUrlFor(hit), how: r.how, matched: r.matched || null };
});

/**
 * 手动按 Steam AppID 补封面：名字再乱也能救回来。
 * 用户只要在 Steam 商店页地址里抄那串数字（/app/1091500/）。
 */
ipcMain.handle('covers:fetchAppid', async (e, payload) => {
  const { id, appid } = payload || {};
  const hit = libraryStore.data.games.find((g) => g.id === id);
  if (!hit) return { ok: false, error: '找不到这个游戏' };
  const digits = String(appid || '').replace(/\D/g, '');
  if (!digits) return { ok: false, error: 'AppID 只能是数字，例如 1091500' };
  const platform = getPlatform(hit.platform);
  const dirName = platform ? platform.key : 'STEAM';
  const targetDir = path.join(coverDir, dirName);
  fs.mkdirSync(targetDir, { recursive: true });
  const buf = await covers.steamCoverByAppid(digits, 18000);
  if (!buf) return { ok: false, error: `Steam 上 appid ${digits} 没有可用封面图，检查一下数字对不对` };
  const file = path.join(targetDir, hit.id + '.jpg');
  fs.writeFileSync(file, buf);
  hit.cover = `${dirName}/${hit.id}.jpg`;
  hit.coverTried = 0;
  if (!hit.appid) hit.appid = digits;
  libraryStore.save();
  send('game:cover', { id: hit.id, coverUrl: coverUrlFor(hit) });
  return { ok: true, coverUrl: coverUrlFor(hit), how: 'manual' };
});

ipcMain.handle('window:action', (e, action) => {
  if (!mainWindow) return;
  if (action === 'minimize') mainWindow.minimize();
  else if (action === 'maximize') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  } else if (action === 'close') mainWindow.close();
  else if (action === 'fullscreen') mainWindow.setFullScreen(!mainWindow.isFullScreen());
  return mainWindow.isMaximized();
});

ipcMain.handle('window:state', () => ({
  maximized: mainWindow ? mainWindow.isMaximized() : false,
  fullscreen: mainWindow ? mainWindow.isFullScreen() : false
}));

// ---------------------------------------------------------------- 生命周期
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    // 授权心跳：持续记录最大已见时间，把系统时钟调回去也延长不了 24 小时试用
    setInterval(() => { try { license.touch(dataDir); } catch { /* noop */ } }, 60000).unref();

    // 界面起来后预热 Steam 名称索引（解压 + 建表约 0.7 秒），
    // 等用户点「联网找封面」时就不用再等这一下
    setTimeout(() => { try { ensureAppList(); } catch { /* noop */ } }, 2500);

    // 在线复核：已登录用户定期确认这台机器的授权仍然有效（退款/作废/解绑）
    // 连不上就跳过——离线用户不受任何影响
    const revalidateTick = async () => {
      try {
        const r = await license.revalidate(dataDir);
        if (r && r.revoked) send('license:updated', { mode: license.mode(dataDir), revoked: true });
      } catch { /* noop */ }
    };
    setTimeout(revalidateTick, 8000).unref();
    setInterval(revalidateTick, 6 * 3600 * 1000).unref();

    // 完整性巡检：随机间隔抽检，发现被改立刻通知界面锁定
    guard.watch();
    let tamperSent = false;
    setInterval(() => {
      const g = guard.verdict();
      if (!g.ok && !tamperSent) {
        tamperSent = true;
        send('license:updated', { mode: 'locked', tamper: true });
      }
    }, 15000).unref();
    protocol.handle('dyimg', (request) => {
      try {
        const u = new URL(request.url);
        const p = u.searchParams.get('p');
        if (!p) return new Response('bad request', { status: 400 });
        const file = path.normalize(p);
        if (!fs.existsSync(file)) return new Response('not found', { status: 404 });
        return net.fetch(pathToFileURL(file).toString());
      } catch (err) {
        return new Response('error', { status: 500 });
      }
    });

    refreshDetected();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    try { globalShortcut.unregisterAll(); } catch { /* noop */ }
    if (host) host.release();
  });
}

process.on('uncaughtException', (err) => {
  console.error('[main] 未捕获异常', err);
});

'use strict';
/* ============================================================
   点游 · Tauri 桥接层
   ------------------------------------------------------------
   作用：模拟 Electron 的 window.dianyou 对象，让原 renderer/app.js
   一行不改即可运行在 Tauri 上。
   每个方法对应 Rust 侧一个 #[tauri::command]（同名）。
   事件监听对应 Rust 侧 app.emit(...)。
   ============================================================ */

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

// 事件订阅：映射 Electron 的 on(...) 语义
const on = async (channel, cb) => {
  const unlisten = await listen(channel, (e) => cb(e.payload));
  return unlisten; // Tauri 的 unlisten 是函数，语义一致
};

// 统一 invoke 包装：Tauri command 参数用对象 { argName: value }
// 顺带把「明确的失败」提示出来：Rust 侧返回 {ok:false,error} 时弹一个轻提示，
// 否则调用点大多是 `if (r.ok) ...`，失败会静悄悄什么都不发生。
const recentErr = new Map();
function notifyErr(msg) {
  const now = Date.now();
  const last = recentErr.get(msg) || 0;
  if (now - last < 4000) return;      // 同一条错误 4 秒内只提示一次
  recentErr.set(msg, now);
  const el = document.createElement('div');
  el.textContent = msg;
  el.style.cssText = [
    'position:fixed', 'left:50%', 'bottom:88px', 'transform:translateX(-50%)',
    'max-width:520px', 'padding:10px 16px', 'border-radius:10px', 'z-index:99999',
    'background:rgba(28,16,18,.94)', 'border:1px solid rgba(255,120,120,.45)',
    'color:#ffd9d9', 'font:13px/1.5 "Microsoft YaHei UI",system-ui,sans-serif',
    'box-shadow:0 12px 40px rgba(0,0,0,.5)', 'pointer-events:none',
    'opacity:0', 'transition:opacity .18s ease'
  ].join(';');
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.opacity = '1'; });
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 260);
  }, 4200);
}

const call = async (cmd, args) => {
  const r = await invoke(cmd, args || {});
  if (r && typeof r === 'object' && r.ok === false && r.error) notifyErr(String(r.error));
  return r;
};

// Rust 侧直接返回 dyimg:// URL（与 Electron 版一致），无需前端转换
const decorateLib = (lib) => lib;

window.dianyou = {
  info: () => call('app_info'),
  windowReady: () => call('window_ready'),

  library: {
    get: () => call('library_get').then(decorateLib),
    scan: () => call('library_scan'),
    update: (id, patch) => call('library_update', { id, patch }),
    renameBatch: (items) => call('library_rename_batch', { items }),
    hanhua: () => call('library_hanhua'),
    onProgress: (cb) => on('library-progress', cb),
    onUpdated: (cb) => on('library-updated', (r) => cb(r && r.games ? decorateLib(r) : r))
  },
  game: {
    launch: (id) => call('game_launch', { id }),
    reveal: (id) => call('game_reveal', { id }),
    pickExe: (id) => call('game_pick_exe', { id }),
    remove: (id, opts) => call('game_remove', { id, opts: opts || {} }),
    pickCover: (id) => call('game_pick_cover', { id }),
    onStarted: (cb) => on('game-started', cb),
    onExited: (cb) => on('game-exited', cb),
    onCover: (cb) => on('game-cover', cb),
    hostBack: () => call('game_host_back'),
    hostPop: () => call('game_host_pop'),
    hostState: () => call('game_host_state'),
    onHostStatus: (cb) => on('game-host-status', cb),
    onHostEnded: (cb) => on('game-host-ended', cb),
    onRestart: (cb) => on('game-restart', cb),
    onRestarting: (cb) => on('game-restarting', cb),
    onRelaunch: (cb) => on('game-relaunch', cb)
  },
  help: { open: () => call('help_open') },
  perf: {
    status: () => call('perf_status'),
    apply: (file, preset) => call('perf_apply', { file, preset }),
    restore: (file) => call('perf_restore', { file })
  },
  cheats: {
    open: (id) => call('cheats_open', { id }),
    info: () => call('cheats_info'),
    load: (file) => call('cheats_load', { file }),
    save: (payload) => call('cheats_save', { payload }),
    openFolder: () => call('cheats_open_folder'),
    restart: () => call('cheats_restart'),
    close: () => call('cheats_close')
  },
  covers: {
    fetch: () => call('covers_fetch'),
    fetchOne: (id) => call('covers_fetch_one', { id }),
    fetchAppid: (id, appid) => call('covers_fetch_appid', { id, appid }),
    fetchFor: (ids) => call('covers_fetch_for', { ids }),
    onProgress: (cb) => on('covers-progress', cb)
  },
  settings: { save: (patch) => call('settings_save', { patch }) },
  emulators: { refresh: () => call('emulators_refresh') },
  imports: {
    steam: () => call('import_steam'),
    shortcuts: () => call('import_shortcuts'),
    folder: () => call('library_add_local_folder'),
    file: () => call('library_add_local_exe'),
    removeFolder: (dir) => call('library_remove_local_folder', { dir }),
    info: () => call('import_info')
  },
  sources: {
    status: (force) => call('sources_status', { force: !!force }),
    save: (patch) => call('sources_save', { patch }),
    sync: () => call('sources_sync'),
    importList: () => call('sources_import_list'),
    template: () => call('sources_template'),
    clearList: () => call('sources_clear_list'),
    onUpdated: (cb) => on('sources-updated', cb)
  },
  catalog: {
    status: () => call('catalog_status'),
    refresh: () => call('catalog_refresh'),
    toggle: (enabled) => call('catalog_toggle', { enabled: !!enabled }),
    onProgress: (cb) => on('catalog-progress', cb)
  },
  metadata: {
    refresh: (opts) => call('metadata_refresh', opts || {}),
    save: (id, patch) => call('metadata_save', { id, patch }),
    onUpdated: (cb) => on('metadata-updated', cb)
  },
  app: { openPath: (which) => call('app_open_path', { which }) },
  update: {
    check: () => call('update_check'),
    download: (url, version, parts) => call('update_download', { url, version, parts: parts || [] }),
    openPage: (url) => call('update_open_page', { url }),
    onProgress: (cb) => on('update-progress', cb)
  },
  dialog: { pickFolder: () => call('dialog_pick_folder') },
  license: {
    status: () => call('license_status'),
    register: (email, password) => call('license_register', { email, password }),
    login: (email, password) => call('license_login', { email, password }),
    activate: (code) => call('license_activate', { code }),
    cloud: () => call('license_cloud'),
    restore: () => call('license_restore'),
    onUpdated: (cb) => on('license-updated', cb)
  },
  window: {
    action: (a) => call('window_action', { action: a }),
    state: () => call('window_state'),
    onHotkey: (cb) => on('app-hotkey', cb)
  }
};

// app.js 里若用到 webkit/electron 特有的全局，在此补最小 stub
if (!window.process) window.process = { platform: 'win32', versions: {}, env: {} };

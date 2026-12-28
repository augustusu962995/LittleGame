'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('dianyou', {
  info: () => ipcRenderer.invoke('app:info'),
  library: {
    get: () => ipcRenderer.invoke('library:get'),
    scan: () => ipcRenderer.invoke('library:scan'),
    update: (id, patch) => ipcRenderer.invoke('library:update', { id, patch }),
    renameBatch: (items) => ipcRenderer.invoke('library:renameBatch', { items }),
    hanhua: () => ipcRenderer.invoke('library:hanhua'),
    onProgress: (cb) => on('library:progress', cb),
    onUpdated: (cb) => on('library:updated', cb)
  },
  game: {
    launch: (id) => ipcRenderer.invoke('game:launch', id),
    reveal: (id) => ipcRenderer.invoke('game:reveal', id),
    pickExe: (id) => ipcRenderer.invoke('game:pickExe', id),
    remove: (id, opts) => ipcRenderer.invoke('game:remove', id, opts || {}),
    pickCover: (id) => ipcRenderer.invoke('game:pickCover', id),
    onStarted: (cb) => on('game:started', cb),
    onExited: (cb) => on('game:exited', cb),
    onCover: (cb) => on('game:cover', cb),
    hostBack: () => ipcRenderer.invoke('game:hostBack'),
    hostPop: () => ipcRenderer.invoke('game:hostPop'),
    hostState: () => ipcRenderer.invoke('game:hostState'),
    onHostStatus: (cb) => on('game:hostStatus', cb),
    onHostEnded: (cb) => on('game:hostEnded', cb),
    onRestart: (cb) => on('game:restart', cb),
    onRestarting: (cb) => on('game:restarting', cb),
    onRelaunch: (cb) => on('game:relaunch', cb)
  },
  help: {
    open: () => ipcRenderer.invoke('help:open')
  },
  perf: {
    status: () => ipcRenderer.invoke('perf:status'),
    apply: (file, preset) => ipcRenderer.invoke('perf:apply', { file, preset }),
    restore: (file) => ipcRenderer.invoke('perf:restore', { file })
  },
  cheats: {
    open: (id) => ipcRenderer.invoke('cheats:open', { id }),
    info: () => ipcRenderer.invoke('cheats:info'),
    load: (file) => ipcRenderer.invoke('cheats:load', { file }),
    save: (payload) => ipcRenderer.invoke('cheats:save', payload),
    openFolder: () => ipcRenderer.invoke('cheats:openFolder'),
    restart: () => ipcRenderer.invoke('cheats:restart'),
    close: () => ipcRenderer.invoke('cheats:close')
  },
  covers: {
    fetch: () => ipcRenderer.invoke('covers:fetch'),
    fetchOne: (id) => ipcRenderer.invoke('covers:fetchOne', id),
    fetchAppid: (id, appid) => ipcRenderer.invoke('covers:fetchAppid', { id, appid }),
    fetchFor: (ids) => ipcRenderer.invoke('covers:fetchFor', ids),
    onProgress: (cb) => on('covers:progress', cb)
  },
  settings: {
    save: (patch) => ipcRenderer.invoke('settings:save', patch)
  },
  emulators: {
    refresh: () => ipcRenderer.invoke('emulators:refresh')
  },
  imports: {
    steam: () => ipcRenderer.invoke('import:steam'),
    shortcuts: () => ipcRenderer.invoke('import:shortcuts'),
    folder: () => ipcRenderer.invoke('library:addLocalFolder'),
    file: () => ipcRenderer.invoke('library:addLocalExe'),
    removeFolder: (dir) => ipcRenderer.invoke('library:removeLocalFolder', { dir }),
    info: () => ipcRenderer.invoke('import:info')
  },
  sources: {
    status: (force) => ipcRenderer.invoke('sources:status', { force: !!force }),
    save: (patch) => ipcRenderer.invoke('sources:save', patch),
    sync: () => ipcRenderer.invoke('sources:sync'),
    importList: () => ipcRenderer.invoke('sources:importList'),
    template: () => ipcRenderer.invoke('sources:template'),
    clearList: () => ipcRenderer.invoke('sources:clearList'),
    onUpdated: (cb) => on('sources:updated', cb)
  },
  catalog: {
    status: () => ipcRenderer.invoke('catalog:status'),
    refresh: () => ipcRenderer.invoke('catalog:refresh'),
    toggle: (enabled) => ipcRenderer.invoke('catalog:toggle', { enabled: !!enabled }),
    onProgress: (cb) => on('catalog:progress', cb)
  },
  metadata: {
    refresh: (opts) => ipcRenderer.invoke('metadata:refresh', opts || {}),
    save: (id, patch) => ipcRenderer.invoke('metadata:save', { id, patch }),
    onUpdated: (cb) => on('metadata:updated', cb)
  },
  app: {
    openPath: (which) => ipcRenderer.invoke('app:openPath', which),
    openSponsor: () => ipcRenderer.invoke('app:openSponsor'),
    openRepo: () => ipcRenderer.invoke('app:openRepo')
  },
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: (url, version, parts) => ipcRenderer.invoke('update:download', url, version, parts || []),
    install: (zipPath) => ipcRenderer.invoke('update:install', zipPath),
    openPage: (url) => ipcRenderer.invoke('update:openPage', url),
    onProgress: (cb) => on('update:progress', cb)
  },
  dialog: {
    pickFolder: () => ipcRenderer.invoke('dialog:pickFolder')
  },
  license: {
    status: () => ipcRenderer.invoke('license:status'),
    register: (email, password) => ipcRenderer.invoke('license:register', { email, password }),
    login: (email, password) => ipcRenderer.invoke('license:login', { email, password }),
    activate: (code) => ipcRenderer.invoke('license:activate', { code }),
    cloud: () => ipcRenderer.invoke('license:cloud'),
    restore: () => ipcRenderer.invoke('license:restore'),
    onUpdated: (cb) => on('license:updated', cb)
  },
  window: {
    action: (a) => ipcRenderer.invoke('window:action', a),
    state: () => ipcRenderer.invoke('window:state'),
    onHotkey: (cb) => on('app:hotkey', cb)
  }
});

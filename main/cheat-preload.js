'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cheat', {
  info: () => ipcRenderer.invoke('cheats:info'),
  load: (file) => ipcRenderer.invoke('cheats:load', { file }),
  save: (payload) => ipcRenderer.invoke('cheats:save', payload),
  openFolder: () => ipcRenderer.invoke('cheats:openFolder'),
  restart: () => ipcRenderer.invoke('cheats:restart'),
  close: () => ipcRenderer.invoke('cheats:close')
});

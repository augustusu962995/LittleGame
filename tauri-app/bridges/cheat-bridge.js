'use strict';
/* ============================================================
   点游 · 金手指窗口桥接
   ------------------------------------------------------------
   cheats.html 原本通过 Electron 的 cheat-preload.js 拿 window.cheat，
   Tauri 版这里用同名对象接上 Rust 命令，页面代码一行不用改。
   ============================================================ */

const { invoke } = window.__TAURI__.core;

window.cheat = {
  info: () => invoke('cheats_info'),
  load: (file) => invoke('cheats_load', { file }),
  save: (payload) => invoke('cheats_save', {
    file: (payload && payload.file) || '',
    enables: (payload && payload.enables) || {}
  }),
  openFolder: () => invoke('cheats_open_folder'),
  restart: () => invoke('cheats_restart'),
  close: () => invoke('cheats_close')
};

'use strict';

/**
 * 游戏窗口托管：把模拟器原生窗口接进点游客户端。
 *
 * 三种模式：
 *   embed      真内嵌：SetParent 到点游 HWND，画面显示在客户端「游戏中」舞台里
 *   immersive  沉浸覆盖：不换父窗口，去掉边框并铺满点游窗口所在的屏幕矩形
 *   window     独立窗口：不接管（旧行为）
 *
 * 任何一步失败都会自动退回独立窗口，游戏本身照常运行。
 */

const path = require('path');
const { BrowserWindow, screen } = require('electron');
const win32 = require('./win32');

const STAGE_BAR_CSS = 54;      // 与 renderer 的 .play-bar 高度一致（CSS px）
const FIND_TIMEOUT = 24000;    // 等待模拟器窗口出现
// 启动期用 SW_HIDE 压住模拟器窗口（见 pushOffscreen），接管时再恢复显示
const WATCH_INTERVAL = 650;

function hwndNumber(win) {
  if (!win || win.isDestroyed()) return 0;
  const buf = win.getNativeWindowHandle();
  if (!buf || !buf.length) return 0;
  try {
    if (buf.length >= 8) return Number(buf.readBigUInt64LE(0));
    return buf.readUInt32LE(0);
  } catch { return 0; }
}

class GameHost {
  constructor(win, callbacks = {}) {
    this.win = win;
    this.cb = callbacks;
    this.session = null;
    this.findTimer = null;
    this.watchTimer = null;
    this.osd = null;
    this.pid = 0;
    this.child = null;
    this.baseline = new Set();
    this.exeDir = '';
    this.title = '';
    this.requestedMode = 'window';
    this.mode = 'window';
    this.ending = false;
    this.parentHwnd = 0;
    this.scale = 1;
    this.priority = null;
    this.pathCache = new Map();
    this.hidden = new Set();      // 被我们主动隐藏的窗口（枚举时放宽 visible 条件）
  }

  get active() { return !!this.session || !!this.findTimer; }

  status(phase, message, extra = {}) {
    if (this.cb.status) this.cb.status(Object.assign({ phase, message, mode: this.mode }, extra));
  }

  ended(reason) {
    if (this.cb.ended) this.cb.ended({ reason });
  }

  exePath(pid) {
    if (!pid) return '';
    if (this.pathCache.has(pid)) return this.pathCache.get(pid);
    const p = win32.processPath(pid);
    this.pathCache.set(pid, p);
    return p;
  }

  /**
   * 把模拟器自己的窗口挪到屏幕外。刻意用「移出屏幕」而不是 ShowWindow(SW_HIDE)：
   * 隐藏后 enumWindows 就枚举不到，后续稳定判定 / 尺寸适配 / 接管都会失效；
   * 移出屏幕后窗口依旧 visible，可以一路跟踪到被 embed / overlay 接管，
   * 而接管函数本身带 SWP_SHOWWINDOW，会把它显示到正确位置。
   * 保持原尺寸只改位置，避免触发 Vulkan 交换链重建。
   */
  pushOffscreen(hwnd) {
    if (!hwnd || !win32.isWindow(hwnd)) return;
    try {
      // 只用 ShowWindow(SW_HIDE)：同步生效、可靠，且不会干扰后续定位。
      // 刻意不再用 SetWindowPos 把窗口移出屏幕 —— 它带 SWP_ASYNCWINDOWPOS，
      // 异步请求可能在 embed 之后才落地，反而把游戏画面带到屏幕外变黑屏。
      win32.hide(hwnd);
      this.hidden.add(hwnd);
      if (process.env.DY_DEBUG) console.log('[host:offscreen]', hwnd);
    } catch { /* noop */ }
  }

  /** 接管失败时把窗口还回屏幕中央，避免「游戏在跑但什么都看不到」 */
  restoreOffscreen() {
    const targets = this.hidden || new Set();
    if (!targets.size) return;
    // 位置从未改动过，接管失败时只要把可见性还回去，游戏就能照常用独立窗口跑
    for (const hwnd of targets) {
      if (!win32.isWindow(hwnd)) continue;
      try { win32.show(hwnd); } catch { /* noop */ }
    }
    this.hidden.clear();
  }

  scoreWindow(w) {
    let score = 0;
    if (w.pid === this.pid) score += 100;
    const exe = this.exePath(w.pid).toLowerCase();
    if (this.exeDir && exe.startsWith(this.exeDir)) score += 60;
    else if (exe && /retroarch|pcsx2|rpcs3|yuzu|ryujinx|cemu|ppsspp|duckstation|citra|azahar|eden|citron/i.test(exe)) score += 45;
    if (w.title) score += 8;
    if (w.cls && w.cls !== '#32770') score += 4;
    if (w.rect && w.rect.w >= 640 && w.rect.h >= 400) score += 8;
    // Ryujinx 的 show_console 会额外开一个控制台窗口，别把它当成游戏画面接管
    if (/console|控制台/i.test(w.title || '')) score -= 45;
    // 明确排除的窗口（含各类控制台宿主）
    if (/^(Shell_TrayWnd|Progman|WorkerW|Windows\.UI\.Core\.CoreWindow|ApplicationFrameWindow|ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS|PseudoConsoleWindow)$/i.test(w.cls || '')) score = 0;
    if (w.pid === process.pid) score = 0;
    return score;
  }

  waitForWindow() {
    return new Promise((resolve) => {
      const deadline = Date.now() + FIND_TIMEOUT;
      let lastHwnd = 0;
      let stable = 0;
      this.findTimer = setInterval(() => {
        if (this.ending) { clearInterval(this.findTimer); this.findTimer = null; resolve(null); return; }
        let best = null;
        try {
          const all = win32.enumWindows();
          // 模拟器进程新开的可见窗口一律先挪出屏幕：包含 Ryujinx 的控制台黑窗口、
          // 启动加载窗口和真正的游戏主窗口。这样用户完全看不到「弹出」的过程。
          for (const w of all) {
            if (w.visible && w.pid === this.pid && w.hwnd !== this.parentHwnd
              && !this.baseline.has(w.hwnd)) this.pushOffscreen(w.hwnd);
          }
          const list = all.filter((w) =>
            (w.visible || this.hidden.has(w.hwnd)) && w.rect && w.rect.w >= 300 && w.rect.h >= 200 &&
            !this.baseline.has(w.hwnd) && w.hwnd !== this.parentHwnd && !w.owner);
          for (const w of list) {
            const s = this.scoreWindow(w);
            if (s >= 50 && (!best || s > best.score)) best = { w, score: s };
          }
        } catch { /* 枚举失败就等下一轮 */ }

        if (best) {
          // 模拟器可能自己 ShowWindow 回来，每轮重新压一次，直到被接管为止
          this.pushOffscreen(best.w.hwnd);
          stable = best.w.hwnd === lastHwnd ? stable + 1 : 1;
          lastHwnd = best.w.hwnd;
          if (stable >= 2 && win32.isWindow(best.w.hwnd)) {
            clearInterval(this.findTimer);
            this.findTimer = null;
            resolve(best.w);
            return;
          }
        } else {
          stable = 0; lastHwnd = 0;
        }
        if (Date.now() > deadline) {
          clearInterval(this.findTimer);
          this.findTimer = null;
          resolve(null);
        }
      }, 280);
    });
  }

  /** 等窗口真的变成目标尺寸（跨进程 SetWindowPos 是异步的，需要确认） */
  async fitWindow(hwnd, rect, timeout = 700) {
    const t0 = Date.now();
    const box = win32.windowRect(hwnd);
    win32.move(hwnd, { left: box ? box.left : 0, top: box ? box.top : 0, w: rect.w, h: rect.h });
    while (Date.now() - t0 < timeout) {
      await new Promise((r) => setTimeout(r, 100));
      if (!win32.isWindow(hwnd)) return false;
      const now = win32.windowRect(hwnd);
      if (now && Math.abs(now.w - rect.w) <= 2 && Math.abs(now.h - rect.h) <= 2) return true;
      win32.move(hwnd, { left: box ? box.left : 0, top: box ? box.top : 0, w: rect.w, h: rect.h });
    }
    return false;
  }

  stageRect() {
    const cr = win32.clientRect(this.parentHwnd);
    if (!cr) return null;
    const bar = Math.round(STAGE_BAR_CSS * this.scale);
    return { x: 0, y: bar, w: cr.w, h: Math.max(240, cr.h - bar) };
  }

  screenRect() {
    return win32.windowRect(this.parentHwnd);
  }

  /**
   * 启动托管（异步，不阻塞 game:launch 返回）
   * @param {{pid:number, child:object, mode:string, title:string, exeDir:string, baseline:Set}} opt
   */
  async start(opt) {
    this.release(false);
    this.ending = false;
    this.pid = opt.pid || 0;
    this.child = opt.child || null;
    this.title = opt.title || '';
    this.baseline = opt.baseline || new Set();
    this.exeDir = String(opt.exeDir || '').toLowerCase();
    this.requestedMode = opt.mode || 'window';
    this.pathCache.clear();
    this.hidden = new Set();

    if (!win32.available() || !this.pid || this.requestedMode === 'window') {
      this.mode = 'window';
      this.ended('skipped');
      return;
    }

    this.parentHwnd = hwndNumber(this.win);
    if (!this.parentHwnd) {
      this.mode = 'window';
      this.status('fallback', '无法取得客户端窗口句柄，已使用独立窗口');
      this.ended('skipped');
      return;
    }
    try {
      this.scale = screen.getDisplayMatching(this.win.getBounds()).scaleFactor || 1;
    } catch { this.scale = 1; }

    this.mode = this.requestedMode;
    this.status('searching', '正在等待模拟器窗口…');
    const found = await this.waitForWindow();
    if (this.ending) return;

    if (!found) {
      this.restoreOffscreen();
      this.mode = 'window';
      this.status('fallback', '没有捕捉到模拟器窗口，已改为独立窗口模式');
      this.ended('notfound');
      return;
    }
    if (process.env.DY_DEBUG) {
      console.log('[host:found]', JSON.stringify({
        hwnd: found.hwnd, title: found.title, cls: found.cls, pid: found.pid,
        rect: found.rect, style: '0x' + (found.style >>> 0).toString(16)
      }));
    }

    // 给渲染器一点时间完成初始化
    await new Promise((r) => setTimeout(r, 420));
    if (this.ending) return;
    if (!win32.isWindow(found.hwnd)) {
      this.restoreOffscreen();
      this.mode = 'window';
      this.ended('notfound');
      return;
    }

    let session = null;
    try {
      if (this.requestedMode === 'embed') {
        const rect = this.stageRect();
        if (rect) {
          // 先在「普通顶层窗口」状态下把尺寸调到舞台大小，再换父窗口。
          // 反过来的话（先 SetParent 再拉大），Vulkan 核心（如 PS1 的 swanstation）
          // 会在子窗口里重建交换链失败，游戏在跑但画面全黑。
          // 另外这一步必须「等它真的生效」：跨进程 SetWindowPos 是异步的，
          // 以前固定睡 260ms 就在尺寸还没落地时换父窗口，模拟器会把交换链重建两三次，
          // 表现就是刚进游戏那几秒明显卡顿。
          await this.fitWindow(found.hwnd, rect);
          if (this.ending) return;
          if (!win32.isWindow(found.hwnd)) {
            this.restoreOffscreen();
            this.mode = 'window';
            this.ended('notfound');
            return;
          }
          session = win32.embed(found.hwnd, this.parentHwnd, rect);
        }
      } else {
        const rect = this.screenRect();
        if (rect) session = win32.overlay(found.hwnd, rect);
      }
    } catch (err) {
      console.warn('[gamehost] 接管失败：' + err.message);
    }

    if (!session) {
      this.restoreOffscreen();
      this.mode = 'window';
      this.status('fallback', '模拟器窗口无法接管，已改为独立窗口');
      this.ended('failed');
      return;
    }

    this.session = session;
    // 接管前窗口被我们 SW_HIDE 过：embed 后它成了子窗口，focus() 不会替它
    // ShowWindow，这里显式恢复显示，否则会留在隐藏状态变成黑屏。
    try { win32.show(found.hwnd); } catch { /* noop */ }
    // 主窗口已被接管进舞台 / 铺满屏幕；其余（控制台等）留在屏幕外即可
    this.hidden.clear();
    this.mode = session.mode;
    if (process.env.DY_DEBUG) {
      console.log('[host:session]', JSON.stringify({
        mode: session.mode,
        before: session.original && session.original.rect,
        stage: this.stageRect(),
        client: win32.clientRect(this.parentHwnd),
        now: win32.windowRect(session.hwnd)
      }));
    }
    if (this.mode === 'immersive') {
      try { this.win.hide(); } catch { /* noop */ }
      this.showOsd();
    } else {
      try { this.win.show(); this.win.focus(); } catch { /* noop */ }
    }
    win32.focus(found.hwnd);
    // Electron 自身窗口的激活有时慢半拍，再补一次焦点：
    // 模拟器（尤其 RetroArch pause_nonactive=true）一旦认为失焦就会暂停，手柄也就没反应。
    setTimeout(() => {
      if (this.session && this.session.hwnd) {
        try { win32.focus(this.session.hwnd); } catch { /* noop */ }
      }
    }, 700);
    // 有些模拟器在启动后还会自己调整一次窗口，稍后再校准一次位置，
    // 保证游戏画面刚好落在返回栏下面，不会盖住点游的操作条。
    setTimeout(() => {
      if (!this.session || this.session.mode !== 'embed') return;
      const r = this.stageRect();
      if (!r) return;
      const now = win32.windowRect(this.session.hwnd);
      // 尺寸已经对了就别再发 SetWindowPos，否则又是一次无谓的交换链重建
      if (now && Math.abs(now.w - r.w) <= 2 && Math.abs(now.h - r.h) <= 2
        && Math.abs(now.left - r.x) <= 2 && Math.abs(now.top - r.y) <= 2) return;
      try { win32.move(this.session.hwnd, r, true); } catch { /* noop */ }
    }, 1200);
    this.status('attached', this.mode === 'embed' ? '游戏已嵌入客户端' : '已进入沉浸模式 · Alt+Q 返回点游',
      { hwnd: found.hwnd, pid: found.pid, title: found.title });
    // 游戏进程提一档优先级：嵌入运行时 Electron / DWM 也在抢 CPU，
    // 被切走就会掉帧；退出游戏时在 finish / release 里还原。
    this.priority = win32.setPriority(found.pid, 'above');
    this.startWatcher(found.pid);
    this.startDialogWatch(found.pid, found.hwnd);
  }

  /** 盯住模拟器弹出的错误对话框：它会被全屏的点游挡住，用户只看到黑屏 */
  startDialogWatch(pid, ownHwnd) {
    clearInterval(this.dialogTimer);
    let ticks = 0;
    this.dialogTimer = setInterval(() => {
      // 只盯前 40 秒：错误基本都在启动阶段出现，之后不必一直枚举窗口
      if (++ticks > 33) {
        clearInterval(this.dialogTimer);
        this.dialogTimer = null;
        return;
      }
      if (!this.session) {
        clearInterval(this.dialogTimer);
        this.dialogTimer = null;
        return;
      }
      const dlg = win32.enumWindows().find((w) =>
        w.pid === pid && w.hwnd !== ownHwnd && w.visible && w.title &&
        w.rect && w.rect.w >= 120 && w.rect.w <= 1400 &&
        w.rect.h >= 60 && w.rect.h <= 900 &&
        (w.cls === '#32770' || /dialog|qt/i.test(w.cls || ''))
      );
      if (!dlg) return;
      clearInterval(this.dialogTimer);
      this.dialogTimer = null;
      try {
        win32.setTopmost(dlg.hwnd);
        win32.focus(dlg.hwnd);
      } catch { /* noop */ }
      this.status('dialog', `模拟器弹出提示：${dlg.title}`);
    }, 1200);
  }

  startWatcher(windowPid) {
    clearInterval(this.watchTimer);
    this.watchTimer = setInterval(() => {
      if (!this.session) { clearInterval(this.watchTimer); this.watchTimer = null; return; }
      const windowGone = !win32.isWindow(this.session.hwnd);
      const procGone = this.pid ? !win32.processAlive(this.pid) : false;
      if (windowGone || procGone) this.finish('closed');
    }, WATCH_INTERVAL);
  }

  /** 窗口尺寸 / 位置变化时重新摆放游戏窗口 */
  resize() {
    if (!this.session || this.ending) return;
    try {
      this.parentHwnd = hwndNumber(this.win) || this.parentHwnd;
      this.scale = screen.getDisplayMatching(this.win.getBounds()).scaleFactor || 1;
      const now = win32.windowRect(this.session.hwnd);
      if (this.mode === 'embed') {
        const r = this.stageRect();
        if (!r) return;
        // 窗口尺寸已经吻合就不必再发一次（拖拽窗口时这个回调会连发几十次）
        if (now && Math.abs(now.w - r.w) <= 2 && Math.abs(now.h - r.h) <= 2
          && Math.abs(now.left - r.x) <= 2 && Math.abs(now.top - r.y) <= 2) return;
        win32.move(this.session.hwnd, r, true);
      } else if (this.mode === 'immersive') {
        const r = this.screenRect();
        if (!r) return;
        if (now && Math.abs(now.w - r.w) <= 2 && Math.abs(now.h - r.h) <= 2) return;
        win32.move(this.session.hwnd, r);
      }
    } catch { /* noop */ }
  }

  /** 一键脱嵌：恢复成普通独立窗口，游戏继续运行，点游回到前台 */
  popOut() {
    if (!this.session) { this.finish('popped'); return; }
    const s = this.session;
    this.session = null;
    clearInterval(this.watchTimer); this.watchTimer = null;
    try { win32.detach(s, { close: false }); } catch { /* noop */ }
    this.restoreClient();
    this.mode = 'window';
    this.status('detached', '已弹出为独立窗口，游戏继续运行');
    this.ended('popped');
  }

  /** 结束游戏并返回点游；quiet 用于「启动另一个游戏前清理」，不通知渲染层 */
  stop({ closeGame = true, quiet = false } = {}) {
    if (this.ending) return;
    this.ending = true;
    if (!this.session) this.restoreOffscreen();
    clearInterval(this.findTimer); this.findTimer = null;
    clearInterval(this.watchTimer); this.watchTimer = null;
    clearInterval(this.dialogTimer); this.dialogTimer = null;
    const s = this.session;
    this.session = null;
    if (s) {
      try { win32.detach(s, { close: false }); } catch { /* noop */ }
      if (closeGame) {
        try { win32.close(s.hwnd); } catch { /* noop */ }
        // 2.5 秒后仍未退出则强制结束，防止模拟器的「确认退出」对话框卡住
        const pid = this.pid;
        setTimeout(() => {
          if (pid && win32.processAlive(pid)) {
            try { require('child_process').execFile('taskkill', ['/F', '/T', '/PID', String(pid)]); } catch { /* noop */ }
          }
        }, 2500);
      }
    } else if (closeGame && this.pid && win32.processAlive(this.pid)) {
      // 还在找窗口时用户就按了返回：直接结束进程
      try { require('child_process').execFile('taskkill', ['/F', '/T', '/PID', String(this.pid)]); } catch { /* noop */ }
    }
    this.restoreClient();
    this.mode = 'window';
    if (!quiet) this.ended('stopped');
  }

  restoreClient() {
    this.closeOsd();
    try {
      if (!this.win || this.win.isDestroyed()) return;
      if (!this.win.isVisible()) this.win.show();
      this.win.focus();
      win32.setForeground(hwndNumber(this.win));
    } catch { /* noop */ }
  }

  finish(reason) {
    if (this.ending) return;
    if (!this.session) this.restoreOffscreen();
    clearInterval(this.findTimer); this.findTimer = null;
    clearInterval(this.watchTimer); this.watchTimer = null;
    const s = this.session;
    this.session = null;
    if (s) {
      try { win32.detach(s, { close: false }); } catch { /* noop */ }
    }
    win32.restorePriority(this.priority);
    this.priority = null;
    this.restoreClient();
    this.mode = 'window';
    this.ended(reason);
  }

  /** 程序退出前清理，避免留下无父窗口的孤儿窗口 */
  release(ending = true) {
    if (!this.session) this.restoreOffscreen();
    clearInterval(this.findTimer); this.findTimer = null;
    clearInterval(this.watchTimer); this.watchTimer = null;
    this.closeOsd();
    if (this.session) {
      try { win32.detach(this.session, { close: false }); } catch { /* noop */ }
      this.session = null;
    }
    win32.restorePriority(this.priority);
    this.priority = null;
    this.ending = ending;
  }

  showOsd() {
    this.closeOsd();
    try {
      const area = screen.getPrimaryDisplay().workArea;
      const html = `<!doctype html><meta charset="utf-8"><style>
        html,body{margin:0;background:transparent;font-family:"Microsoft YaHei",sans-serif}
        .p{height:44px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;gap:10px;
           background:rgba(16,16,20,.86);border:1px solid rgba(232,195,122,.45);border-radius:22px;
           color:#f3e7cf;font-size:13px;letter-spacing:.5px}
        kbd{background:#e8c37a;color:#17130c;border-radius:5px;padding:2px 7px;font:600 12px Consolas,monospace}
      </style><div class="p"><kbd>Alt + Q</kbd> 返回点游 · 游戏正在运行</div>`;
      this.osd = new BrowserWindow({
        width: 330, height: 44,
        x: Math.round(area.x + (area.width - 330) / 2), y: area.y + 20,
        frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
        resizable: false, movable: false, focusable: false, hasShadow: false,
        webPreferences: { nodeIntegration: false }
      });
      this.osd.setIgnoreMouseEvents(true);
      this.osd.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const osd = this.osd;
      setTimeout(() => { if (!osd.isDestroyed()) osd.close(); if (this.osd === osd) this.osd = null; }, 4500);
    } catch (err) {
      console.warn('[gamehost] 提示条创建失败：' + err.message);
    }
  }

  closeOsd() {
    if (this.osd && !this.osd.isDestroyed()) {
      try { this.osd.close(); } catch { /* noop */ }
    }
    this.osd = null;
  }
}

module.exports = { GameHost, STAGE_BAR_CSS };

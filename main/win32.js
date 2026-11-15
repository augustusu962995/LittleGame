'use strict';

/**
 * Windows 原生窗口接管。
 * 只用系统自带的 user32 / kernel32，不依赖任何外部程序。
 * 加载失败时 available() 为 false，调用方会自动退回「独立窗口」模式。
 */

let koffi = null;
try { koffi = require('koffi'); } catch { koffi = null; }

const GW_HWNDNEXT = 2;
const GW_OWNER = 4;
const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;

const WS_BORDER = 0x00800000;
const WS_DLGFRAME = 0x00400000;
const WS_CAPTION = 0x00c00000;
const WS_SYSMENU = 0x00080000;
const WS_THICKFRAME = 0x00040000;
const WS_MINIMIZEBOX = 0x00020000;
const WS_MAXIMIZEBOX = 0x00010000;
const WS_POPUP = 0x80000000;
const WS_CHILD = 0x40000000;
const WS_VISIBLE = 0x10000000;

const WS_EX_APPWINDOW = 0x00040000;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_DLGMODALFRAME = 0x00000001;
const WS_EX_WINDOWEDGE = 0x00000100;
const WS_EX_CLIENTEDGE = 0x00000200;
const WS_EX_STATICEDGE = 0x00020000;

const SW_HIDE = 0;
const SW_SHOW = 5;
const SW_RESTORE = 9;
const SW_MINIMIZE = 6;

const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
const SWP_SHOWWINDOW = 0x0040;
const SWP_ASYNCWINDOWPOS = 0x4000;

const PROCESS_SET_INFORMATION = 0x0200;
const PROCESS_QUERY_INFORMATION = 0x0400;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const ABOVE_NORMAL_PRIORITY_CLASS = 0x00008000;
const NORMAL_PRIORITY_CLASS = 0x00000020;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;

const WM_CLOSE = 0x0010;
const HWND_TOPMOST = -1;
const HWND_NOTOPMOST = -2;
const SYNCHRONIZE = 0x00100000;
const WAIT_OBJECT_0 = 0;

let f = null;
let loadFailed = false;

function api() {
  if (f) return f;
  if (loadFailed || !koffi || process.platform !== 'win32') return null;
  try {
    const u = koffi.load('user32.dll');
    const k = koffi.load('kernel32.dll');
    f = {
      GetTopWindow: u.func('uintptr_t __stdcall GetTopWindow(uintptr_t hwnd)'),
      GetWindow: u.func('uintptr_t __stdcall GetWindow(uintptr_t hwnd, uint32_t cmd)'),
      IsWindow: u.func('bool __stdcall IsWindow(uintptr_t hwnd)'),
      IsWindowVisible: u.func('bool __stdcall IsWindowVisible(uintptr_t hwnd)'),
      GetWindowTextW: u.func('int __stdcall GetWindowTextW(uintptr_t hwnd, wchar_t *buf, int max)'),
      GetClassNameW: u.func('int __stdcall GetClassNameW(uintptr_t hwnd, wchar_t *buf, int max)'),
      GetWindowThreadProcessId: u.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hwnd, uint32_t *pid)'),
      GetWindowLongPtrW: u.func('int64_t __stdcall GetWindowLongPtrW(uintptr_t hwnd, int index)'),
      SetWindowLongPtrW: u.func('int64_t __stdcall SetWindowLongPtrW(uintptr_t hwnd, int index, int64_t value)'),
      GetWindowRect: u.func('bool __stdcall GetWindowRect(uintptr_t hwnd, void *rect)'),
      GetClientRect: u.func('bool __stdcall GetClientRect(uintptr_t hwnd, void *rect)'),
      SetParent: u.func('uintptr_t __stdcall SetParent(uintptr_t child, uintptr_t parent)'),
      GetParent: u.func('uintptr_t __stdcall GetParent(uintptr_t hwnd)'),
      SetWindowPos: u.func('bool __stdcall SetWindowPos(uintptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
      ShowWindow: u.func('bool __stdcall ShowWindow(uintptr_t hwnd, int cmd)'),
      SetForegroundWindow: u.func('bool __stdcall SetForegroundWindow(uintptr_t hwnd)'),
      BringWindowToTop: u.func('bool __stdcall BringWindowToTop(uintptr_t hwnd)'),
      SetFocus: u.func('uintptr_t __stdcall SetFocus(uintptr_t hwnd)'),
      GetPriorityClass: k.func('uint32_t __stdcall GetPriorityClass(uintptr_t proc)'),
      SetPriorityClass: k.func('bool __stdcall SetPriorityClass(uintptr_t proc, uint32_t cls)'),
      GetFocus: u.func('uintptr_t __stdcall GetFocus()'),
      SetActiveWindow: u.func('uintptr_t __stdcall SetActiveWindow(uintptr_t hwnd)'),
      AttachThreadInput: u.func('bool __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, bool attach)'),
      GetCurrentThreadId: k.func('uint32_t __stdcall GetCurrentThreadId()'),
      PostMessageW: u.func('bool __stdcall PostMessageW(uintptr_t hwnd, uint32_t msg, uintptr_t wparam, intptr_t lparam)'),
      GetForegroundWindow: u.func('uintptr_t __stdcall GetForegroundWindow()'),
      OpenProcess: k.func('uintptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'),
      QueryFullProcessImageNameW: k.func('bool __stdcall QueryFullProcessImageNameW(uintptr_t proc, uint32_t flags, wchar_t *buf, uint32_t *size)'),
      WaitForSingleObject: k.func('uint32_t __stdcall WaitForSingleObject(uintptr_t handle, uint32_t ms)'),
      CloseHandle: k.func('bool __stdcall CloseHandle(uintptr_t handle)')
    };
  } catch (err) {
    console.warn('[win32] 原生窗口接口加载失败：' + err.message);
    loadFailed = true;
    f = null;
  }
  return f;
}

function available() { return !!api(); }

function rectOf(buf) {
  return { left: buf.readInt32LE(0), top: buf.readInt32LE(4), right: buf.readInt32LE(8), bottom: buf.readInt32LE(12) };
}

function textOf(fn, hwnd) {
  const buf = Buffer.alloc(1024);
  const n = fn(hwnd, buf, 512);
  if (!n || n <= 0) return '';
  return buf.toString('utf16le', 0, Math.min(n, 511) * 2).replace(/\0.*$/s, '');
}

function pidOf(a, hwnd) {
  const buf = Buffer.alloc(4);
  a.GetWindowThreadProcessId(hwnd, buf);
  return buf.readUInt32LE(0);
}

function clientRect(hwnd) {
  const a = api(); if (!a) return null;
  const buf = Buffer.alloc(16);
  if (!a.GetClientRect(hwnd, buf)) return null;
  const r = rectOf(buf);
  return { x: 0, y: 0, w: r.right - r.left, h: r.bottom - r.top };
}

function windowRect(hwnd) {
  const a = api(); if (!a) return null;
  const buf = Buffer.alloc(16);
  if (!a.GetWindowRect(hwnd, buf)) return null;
  const r = rectOf(buf);
  return { left: r.left, top: r.top, w: r.right - r.left, h: r.bottom - r.top };
}

/** 枚举所有顶层窗口（不使用回调，避免跨进程回调限制） */
function enumWindows() {
  const a = api(); if (!a) return [];
  const out = [];
  const seen = new Set();
  let hwnd = Number(a.GetTopWindow(0)) || 0;
  for (let i = 0; hwnd && i < 1024 && !seen.has(hwnd); i++) {
    seen.add(hwnd);
    try {
      const visible = !!a.IsWindowVisible(hwnd);
      const title = textOf(a.GetWindowTextW, hwnd);
      const cls = textOf(a.GetClassNameW, hwnd);
      const pid = pidOf(a, hwnd);
      const owner = Number(a.GetWindow(hwnd, GW_OWNER)) || 0;
      const r = windowRect(hwnd);
      out.push({ hwnd, visible, title, cls, pid, owner, rect: r, style: Number(a.GetWindowLongPtrW(hwnd, GWL_STYLE)) >>> 0 });
    } catch { /* 跳过无权访问的窗口 */ }
    hwnd = Number(a.GetWindow(hwnd, GW_HWNDNEXT)) || 0;
  }
  return out;
}

function hwndSet() {
  return new Set(enumWindows().map((w) => w.hwnd));
}

/** 进程所属 exe 的完整路径 */
function processPath(pid) {
  const a = api(); if (!a || !pid) return '';
  const h = Number(a.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)) || 0;
  if (!h) return '';
  try {
    const buf = Buffer.alloc(2048);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(1024, 0);
    const ok = a.QueryFullProcessImageNameW(h, 0, buf, size);
    if (!ok) return '';
    const n = Math.min(size.readUInt32LE(0), 1023);
    return buf.toString('utf16le', 0, n * 2).replace(/\0.*$/s, '');
  } finally {
    a.CloseHandle(h);
  }
}

/** 进程是否还活着 */
function processAlive(pid) {
  const a = api(); if (!a || !pid) return false;
  const h = Number(a.OpenProcess(SYNCHRONIZE, false, pid)) || 0;
  if (!h) return false; // 打不开通常意味着已退出或无权限
  try {
    return a.WaitForSingleObject(h, 0) !== WAIT_OBJECT_0;
  } finally {
    a.CloseHandle(h);
  }
}

function isWindow(hwnd) {
  const a = api(); return !!a && !!hwnd && !!a.IsWindow(hwnd);
}

function styleOf(hwnd) {
  const a = api(); if (!a) return null;
  return {
    style: Number(a.GetWindowLongPtrW(hwnd, GWL_STYLE)) >>> 0,
    exStyle: Number(a.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) >>> 0
  };
}

function stripFrame(hwnd, child) {
  const a = api(); if (!a) return null;
  const before = styleOf(hwnd);
  if (!before) return null;
  let style = before.style & ~(WS_BORDER | WS_DLGFRAME | WS_CAPTION | WS_SYSMENU |
    WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_POPUP);
  if (child) style = (style | WS_CHILD | WS_VISIBLE) >>> 0;
  else style = (style | WS_VISIBLE) >>> 0;
  const exStyle = (before.exStyle & ~(WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE |
    WS_EX_CLIENTEDGE | WS_EX_STATICEDGE | WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW) >>> 0;
  a.SetWindowLongPtrW(hwnd, GWL_STYLE, style);
  a.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, exStyle);
  return { style: before.style, exStyle: before.exStyle, rect: windowRect(hwnd) };
}

function restoreFrame(session) {
  const a = api(); if (!a || !session) return;
  const { hwnd, original } = session;
  if (!isWindow(hwnd) || !original) return;
  a.SetWindowLongPtrW(hwnd, GWL_STYLE, original.style >>> 0);
  a.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, original.exStyle >>> 0);
}

/** 把外部窗口挂进点游窗口的客户区（必须先 SetParent，再改成 WS_CHILD） */
function embed(hwnd, parentHwnd, rect) {
  const a = api(); if (!a) return null;
  const original = styleOf(hwnd);
  if (!original) return null;
  original.rect = windowRect(hwnd);
  a.SetParent(hwnd, parentHwnd);
  stripFrame(hwnd, true);
  move(hwnd, rect, true);
  return { hwnd, parentHwnd, original, mode: 'embed' };
}

/** 无边框覆盖：不换父窗口，只去边框并铺到指定屏幕矩形 */
function overlay(hwnd, rect) {
  const a = api(); if (!a) return null;
  const original = stripFrame(hwnd, false);
  if (!original) return null;
  a.ShowWindow(hwnd, SW_RESTORE);
  a.SetWindowPos(hwnd, HWND_TOPMOST, rect.left, rect.top, rect.w, rect.h,
    SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
  return { hwnd, parentHwnd: 0, original, mode: 'immersive', screenRect: rect };
}

/** 移动 / 缩放已接管的窗口 */
function move(hwnd, rect, relative = false) {
  const a = api(); if (!a || !isWindow(hwnd)) return false;
  const x = relative ? rect.x : rect.left;
  const y = relative ? rect.y : rect.top;
  return !!a.SetWindowPos(hwnd, 0, x, y, rect.w, rect.h,
    SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
}

/** 解除托管，把窗口还原成普通独立窗口 */
function detach(session, { close = false } = {}) {
  const a = api(); if (!a || !session) return;
  const { hwnd, original, screenRect } = session;
  if (close) {
    if (isWindow(hwnd)) a.PostMessageW(hwnd, WM_CLOSE, 0, 0);
    return;
  }
  if (!isWindow(hwnd)) return;
  if (session.mode === 'embed') a.SetParent(hwnd, 0);
  restoreFrame(session);
  const r = screenRect || original.rect || windowRect(hwnd) || { left: 100, top: 100, w: 1024, h: 640 };
  a.SetWindowPos(hwnd, HWND_NOTOPMOST, r.left || 0, r.top || 0, r.w, r.h,
    SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
  a.ShowWindow(hwnd, SW_RESTORE);
  a.SetForegroundWindow(hwnd);
}

function focus(hwnd) {
  const a = api(); if (!a || !isWindow(hwnd)) return;
  const parent = Number(a.GetParent(hwnd)) || 0;

  if (!parent) {
    a.ShowWindow(hwnd, SW_RESTORE);
    a.BringWindowToTop(hwnd);
    a.SetForegroundWindow(hwnd);
    setFocusAttached(hwnd);
    return;
  }

  // 嵌入后的窗口是 WS_CHILD，不能直接成为前台窗口。
  // 先把宿主顶层窗口激活，再把键盘焦点塞进子窗口 —— 否则 RetroArch 等
  // 设置了 pause_nonactive 的模拟器会一直认为「窗口失焦」而暂停，手柄和键盘全都无响应。
  let top = parent;
  for (let i = 0; i < 8; i++) {
    const p = Number(a.GetParent(top)) || 0;
    if (!p) break;
    top = p;
  }
  a.ShowWindow(top, SW_RESTORE);
  a.BringWindowToTop(top);
  a.SetForegroundWindow(top);
  try { a.SetActiveWindow(top); } catch { /* 跨线程可能失败，不影响 SetFocus */ }
  setFocusAttached(hwnd);
}

/** 跨线程 SetFocus：临时把本线程挂到目标窗口所属输入队列上 */
function setFocusAttached(hwnd) {
  const a = api(); if (!a) return;
  const my = Number(a.GetCurrentThreadId()) || 0;
  const buf = Buffer.alloc(4);
  const target = Number(a.GetWindowThreadProcessId(hwnd, buf)) || 0;
  let attached = false;
  if (my && target && my !== target) {
    try { attached = !!a.AttachThreadInput(my, target, true); } catch { attached = false; }
  }
  try { a.SetFocus(hwnd); } catch { /* noop */ }
  if (attached) {
    try { a.AttachThreadInput(my, target, false); } catch { /* noop */ }
  }
}

function foreground() {
  const a = api(); return a ? Number(a.GetForegroundWindow()) || 0 : 0;
}

function setForeground(hwnd) {
  const a = api(); if (a) a.SetForegroundWindow(hwnd);
}

/** 把窗口提到最前（用于模拟器弹出的错误对话框，避免被全屏客户端挡住） */
function setTopmost(hwnd) {
  const a = api(); if (!a || !isWindow(hwnd)) return false;
  return !!a.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0,
    SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
}

function minimize(hwnd) {
  const a = api(); if (a && isWindow(hwnd)) a.ShowWindow(hwnd, SW_MINIMIZE);
}

function hide(hwnd) {
  const a = api(); if (a && isWindow(hwnd)) a.ShowWindow(hwnd, SW_HIDE);
}

function show(hwnd) {
  const a = api(); if (a && isWindow(hwnd)) a.ShowWindow(hwnd, SW_SHOW);
}

/**
 * 调整游戏进程优先级。
 * 嵌入运行时 Electron、DWM、封面缓存都在抢同一颗 CPU，模拟器被切走就会掉帧，
 * 把它提到 Above Normal 能明显改善帧时间；退出游戏时再还原成原样。
 */
function setPriority(pid, level = 'above') {
  const a = api(); if (!a || !pid) return null;
  const access = PROCESS_SET_INFORMATION | PROCESS_QUERY_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION;
  const h = Number(a.OpenProcess(access, false, pid)) || 0;
  if (!h) return null;
  try {
    const prev = Number(a.GetPriorityClass(h)) || 0;
    const next = level === 'above' ? ABOVE_NORMAL_PRIORITY_CLASS : NORMAL_PRIORITY_CLASS;
    if (prev === next) return { pid, prev, next, unchanged: true };
    const ok = !!a.SetPriorityClass(h, next);
    return ok ? { pid, prev, next } : null;
  } catch {
    return null;
  } finally {
    try { a.CloseHandle(h); } catch { /* noop */ }
  }
}

function restorePriority(rec) {
  if (!rec || rec.unchanged || !rec.pid || !rec.prev) return;
  setPriority(rec.pid, rec.prev === ABOVE_NORMAL_PRIORITY_CLASS ? 'above' : 'normal');
}

function close(hwnd) {
  const a = api(); if (a && isWindow(hwnd)) a.PostMessageW(hwnd, WM_CLOSE, 0, 0);
}

module.exports = {
  available, enumWindows, hwndSet, clientRect, windowRect, processPath, processAlive,
  isWindow, embed, overlay, move, detach, focus, foreground, setForeground, setTopmost,
  minimize, hide, show, close, setPriority, restorePriority
};

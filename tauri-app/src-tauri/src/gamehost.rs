#![allow(dead_code)]
/**
 * 窗口接管状态机 —— 对应 Electron 版 main/gamehost.js
 * 后台线程：等待游戏窗口 → embed/overlay → 监控窗口/进程 → 结束 emit 事件
 */
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

use crate::win32::{self, Hwnd};

const FIND_TIMEOUT_MS: u64 = 24000;
const WATCH_INTERVAL_MS: u64 = 650;

#[derive(Clone, Debug)]
pub struct HostOpt {
    pub pid: u32,
    pub mode: String,       // embed | immersive | window
    pub title: String,
    pub exe_dir: String,    // 启动程序所在目录（小写）
    pub baseline: Vec<Hwnd>,// 启动前已存在的窗口句柄
    pub parent_hwnd: Hwnd,  // 点游主窗口句柄
    pub stage_rect: (i32, i32, i32, i32), // 舞台区 x,y,w,h（相对父窗口，嵌入用）
    pub screen_rect: (i32, i32, i32, i32),// 全屏区（沉浸用）
}

#[derive(Clone, Debug, Default)]
struct Session {
    active: bool,
    hwnd: Hwnd,
    pid: u32,
    mode: String,
}

static SESSION: Mutex<Session> = Mutex::new(Session {
    active: false, hwnd: 0, pid: 0, mode: String::new(),
});
static HOTKEY_RUNNING: AtomicBool = AtomicBool::new(false);

/// Alt+Q 全局热键：注册到 NULL 窗口，由本线程消息队列接收 WM_HOTKEY。
/// 沉浸全屏下点游窗口被隐藏，这是键盘用户返回游戏的唯一途径（手柄用 LT+RT，前端已实现）。
#[cfg(windows)]
fn spawn_hotkey_thread(app: AppHandle) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_NOREPEAT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};
    if HOTKEY_RUNNING.swap(true, Ordering::SeqCst) { return; } // 已在运行
    std::thread::spawn(move || {
        const HK_ID: i32 = 1;
        const VK_Q: u32 = 0x51;
        // hwnd=NULL：热键消息投递到本线程消息队列
        let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), HK_ID, MOD_ALT | MOD_NOREPEAT, VK_Q) };
        if ok == 0 {
            HOTKEY_RUNNING.store(false, Ordering::SeqCst);
            return;
        }
        let mut msg: MSG = unsafe { std::mem::zeroed() };
        // GetMessage 阻塞直到有消息；WM_QUIT(0) 时返回 0
        while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
            if msg.message == WM_HOTKEY && msg.wParam as i32 == HK_ID {
                if is_active() { host_back(&app); }
                break; // 返回后退出热键线程
            }
        }
        unsafe { UnregisterHotKey(std::ptr::null_mut(), HK_ID); }
        HOTKEY_RUNNING.store(false, Ordering::SeqCst);
    });
}

#[cfg(not(windows))]
fn spawn_hotkey_thread(_app: AppHandle) {}
static EPID: Mutex<u32> = Mutex::new(0); // 监控线程所属 pid，供返回键判断

fn status(app: &AppHandle, phase: &str, message: &str, mode: &str) {
    let _ = app.emit("game-host-status", json!({
        "phase": phase, "mode": mode, "message": message
    }));
}

fn ended(app: &AppHandle, reason: &str) {
    let mut s = SESSION.lock().unwrap();
    if !s.active { return; }
    // 清理：还原窗口
    if s.hwnd != 0 {
        win32::detach(s.hwnd);
    }
    s.active = false;
    s.hwnd = 0;
    drop(s);
    let _ = app.emit("game-host-ended", json!({ "reason": reason }));
}

/// 给游戏窗口打分：exe 路径在 exeDir 下、可见、有标题、非 owner 的窗口优先
fn score_window(w: &win32::WinInfo, exe_dir: &str, pid: u32) -> i32 {
    if w.pid == 0 { return -1000; }
    let mut score = 0i32;
    let exe = win32::process_path(w.pid).to_lowercase();
    if !exe_dir.is_empty() && exe.starts_with(exe_dir) { score += 60; }
    if pid != 0 && w.pid == pid { score += 40; }
    if w.visible { score += 20; }
    if !w.title.is_empty() { score += 15; }
    if w.owner == 0 { score += 10; }
    if w.rect.2 >= 400 && w.rect.3 >= 300 { score += 15; }
    // 排除点游自己、常见系统窗口
    let cls = w.cls.to_lowercase();
    if cls.contains("tauri") || cls.contains("chrome_widget") { return -1000; }
    score
}

fn find_game_window(opt: &HostOpt) -> Option<win32::WinInfo> {
    let deadline = Instant::now() + Duration::from_millis(FIND_TIMEOUT_MS);
    let baseline: std::collections::HashSet<Hwnd> = opt.baseline.iter().copied().collect();
    let mut path_cache: std::collections::HashMap<u32, String> = std::collections::HashMap::new();
    while Instant::now() < deadline {
        let all = win32::enum_windows();
        let mut best: Option<(i32, win32::WinInfo)> = None;
        for w in all {
            if !w.visible || w.owner != 0 || baseline.contains(&w.hwnd) { continue; }
            if w.rect.2 < 200 || w.rect.3 < 150 { continue; }
            if w.title.is_empty() { continue; }
            let score = score_window(&w, &opt.exe_dir, opt.pid);
            if score < 0 { continue; }
            if best.as_ref().map(|(s, _)| score > *s).unwrap_or(true) {
                best = Some((score, w));
            }
        }
        if let Some((score, w)) = best {
            if score >= 20 { return Some(w); }
        }
        path_cache.clear();
        std::thread::sleep(Duration::from_millis(350));
    }
    None
}

/// 启动接管（非阻塞，后台线程处理）
pub fn start(app: AppHandle, opt: HostOpt) {
    // 结束旧会话
    ended(&app, "stopped");

    *EPID.lock().unwrap() = opt.pid;
    if opt.mode == "window" || opt.pid == 0 || opt.parent_hwnd == 0 {
        status(&app, "skipped", "使用独立窗口", "window");
        return;
    }

    status(&app, "searching", "正在等待游戏窗口…", &opt.mode);
    let app2 = app.clone();
    std::thread::spawn(move || {
        let found = match find_game_window(&opt) {
            Some(w) => w,
            None => {
                status(&app2, "fallback", "没有捕捉到游戏窗口，已改为独立窗口", "window");
                ended(&app2, "notfound");
                return;
            }
        };
        // 给渲染层一点初始化时间
        std::thread::sleep(Duration::from_millis(420));
        if !win32::is_window(found.hwnd) {
            ended(&app2, "notfound");
            return;
        }

        let ok = if opt.mode == "embed" {
            win32::embed(found.hwnd, opt.parent_hwnd,
                opt.stage_rect.0, opt.stage_rect.1, opt.stage_rect.2, opt.stage_rect.3)
        } else {
            win32::overlay(found.hwnd, opt.screen_rect.0, opt.screen_rect.1,
                opt.screen_rect.2, opt.screen_rect.3)
        };
        if !ok {
            status(&app2, "fallback", "游戏窗口无法接管，已改为独立窗口", "window");
            ended(&app2, "failed");
            return;
        }

        win32::show(found.hwnd);
        {
            let mut s = SESSION.lock().unwrap();
            s.active = true; s.hwnd = found.hwnd; s.pid = opt.pid; s.mode = opt.mode.clone();
        }
        let attached_msg = if opt.mode == "embed" { "游戏已嵌入客户端" } else { "已进入沉浸模式 · Alt+Q 返回点游" };
        status(&app2, "attached", attached_msg, &opt.mode);
        // 注册 Alt+Q 全局返回键（沉浸全屏下点游窗口隐藏时，键盘用户靠它返回）
        spawn_hotkey_thread(app2.clone());
        // 延迟补焦点（RetroArch pause_nonactive 需要）
        let h = found.hwnd;
        let app3 = app2.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            if SESSION.lock().unwrap().active { win32::focus(h); }
            let _ = &app3;
        });

        // 监控：窗口消失或进程结束 → ended
        loop {
            std::thread::sleep(Duration::from_millis(WATCH_INTERVAL_MS));
            let s = SESSION.lock().unwrap();
            if !s.active { drop(s); break; }
            let hw = s.hwnd; let pd = s.pid;
            drop(s);
            let gone = !win32::is_window(hw) || !win32::process_alive(pd);
            if gone {
                let reason = if win32::is_window(hw) { "closed" } else { "closed" };
                ended(&app2, reason);
                break;
            }
        }
    });
}

/// 返回：停止接管并关闭游戏
pub fn host_back(app: &AppHandle) {
    let hwnd = SESSION.lock().unwrap().hwnd;
    if hwnd != 0 { win32::close(hwnd); }
    ended(app, "stopped");
}

/// 弹出为独立窗口（不关游戏）
pub fn host_pop(app: &AppHandle) {
    let hwnd = SESSION.lock().unwrap().hwnd;
    if hwnd != 0 { win32::detach(hwnd); }
    ended(app, "popped");
}

pub fn host_state() -> Value {
    let s = SESSION.lock().unwrap();
    json!({
        "active": s.active,
        "mode": if s.active { s.mode.clone() } else { "window".into() },
        "supported": cfg!(windows)
    })
}

pub fn is_active() -> bool { SESSION.lock().unwrap().active }

/// 处理 Alt+Q 返回键（由主循环的全局热键线程调用）
pub fn on_hotkey_back(app: &AppHandle) {
    if is_active() { host_back(app); }
}

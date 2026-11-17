#![allow(dead_code)]
/**
 * Win32 原生窗口操作 —— 对应 Electron 版 main/win32.js
 * 只用 user32 / kernel32，加载失败时所有操作安全降级为空操作。
 */
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

pub type Hwnd = isize;

const GW_HWNDNEXT: u32 = 2;
const GW_OWNER: u32 = 4;
const GWL_STYLE: i32 = -16;

// SetWindowPos flags
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_FRAMECHANGED: u32 = 0x0020;
const SWP_SHOWWINDOW: u32 = 0x0040;
const SWP_NOSIZE: u32 = 0x0001;
const SWP_NOMOVE: u32 = 0x0002;

#[derive(Clone, Debug)]
pub struct WinInfo {
    pub hwnd: Hwnd,
    pub visible: bool,
    pub title: String,
    pub cls: String,
    pub pid: u32,
    pub owner: Hwnd,
    pub rect: (i32, i32, i32, i32), // left, top, w, h
    pub style: u32,
}

fn hwnd(h: Hwnd) -> HWND { h as HWND }

unsafe fn text_of(h: Hwnd, get: unsafe extern "system" fn(HWND, *mut u16, i32) -> i32) -> String {
    let mut buf = [0u16; 512];
    let n = get(hwnd(h), buf.as_mut_ptr(), 512);
    if n <= 0 { return String::new(); }
    let len = (n as usize).min(511);
    String::from_utf16_lossy(&buf[..len]).split('\0').next().unwrap_or("").to_string()
}

unsafe fn pid_of(h: Hwnd) -> u32 {
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd(h), &mut pid);
    pid
}

fn rect_of(h: Hwnd) -> (i32, i32, i32, i32) {
    unsafe {
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        if GetWindowRect(hwnd(h), &mut r) != 0 {
            (r.left, r.top, r.right - r.left, r.bottom - r.top)
        } else {
            (0, 0, 0, 0)
        }
    }
}

/// 枚举所有顶层窗口（不用回调，避免跨进程回调限制）
pub fn enum_windows() -> Vec<WinInfo> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    unsafe {
        let mut h = GetTopWindow(std::ptr::null_mut()) as Hwnd;
        let mut i = 0;
        while h != 0 && i < 1024 && seen.insert(h) {
            i += 1;
            let visible = IsWindowVisible(hwnd(h)) != 0;
            let title = text_of(h, GetWindowTextW);
            let cls = text_of(h, GetClassNameW);
            let pid = pid_of(h);
            let owner = GetWindow(hwnd(h), GW_OWNER) as Hwnd;
            let style = GetWindowLongPtrW(hwnd(h), GWL_STYLE) as u32;
            out.push(WinInfo { hwnd: h, visible, title, cls, pid, owner, rect: rect_of(h), style });
            h = GetWindow(hwnd(h), GW_HWNDNEXT) as Hwnd;
        }
    }
    out
}

pub fn hwnd_set() -> std::collections::HashSet<Hwnd> {
    enum_windows().into_iter().map(|w| w.hwnd).collect()
}

pub fn is_window(h: Hwnd) -> bool {
    if h == 0 { return false; }
    unsafe { IsWindow(hwnd(h)) != 0 }
}

pub fn window_rect(h: Hwnd) -> (i32, i32, i32, i32) { rect_of(h) }

pub fn client_rect(h: Hwnd) -> (i32, i32) {
    unsafe {
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        if GetClientRect(hwnd(h), &mut r) != 0 {
            (r.right - r.left, r.bottom - r.top)
        } else { (0, 0) }
    }
}

pub fn process_alive(pid: u32) -> bool {
    if pid == 0 { return false; }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h == std::ptr::null_mut() { return false; }
        let mut code = 0u32;
        let ok = windows_sys::Win32::System::Threading::GetExitCodeProcess(h, &mut code);
        windows_sys::Win32::Foundation::CloseHandle(h);
        // 活着的进程退出码恒为 STILL_ACTIVE(259)。旧写法 `code != 0` 会把
        // 「已退出、退出码非 0」的游戏也当成还在跑，退出检测就永远等不到。
        ok != 0 && code == 259
    }
}

/// 进程可执行文件名（不含目录，不含 .exe），用于识别调试器
pub fn process_exe_stem(pid: u32) -> String {
    let p = process_path(pid);
    if p.is_empty() { return String::new(); }
    let name = p.rsplit(['\\', '/']).next().unwrap_or("");
    let stem = name.rsplit_once('.').map(|(a, _)| a).unwrap_or(name);
    stem.to_lowercase()
}

/// 当前在跑的所有进程的 exe 名（小写）
pub fn running_exe_stems() -> Vec<String> {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE { return out; }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                if !name.is_empty() {
                    let stem = name.rsplit_once('.').map(|(a, _)| a).unwrap_or(&name);
                    out.push(stem.to_lowercase());
                }
                if Process32NextW(snap, &mut entry) == 0 { break; }
            }
        }
        windows_sys::Win32::Foundation::CloseHandle(snap);
    }
    out
}

/// 进程 exe 完整路径
pub fn process_path(pid: u32) -> String {
    if pid == 0 { return String::new(); }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h == std::ptr::null_mut() { return String::new(); }
        let mut buf = [0u16; 1024];
        let mut size = 1024u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut size);
        windows_sys::Win32::Foundation::CloseHandle(h);
        if ok == 0 { return String::new(); }
        String::from_utf16_lossy(&buf[..(size as usize).min(1024)])
    }
}

/// 主窗口句柄（Tauri WebviewWindow 的 native handle）—— 由主进程传入，这里不直接取
/// embed：把游戏窗口设为点游窗口的子窗口并铺满舞台区
pub fn embed(child: Hwnd, parent: Hwnd, x: i32, y: i32, w: i32, h: i32) -> bool {
    if !is_window(child) || !is_window(parent) { return false; }
    unsafe {
        // 先调尺寸（普通顶层窗口状态下，让渲染器有机会重建交换链）
        SetWindowPos(hwnd(child), std::ptr::null_mut(), 0, 0, w, h,
            SWP_NOZORDER | SWP_NOACTIVATE);
        // 换父窗口
        SetParent(hwnd(child), hwnd(parent));
        // 去掉边框/系统菜单，变成纯子窗口
        let style = GetWindowLongPtrW(hwnd(child), GWL_STYLE) as u32;
        let new_style = (style & !(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX))
            | WS_CHILD;
        #[cfg(target_pointer_width = "64")]
        SetWindowLongPtrW(hwnd(child), GWL_STYLE, new_style as isize);
        SetWindowPos(hwnd(child), std::ptr::null_mut(), x, y, w, h,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
        true
    }
}

/// overlay：沉浸全屏——置顶、铺满屏幕、去边框
pub fn overlay(h: Hwnd, x: i32, y: i32, w: i32, hh: i32) -> bool {
    if !is_window(h) { return false; }
    unsafe {
        let style = GetWindowLongPtrW(hwnd(h), GWL_STYLE) as u32;
        let new_style = style & !(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
        #[cfg(target_pointer_width = "64")]
        SetWindowLongPtrW(hwnd(h), GWL_STYLE, new_style as isize);
        SetWindowPos(hwnd(h), HWND_TOPMOST, x, y, w, hh,
            SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
        true
    }
}

/// move：调整接管窗口位置尺寸
pub fn move_window(h: Hwnd, x: i32, y: i32, w: i32, hh: i32) {
    if !is_window(h) { return; }
    unsafe {
        SetWindowPos(hwnd(h), std::ptr::null_mut(), x, y, w, hh,
            SWP_NOZORDER | SWP_NOACTIVATE);
    }
}

/// detach：还原为独立窗口（SetParent(NULL) + 恢复样式 + 置顶取消）
pub fn detach(h: Hwnd) {
    if !is_window(h) { return; }
    unsafe {
        SetParent(hwnd(h), std::ptr::null_mut());
        let style = GetWindowLongPtrW(hwnd(h), GWL_STYLE) as u32;
        let new_style = (style & !WS_CHILD) | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
        #[cfg(target_pointer_width = "64")]
        SetWindowLongPtrW(hwnd(h), GWL_STYLE, new_style as isize);
        SetWindowPos(hwnd(h), HWND_NOTOPMOST, 0, 0, 0, 0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }
}

pub fn focus(h: Hwnd) {
    if !is_window(h) { return; }
    unsafe {
        // AttachThreadInput 提升跨进程置前成功率
        let fg = GetForegroundWindow();
        let tid_fg = GetWindowThreadProcessId(fg, std::ptr::null_mut());
        let tid_target = GetWindowThreadProcessId(hwnd(h), std::ptr::null_mut());
        let attached = tid_fg != tid_target && windows_sys::Win32::System::Threading::AttachThreadInput(tid_fg, tid_target, 1) != 0;
        SetForegroundWindow(hwnd(h));
        BringWindowToTop(hwnd(h));
        SetFocus(hwnd(h));
        if attached { windows_sys::Win32::System::Threading::AttachThreadInput(tid_fg, tid_target, 0); }
    }
}

pub fn show(h: Hwnd) { if is_window(h) { unsafe { ShowWindow(hwnd(h), SW_SHOW); } } }
pub fn hide(h: Hwnd) { if is_window(h) { unsafe { ShowWindow(hwnd(h), SW_HIDE); } } }
pub fn minimize(h: Hwnd) { if is_window(h) { unsafe { ShowWindow(hwnd(h), SW_MINIMIZE); } } }

pub fn close(h: Hwnd) {
    if is_window(h) { unsafe { PostMessageW(hwnd(h), WM_CLOSE, 0, 0); } }
}

#[cfg(all(test, windows))]
mod tests {
    /// 已经退出的进程不能再被当成「还在运行」，否则游戏窗口关了也不会回到点游
    #[test]
    fn exited_process_is_not_alive() {
        let mut child = std::process::Command::new("cmd")
            .args(["/c", "exit", "3"])
            .spawn()
            .expect("起不了 cmd");
        let pid = child.id();
        let _ = child.wait();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!super::process_alive(pid), "退出码非 0 的已退出进程被误判为存活");
    }

    #[test]
    fn running_exe_list_is_not_empty() {
        let list = super::running_exe_stems();
        assert!(list.len() > 3, "进程表扫描结果异常：{}", list.len());
        assert!(list.iter().all(|s| !s.ends_with(".exe")), "exe 名应该已经去掉扩展名");
    }
}

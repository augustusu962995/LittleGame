//! 运行环境自检（防调试 / 反分析）
//!
//! 定位：抬门槛，不是不可破。本地程序永远有办法绕过，这里做的是让「随手挂个
//! 调试器改内存、改返回值」变得麻烦，正常玩家完全无感。
//!
//! 检查三件事：
//!   1) 当前进程是否被附加调试器（IsDebuggerPresent / CheckRemoteDebuggerPresent）；
//!   2) 是否有已知的调试器 / 反汇编器在跑（x64dbg、IDA、OllyDbg…）；
//!   3) 连续命中才动手 —— 偶发误报（杀软、系统工具短暂附加）不会直接踢人。
//!
//! release 构建才启用；debug 构建（我们自己开发调试）跳过。

/// 已知的调试 / 静态分析工具（按 exe 名精确比较，不做子串匹配，
/// 否则一个叫 "identity.exe" 的软件就会被误伤）
const DEBUGGER_EXES: &[&str] = &[
    "x32dbg", "x64dbg", "x96dbg", "ollydbg", "ida", "ida64", "idaw", "idag",
    "windbg", "windbgx", "scylla", "scylla_x64", "processhacker",
];

#[cfg(windows)]
fn debugger_attached() -> bool {
    use std::ffi::c_void;
    use windows_sys::Win32::System::Diagnostics::Debug::{CheckRemoteDebuggerPresent, IsDebuggerPresent};

    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
    }

    unsafe {
        if IsDebuggerPresent() != 0 {
            return true;
        }
        let mut present: i32 = 0;
        let handle = GetCurrentProcess();
        if CheckRemoteDebuggerPresent(handle, &mut present) != 0 && present != 0 {
            return true;
        }
    }
    false
}

#[cfg(not(windows))]
fn debugger_attached() -> bool {
    false
}

/// 有没有已知调试器在跑（每 2.5 秒才扫一次进程表，开销可忽略）
#[cfg(windows)]
fn tool_running() -> bool {
    crate::win32::running_exe_stems()
        .iter()
        .any(|s| DEBUGGER_EXES.contains(&s.as_str()))
}

#[cfg(not(windows))]
fn tool_running() -> bool {
    false
}

/// 启动后台自检线程
pub fn start(app: tauri::AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    std::thread::spawn(move || {
        use tauri::Emitter;
        let mut strikes = 0u32;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(2500));
            let attached = debugger_attached();
            let tool = !attached && tool_running();
            if attached || tool {
                strikes += 1;
                if strikes == 1 {
                    let _ = app.emit("app-guard", serde_json::json!({
                        "reason": if attached { "detected-debugger" } else { "detected-tool" },
                        "message": if attached {
                            "检测到调试环境，功能受限"
                        } else {
                            "检测到调试工具在运行，功能受限"
                        }
                    }));
                }
                if strikes >= 3 {
                    // 连续三次命中：直接退出，不给挂调试器改逻辑的机会
                    std::process::exit(0);
                }
            } else {
                strikes = 0;
            }
        }
    });
}

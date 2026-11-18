//! 文件 / 目录选择对话框
//!
//! 关键点：不要在同步 command 里用 mpsc 死等——同步 command 跑在主线程，
//! 阻塞后对话框回调永远进不来，界面直接卡死（旧版 dialog_pick_folder 就是这个 bug）。
//! 这里统一走 async command + spawn_blocking 等 channel，主线程始终能跑回调。

use std::path::PathBuf;
use tauri_plugin_dialog::DialogExt;

pub async fn pick_folder(app: tauri::AppHandle) -> Option<String> {
    let dlg = app.dialog();
    let (tx, rx) = std::sync::mpsc::channel();
    dlg.file().pick_folder(move |p| {
        let _ = tx.send(p.map(|x| x.to_string()));
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
}

/// 多选文件（用于快捷方式批量导入）
pub async fn pick_files(
    app: tauri::AppHandle,
    title: String,
    filters: Vec<(String, Vec<String>)>,
) -> Option<Vec<String>> {
    let dlg = app.dialog();
    let mut b = dlg.file().set_title(title);
    for (name, exts) in &filters {
        let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
        b = b.add_filter(name.clone(), &refs);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    b.pick_files(move |list| {
        let _ = tx.send(list.map(|v| v.into_iter().map(|x| x.to_string()).collect::<Vec<_>>()));
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
}

pub async fn pick_file(
    app: tauri::AppHandle,
    title: String,
    default_dir: Option<PathBuf>,
    filters: Vec<(String, Vec<String>)>,
) -> Option<String> {
    let dlg = app.dialog();
    let mut b = dlg.file().set_title(title);
    if let Some(d) = default_dir {
        if d.exists() { b = b.set_directory(d); }
    }
    for (name, exts) in &filters {
        let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
        b = b.add_filter(name.clone(), &refs);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    b.pick_file(move |p| {
        let _ = tx.send(p.map(|x| x.to_string()));
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
}

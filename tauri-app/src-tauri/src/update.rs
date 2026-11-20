#![allow(dead_code)]
/**
 * 自动更新 —— 对应 Electron 版 main.js update:check / update:download / update:openPage
 * 下载只落盘到用户「下载」目录并提示手动覆盖（与 Electron 版行为一致，不自动替换/重启）。
 */
use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};

const LEGACY_URL: &str = "https://dianyou-littlegame.app.workbuddy.host/update.json?sharecode=ZFC5Y6GK34";

fn update_sources(data_dir: &std::path::Path) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(u) = std::env::var("DIANYOU_UPDATE_URL") { if !u.is_empty() { out.push(u); } }
    let us = data_dir.join("..").join("main").join("update-source.json");
    let src = std::fs::read_to_string(&us).ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    if let Some(s) = src {
        let owner = s.get("owner").and_then(|v| v.as_str()).unwrap_or("");
        let repo = s.get("repo").and_then(|v| v.as_str()).unwrap_or("");
        let branch = s.get("branch").and_then(|v| v.as_str()).unwrap_or("master");
        if !owner.is_empty() && !repo.is_empty() {
            out.push(format!("https://gitee.com/{}/{}/raw/{}/update.json", owner, repo, branch));
        }
    }
    // 内置兜底源
    out.push(format!("https://gitee.com/one1eno/dianyou/raw/master/update.json"));
    out.push(LEGACY_URL.to_string());
    out
}

fn cmp_version(a: &str, b: &str) -> i32 {
    let pa: Vec<i64> = a.split(|c: char| c == '.' || c == '-' || c == '+')
        .map(|x| x.parse::<i64>().unwrap_or(0)).collect();
    let pb: Vec<i64> = b.split(|c: char| c == '.' || c == '-' || c == '+')
        .map(|x| x.parse::<i64>().unwrap_or(0)).collect();
    for i in 0..pa.len().max(pb.len()) {
        let d = pa.get(i).copied().unwrap_or(0) - pb.get(i).copied().unwrap_or(0);
        if d != 0 { return if d > 0 { 1 } else { -1 }; }
    }
    0
}

fn http_get(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(url).send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(format!("HTTP {}", resp.status())); }
    Ok(resp.bytes().map_err(|e| e.to_string())?.to_vec())
}

/// 检查更新
pub fn check(data_dir: &std::path::Path, current: &str) -> Value {
    let mut info: Option<Value> = None;
    let mut last_err = String::new();
    for url in update_sources(data_dir) {
        match http_get(&url) {
            Ok(bytes) => {
                if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                    if v.get("version").and_then(|x| x.as_str()).is_some() {
                        info = Some(v); break;
                    }
                }
            }
            Err(e) => last_err = e,
        }
    }
    let info = match info {
        Some(v) => v,
        None => return json!({"ok":false,"current":current,"error":format!("连不上更新地址{}", if last_err.is_empty(){String::new()}else{format!("：{}",last_err)})}),
    };
    let latest = info.get("version").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if latest.is_empty() { return json!({"ok":false,"current":current,"error":"更新清单里没有版本号"}); }
    let parts: Vec<Value> = info.get("parts").and_then(|v| v.as_array())
        .map(|a| a.iter().filter(|p| {
            p.get("url").and_then(|u| u.as_str()).map(|s| s.starts_with("http://") || s.starts_with("https://")).unwrap_or(false)
        }).take(8).cloned().collect())
        .unwrap_or_default();
    let notes: Vec<Value> = info.get("notes").and_then(|v| v.as_array())
        .map(|a| a.iter().take(12).cloned().collect()).unwrap_or_default();
    json!({
        "ok": true,
        "current": current,
        "latest": latest,
        "newer": cmp_version(&latest, current) > 0,
        "notes": notes,
        "url": info.get("url").and_then(|v| v.as_str()).unwrap_or(""),
        "page": info.get("page").and_then(|v| v.as_str()).unwrap_or(""),
        "size": info.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
        "parts": parts,
        "name": info.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "date": info.get("date").and_then(|v| v.as_str()).unwrap_or("")
    })
}

fn downloads_dir() -> PathBuf {
    #[cfg(windows)]
    {
        // 用户下载目录：优先 USERPROFILE\Downloads，其次 %USERPROFILE%
        if let Ok(up) = std::env::var("USERPROFILE") {
            let d = PathBuf::from(&up).join("Downloads");
            if d.exists() { return d; }
            return PathBuf::from(up);
        }
    }
    std::env::temp_dir()
}

fn emit_progress(app: &AppHandle, phase: &str, pct: f64, message: &str) {
    emit_progress_bytes(app, phase, pct, message, 0, 0);
}

/// 带字节数的进度事件：渲染层读 received/total 显示 "x / y MB"
fn emit_progress_bytes(app: &AppHandle, phase: &str, pct: f64, message: &str, received: u64, total: u64) {
    let _ = app.emit("update-progress", json!({
        "phase": phase, "percent": pct, "message": message,
        "received": received, "total": total
    }));
}

/// 下载分卷到下载目录（每片校验 sha256），返回落盘文件列表。不自动覆盖/重启。
pub fn download(app: AppHandle, parts: Vec<Value>, name: &str) -> Value {
    if parts.is_empty() { return json!({"ok":false,"error":"没有可下载的分卷"}); }
    let dir = downloads_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return json!({"ok":false,"error":"无法创建下载目录"});
    }
    let mut safe_name = name.replace(|c: char| c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|', "_");
    // 前端调用不传 name 时，从第一个分卷 URL 推断文件名（去掉 .partN 后缀）
    if safe_name.is_empty() {
        if let Some(first) = parts.first().and_then(|p| p.get("url")).and_then(|v| v.as_str()) {
            let seg = first.rsplit('/').next().unwrap_or("update.zip");
            safe_name = seg.split(".part").next().unwrap_or(seg).to_string();
        }
        if safe_name.is_empty() { safe_name = "dianyou-update.zip".to_string(); }
    }
    let mut files = Vec::new();
    let total = parts.len();
    for (i, part) in parts.iter().enumerate() {
        let url = part.get("url").and_then(|v| v.as_str()).unwrap_or("");
        let expect = part.get("sha256").and_then(|v| v.as_str()).unwrap_or("");
        emit_progress(&app, "start", (i as f64 / total as f64) * 100.0,
            &format!("正在下载第 {}/{} 个分卷…", i + 1, total));
        let client = match reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(600))
            .redirect(reqwest::redirect::Policy::limited(10)).build() {
            Ok(c) => c, Err(e) => return json!({"ok":false,"error":e.to_string()}),
        };
        let resp = match client.get(url).send() {
            Ok(r) => r, Err(e) => return json!({"ok":false,"error":format!("下载失败：{}",e)}),
        };
        if !resp.status().is_success() {
            return json!({"ok":false,"error":format!("下载失败：HTTP {}",resp.status())});
        }
        let file_name = if total > 1 { format!("{}.part{}", safe_name, i + 1) } else { safe_name.clone() };
        let dest = dir.join(&file_name);
        // 流式写入并计算 sha256
        use sha2::Digest;
        use std::io::Read;
        let mut hasher = sha2::Sha256::new();
        let mut resp = resp;
        let part_total = resp.content_length().unwrap_or(0);
        match std::fs::File::create(&dest) {
            Ok(mut f) => {
                let mut buf = [0u8; 65536];
                let mut received: u64 = 0;
                let mut last_emit = 0u64;
                loop {
                    match resp.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            hasher.update(&buf[..n]);
                            if f.write_all(&buf[..n]).is_err() {
                                return json!({"ok":false,"error":"写入文件失败"});
                            }
                            received += n as u64;
                            // 每 512KB 推一次进度，避免事件洪水
                            if received.saturating_sub(last_emit) >= 512 * 1024 {
                                last_emit = received;
                                let pct = if part_total > 0 {
                                    ((i as f64 + received as f64 / part_total as f64) / total as f64) * 100.0
                                } else { ((i as f64) / total as f64) * 100.0 };
                                emit_progress_bytes(&app, "download", pct,
                                    &format!("正在下载第 {}/{} 个分卷…", i + 1, total), received, part_total);
                            }
                        }
                        Err(e) => return json!({"ok":false,"error":format!("下载中断：{}",e)}),
                    }
                }
            }
            Err(e) => return json!({"ok":false,"error":format!("无法写入下载目录：{}",e)}),
        }
        let digest = hex::encode(hasher.finalize());
        if !expect.is_empty() && !digest.eq_ignore_ascii_case(expect) {
            let _ = std::fs::remove_file(&dest);
            return json!({"ok":false,"error":format!("第 {} 个分卷校验失败（sha256 不匹配）", i + 1)});
        }
        files.push(dest.to_string_lossy().to_string());
        emit_progress(&app, "done", ((i + 1) as f64 / total as f64) * 100.0,
            &format!("第 {}/{} 个分卷下载完成", i + 1, total));
    }
    // 多分卷自动合并成单个 zip（对齐 Electron），合并后删除分卷
    let mut merged: Option<String> = None;
    if files.len() > 1 {
        let final_path = dir.join(&safe_name);
        if let Ok(mut w) = std::fs::File::create(&final_path) {
            use std::io::Write;
            let mut ok = true;
            for f in &files {
                if let Ok(bytes) = std::fs::read(f) {
                    if w.write_all(&bytes).is_err() { ok = false; break; }
                } else { ok = false; break; }
            }
            if ok {
                merged = Some(final_path.to_string_lossy().to_string());
                for f in &files { let _ = std::fs::remove_file(f); }
            }
        }
    }
    let target = merged.clone().unwrap_or_else(|| files.first().cloned().unwrap_or_default());
    json!({
        "ok": true,
        "message": format!("更新包已下载到：{}（请手动解压覆盖安装目录）", target),
        "dir": dir.to_string_lossy().to_string(),
        "files": files,
        "merged": merged
    })
}

pub fn open_page(url: &str) -> Value {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return json!({"ok":false,"error":"地址无效"});
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = OsStr::new(url).encode_wide().chain(std::iter::once(0)).collect();
        let ret = unsafe { ShellExecuteW(std::ptr::null_mut(), std::ptr::null(), wide.as_ptr(),
            std::ptr::null(), std::ptr::null(), 5) };
        if ret as isize <= 32 { return json!({"ok":false,"error":"无法打开网页"}); }
    }
    json!({"ok":true})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cmp_version() {
        assert_eq!(cmp_version("1.19.2", "1.19.1"), 1);
        assert_eq!(cmp_version("1.19.2", "1.19.2"), 0);
        assert_eq!(cmp_version("1.19.2", "1.20.0"), -1);
        assert_eq!(cmp_version("2.0.0", "1.99.99"), 1);
        assert_eq!(cmp_version("1.19.2-beta", "1.19.2"), 0);
    }
}

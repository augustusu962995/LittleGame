//! 其余功能命令：封面抓取 / 性能档位 / 金手指 / 本地导入 / 帮助页 / 平台探测
//!
//! 原则：能在 Rust 里做实的就做实；确实做不了的（云目录、源同步、汉化词库）
//! 一律返回 `{ ok:false, error:"…"}`，让界面弹出人能看懂的提示，
//! 而不是旧版那种 `{ ok:true, items:[] }` —— 看起来成功、实际什么都没发生。

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};

use crate::{data_dir, emulators, read_json, write_json};

/* ============================================================ 工具 */

fn clean_title(name: &str) -> String {
    let mut t = name.trim().to_string();
    // Windows 快捷方式默认叫「游戏名 - 快捷方式」，不进标题
    for noise in [" - 快捷方式", " - Shortcut", " - 快捷方式)", " (快捷方式)"] {
        t = t.replace(noise, "");
    }
    for ext in [".lnk", ".url", ".exe", ".bat", ".cmd"] {
        if t.to_lowercase().ends_with(ext) {
            let n = t.len() - ext.len();
            t.truncate(n);
            break;
        }
    }
    t.split('_').collect::<Vec<_>>().join(" ")
        .split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 名字归一：只留字母数字，全小写（"Monster Hunter: World" → "monsterhunterworld"）
fn norm(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect()
}

fn md5_14(s: &str) -> String {
    use md5::{Digest, Md5};
    let mut h = Md5::new();
    h.update(s.as_bytes());
    format!("{:x}", h.finalize())[..14].to_string()
}

fn http_get(url: &str, timeout_secs: u64) -> Option<Vec<u8>> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .user_agent("Mozilla/5.0 LittleGame/1.20")
        .build()
        .ok()?;
    let resp = client.get(url).send().ok()?;
    if !resp.status().is_success() { return None; }
    if let Some(len) = resp.content_length() {
        if len > 16 * 1024 * 1024 { return None; }
    }
    resp.bytes().ok().map(|b| b.to_vec())
}

/* ============================================================ 封面 */

/// Steam 名称索引：name(归一) → appid。首次使用时读入内存，之后复用。
static APPLIST: std::sync::OnceLock<Vec<(String, u32)>> = std::sync::OnceLock::new();

fn applist(app: &tauri::AppHandle) -> &'static Vec<(String, u32)> {
    APPLIST.get_or_init(|| {
        use flate2::read::GzDecoder;
        use std::io::Read;
        let mut cands: Vec<PathBuf> = vec![data_dir(app).join("steam-applist.json.gz")];
        if let Ok(p) = app.path().resource_dir() {
            cands.push(p.join("assets").join("steam-applist.json.gz"));
            cands.push(p.join("steam-applist.json.gz"));
        }
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        cands.push(manifest.parent().unwrap().parent().unwrap().join("assets").join("steam-applist.json.gz"));

        for c in cands {
            if !c.is_file() { continue; }
            let Ok(raw) = fs::read(&c) else { continue };
            let mut gz = GzDecoder::new(&raw[..]);
            let mut text = String::new();
            if gz.read_to_string(&mut text).is_err() { continue; }
            let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
            let mut out = Vec::new();
            // 兼容两种结构：{"apps":[[name, appid], ...]} 或 [[name, appid], ...]
            let arr = v.get("apps").and_then(|x| x.as_array()).cloned()
                .or_else(|| v.as_array().cloned())
                .unwrap_or_default();
            for it in arr {
                let (name, id) = if let Some(a) = it.as_array() {
                    (a.first().and_then(|x| x.as_str()).unwrap_or("").to_string(),
                     a.get(1).and_then(|x| x.as_u64()).unwrap_or(0) as u32)
                } else if let Some(o) = it.as_object() {
                    (o.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                     o.get("appid").and_then(|x| x.as_u64()).unwrap_or(0) as u32)
                } else { continue };
                if name.is_empty() || id == 0 { continue; }
                out.push((norm(&name), id));
            }
            if !out.is_empty() { return out; }
        }
        Vec::new()
    })
}

fn lookup_appid(app: &tauri::AppHandle, title: &str) -> Option<u32> {
    let list = applist(app);
    if list.is_empty() { return None; }
    let key = norm(title);
    if key.is_empty() { return None; }
    // 1) 精确匹配
    if let Some((_, id)) = list.iter().find(|(n, _)| *n == key) { return Some(*id); }

    // 2) 剥离开头/结尾的噪音词与版本标识，再精确匹配。
    //    用户 ROM 名常带这些前后缀，导致和 Steam 官方名对不上。
    const NOISE_SUFFIX: &[&str] = &[
        "definitiveedition", "deluxeedition", "completeedition", "gameoftheyearedition",
        "gotyedition", "anniversaryedition", "collectorsedition", "ultimateedition",
        "remastered", "remake", "hd", "hdedition", "enhancededition", "digitaldeluxe",
        "edition", "version", "vga", "repack", "fitgirl", "cracked", "steam edition",
    ];
    const NOISE_PREFIX: &[&str] = &[
        "the", "playstation", "nintendo", "xbox", "pc", "steam",
    ];
    let mut candidates: Vec<String> = Vec::new();
    for s in NOISE_SUFFIX {
        let s = norm(s);
        if s.len() >= 2 && key.ends_with(&s) && key.len() > s.len() {
            candidates.push(key[..key.len() - s.len()].to_string());
        }
    }
    for p in NOISE_PREFIX {
        let p = norm(p);
        if !p.is_empty() && key.starts_with(&p) && key.len() > p.len() + 2 {
            candidates.push(key[p.len()..].to_string());
        }
    }
    for c in &candidates {
        if let Some((_, id)) = list.iter().find(|(n, _)| n == c) { return Some(*id); }
    }

    // 3) 包含式兜底：名称一方完整包含另一方，且较短者足够长（>=6 字符），避免误匹配。
    //    例如 "residentevil4" 与 "residentevil4remastered"。
    let mut best: Option<(usize, u32)> = None;
    for (n, id) in list {
        let short = std::cmp::min(n.len(), key.len());
        if short < 6 { continue; }
        if n.contains(&key) || key.contains(n) {
            if short > best.map(|x| x.0).unwrap_or(0) { best = Some((short, *id)); }
        }
    }
    best.map(|x| x.1)
}

fn steam_cover_url(appid: u32) -> String {
    format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{}/header.jpg", appid)
}

fn save_cover(app: &tauri::AppHandle, id: &str, bytes: &[u8]) -> Option<String> {
    let dir = data_dir(app);
    let rel = format!("custom/{}.jpg", id);
    let dest = dir.join("covers").join(&rel);
    if let Some(p) = dest.parent() { let _ = fs::create_dir_all(p); }
    fs::write(&dest, bytes).ok()?;
    // 记录到库里
    let mut lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        if let Some(g) = arr.iter_mut().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id)) {
            if let Some(o) = g.as_object_mut() {
                o.insert("cover".into(), json!(rel));
                o.insert("coverTried".into(), json!(0));
            }
        }
    }
    let _ = write_json(&dir.join("library.json"), &lib);
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:image/jpeg;base64,{}", b64))
}

fn game_by_id(app: &tauri::AppHandle, id: &str) -> Option<Value> {
    read_json(&data_dir(app).join("library.json"), json!({ "games": [] }))
        .get("games").and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id)).cloned())
}

/// 多源找封面（Steam → libretro 图库 → 必应图片），返回 (图片字节, 来源标记)
fn find_cover_bytes(app: &tauri::AppHandle, g: &Value) -> Option<(Vec<u8>, String)> {
    let title = g.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let platform = g.get("platform").and_then(|v| v.as_str()).unwrap_or("");
    // 1) Steam 官方 CDN
    if let Some(appid) = g.get("appid").and_then(|x| x.as_u64()).map(|x| x as u32)
        .or_else(|| lookup_appid(app, title))
    {
        if let Some(bytes) = http_get(&steam_cover_url(appid), 12) {
            return Some((bytes, "steam".into()));
        }
    }
    let dir = data_dir(app);
    let cache_dir = dir.join("index");
    // 2) libretro 图库（主机/街机 ROM 竖版盒绘）
    let plats = crate::platforms_json(app);
    let plist: Vec<Value> = plats.as_array().cloned().unwrap_or_default();
    let system = plist.iter()
        .find(|p| p.get("key").and_then(|v| v.as_str()) == Some(platform))
        .and_then(|p| p.get("system").and_then(|v| v.as_str()))
        .unwrap_or("");
    if !system.is_empty() {
        if let Some((bytes, name)) = crate::covers_lib::find_cover(system, title, &cache_dir) {
            return Some((bytes, format!("libretro:{}", name)));
        }
    }
    // 3) 必应图片兜底
    if let Some(bytes) = crate::covers_lib::bing_cover(title) {
        return Some((bytes, "bing".into()));
    }
    None
}

/// 按名称给单个游戏找封面
pub fn covers_fetch_one(app: &tauri::AppHandle, id: &str) -> Value {
    let game = match game_by_id(app, id) {
        Some(g) => g,
        None => return json!({ "ok": false, "error": "找不到这个游戏" }),
    };
    match find_cover_bytes(app, &game) {
        Some((bytes, how)) => match save_cover(app, id, &bytes) {
            Some(url) => {
                let _ = app.emit("game-cover", json!({ "id": id, "coverUrl": url }));
                json!({ "ok": true, "coverUrl": url, "how": how })
            }
            None => json!({ "ok": false, "error": "封面写入失败" }),
        },
        None => json!({ "ok": false, "error": "三个图源都没找到封面，可以手动填 AppID 再取一次" }),
    }
}

pub fn covers_fetch_appid(app: &tauri::AppHandle, id: &str, appid: &str) -> Value {
    let appid: u32 = match appid.trim().parse() {
        Ok(v) => v,
        Err(_) => return json!({ "ok": false, "error": "AppID 必须是数字" }),
    };
    match http_get(&steam_cover_url(appid), 20) {
        Some(bytes) => match save_cover(app, id, &bytes) {
            Some(url) => {
                let dir = data_dir(app);
                let mut lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
                if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
                    if let Some(g) = arr.iter_mut().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id)) {
                        if let Some(o) = g.as_object_mut() { o.insert("appid".into(), json!(appid)); }
                    }
                }
                let _ = write_json(&dir.join("library.json"), &lib);
                let _ = app.emit("game-cover", json!({ "id": id, "coverUrl": url }));
                json!({ "ok": true, "coverUrl": url, "how": "manual" })
            }
            None => json!({ "ok": false, "error": "封面写入失败" }),
        },
        None => json!({ "ok": false, "error": format!("AppID {} 没有取到图，确认一下数字对不对", appid) }),
    }
}

/// 批量补封面防重入：启动增强链与手动点击可能同时触发
static COVER_TASK_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 作用域退出时自动清除"正在补封面"标志（线程 panic 也能清）
struct CoverTaskGuard;
impl Drop for CoverTaskGuard {
    fn drop(&mut self) { COVER_TASK_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst); }
}
const COVER_TASK_GUARD: CoverTaskGuard = CoverTaskGuard;

/// 批量补封面：后台线程跑，进度用事件推给界面
fn fetch_batch(app: tauri::AppHandle, only: Option<Vec<String>>) {
    use std::sync::atomic::Ordering;
    if COVER_TASK_RUNNING.swap(true, Ordering::SeqCst) {
        let _ = app.emit("covers-progress", json!({
            "running": false, "added": 0, "total": 0, "skipped": "正在补封面中"
        }));
        return;
    }
    std::thread::spawn(move || {
        let _guard = COVER_TASK_GUARD;
        let dir = data_dir(&app);
        let lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
        let all = lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let targets: Vec<Value> = all.into_iter()
            .filter(|g| g.get("cover").map(|c| c.is_null()).unwrap_or(true))
            .filter(|g| !g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false))
            // 官方目录条目只是展示用、cover 为空是数据本身缺失，联网也补不到，
            // 跳过它们避免 150 个条目各等 15 秒超时（与 Electron fetchMissingCovers 一致）
            .filter(|g| g.get("sourceKey").and_then(|v| v.as_str()) != Some("catalog"))
            .filter(|g| match &only {
                Some(ids) => g.get("id").and_then(|x| x.as_str()).map(|i| ids.iter().any(|x| x == i)).unwrap_or(false),
                None => true,
            })
            .collect();
        let total = targets.len();
        let _ = app.emit("covers-progress", json!({ "done": 0, "total": total, "running": true }));
        let mut added = 0usize;
        for (i, g) in targets.iter().enumerate() {
            let id = g.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if let Some((bytes, how)) = find_cover_bytes(&app, g) {
                if let Some(url) = save_cover(&app, &id, &bytes) {
                    added += 1;
                    let _ = app.emit("game-cover", json!({ "id": id, "coverUrl": url, "how": how }));
                }
            }
            let _ = app.emit("covers-progress", json!({
                "done": i + 1, "total": total, "running": i + 1 < total
            }));
        }
        let _ = app.emit("covers-progress", json!({ "running": false, "added": added, "total": total }));
    });
}

pub fn covers_fetch(app: &tauri::AppHandle) -> Value {
    fetch_batch(app.clone(), None);
    json!({ "ok": true })
}

pub fn covers_fetch_for(app: &tauri::AppHandle, ids: &Value) -> Value {
    let list: Vec<String> = ids.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let total = list.len();
    fetch_batch(app.clone(), Some(list));
    json!({ "ok": true, "total": total })
}

/* ============================================================ 性能档位（Ryujinx） */

const PERF_BACKUP: &str = ".dianyou.bak";

fn ryujinx_configs(dir: &Path) -> Vec<(String, PathBuf, PathBuf)> {
    // (label, exe, config.json)
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else { return out };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !name.to_lowercase().contains("ryujinx") { continue; }
        let p = e.path();
        if !p.is_dir() { continue; }
        let exe = p.join("Ryujinx.exe");
        let exe = if exe.is_file() {
            exe
        } else {
            match fs::read_dir(&p).ok().and_then(|rd| rd.flatten().find(|f| {
                let n = f.file_name().to_string_lossy().to_lowercase();
                n.starts_with("ryujinx") && n.ends_with(".exe")
            })) {
                Some(f) => f.path(),
                None => continue,
            }
        };
        let cfg = p.join("portable").join("Config.json");
        if cfg.is_file() { out.push((name, exe, cfg)); }
    }
    out
}

fn detect_preset(cfg: &Value) -> &'static str {
    let scale = cfg.get("res_scale").and_then(|v| v.as_f64()).unwrap_or(1.0);
    let quiet = cfg.get("enable_file_log").and_then(|v| v.as_bool()) == Some(false)
        && cfg.get("logging_enable_guest").and_then(|v| v.as_bool()) == Some(false)
        && cfg.get("logging_enable_stub").and_then(|v| v.as_bool()) == Some(false);
    if !quiet { return "custom"; }
    if scale <= 1.0 { "smooth" } else if scale == 2.0 { "balanced" } else { "quality" }
}

pub fn perf_status(app: &tauri::AppHandle) -> Value {
    let dir = data_dir(app);
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let root = settings.get("emulatorRoot").and_then(|v| v.as_str()).unwrap_or("");
    let mut items = Vec::new();
    if !root.is_empty() {
        for (label, exe, cfg) in ryujinx_configs(Path::new(root)) {
            let data = read_json(&cfg, Value::Null);
            if data.is_null() {
                items.push(json!({ "key": format!("ryujinx:{}", label), "label": label, "kind": "ryujinx",
                    "file": cfg.to_string_lossy(), "ok": false, "error": "配置文件读不出来", "preset": Value::Null }));
                continue;
            }
            items.push(json!({
                "key": format!("ryujinx:{}", label),
                "label": label,
                "kind": "ryujinx",
                "file": cfg.to_string_lossy(),
                "exe": exe.to_string_lossy(),
                "ok": true,
                "hasBackup": cfg.with_file_name("Config.json.dianyou.bak").exists()
                    || PathBuf::from(format!("{}{}", cfg.to_string_lossy(), PERF_BACKUP)).exists(),
                "preset": detect_preset(&data),
                "current": {
                    "resScale": data.get("res_scale").and_then(|v| v.as_f64()).unwrap_or(1.0),
                    "fileLog": data.get("enable_file_log").and_then(|v| v.as_bool()).unwrap_or(true),
                    "console": data.get("show_console").and_then(|v| v.as_bool()).unwrap_or(true),
                    "backend": data.get("graphics_backend").and_then(|v| v.as_str()).unwrap_or("Vulkan")
                }
            }));
        }
    }
    json!({
        "items": items,
        "presets": [
            { "key": "smooth",   "label": "流畅优先", "desc": "原生分辨率渲染，帧数最高，画面略软" },
            { "key": "balanced", "label": "均衡",     "desc": "2 倍分辨率，画面清晰，主流显卡够用" },
            { "key": "quality",  "label": "高清优先", "desc": "3 倍分辨率，最清晰，对显卡要求最高" }
        ]
    })
}

fn perf_target(app: &tauri::AppHandle, file: &str) -> Option<PathBuf> {
    // 只允许改我们自己扫出来的配置文件，杜绝渲染层传任意路径来写盘
    let dir = data_dir(app);
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let root = settings.get("emulatorRoot").and_then(|v| v.as_str()).unwrap_or("");
    if root.is_empty() { return None; }
    let want = Path::new(file).canonicalize().ok()?;
    for (_, _, cfg) in ryujinx_configs(Path::new(root)) {
        if let Ok(p) = cfg.canonicalize() {
            if p == want { return Some(cfg); }
        }
    }
    None
}

/// 把预设写进指定配置文件（含首次备份 / 原子写），不依赖 AppHandle
pub fn apply_preset(cfg: &Path, preset: &str) -> Value {
    let backup = PathBuf::from(format!("{}{}", cfg.to_string_lossy(), PERF_BACKUP));
    if !backup.exists() {
        if fs::copy(cfg, &backup).is_err() {
            return json!({ "ok": false, "error": "备份原配置失败，已放弃修改" });
        }
    }
    let mut data = read_json(&backup.to_path_buf(), Value::Null);
    if data.is_null() { return json!({ "ok": false, "error": "备份文件读不出来" }); }
    let scale = match preset {
        "smooth" => 1.0,
        "balanced" => 2.0,
        "quality" => 3.0,
        _ => return json!({ "ok": false, "error": "未知的性能档位" }),
    };
    if let Some(o) = data.as_object_mut() {
        o.insert("res_scale".into(), json!(scale));
        o.insert("enable_file_log".into(), json!(false));
        o.insert("logging_enable_guest".into(), json!(false));
        o.insert("logging_enable_stub".into(), json!(false));
        o.insert("logging_enable_info".into(), json!(true));
        o.insert("logging_enable_warn".into(), json!(true));
        o.insert("logging_enable_error".into(), json!(true));
        o.insert("logging_enable_trace".into(), json!(false));
        o.insert("logging_enable_debug".into(), json!(false));
        o.insert("show_console".into(), json!(false));
        o.insert("enable_shader_cache".into(), json!(true));
        o.insert("enable_ptc".into(), json!(true));
    }
    let tmp = PathBuf::from(format!("{}.tmp", cfg.to_string_lossy()));
    if write_json(&tmp, &data).is_err() { return json!({ "ok": false, "error": "写入失败" }); }
    if fs::rename(&tmp, cfg).is_err() {
        let _ = fs::remove_file(&tmp);
        return json!({ "ok": false, "error": "替换配置文件失败，模拟器可能正在运行" });
    }
    json!({ "ok": true, "preset": preset })
}

pub fn restore_preset(cfg: &Path) -> Value {
    let backup = PathBuf::from(format!("{}{}", cfg.to_string_lossy(), PERF_BACKUP));
    if !backup.exists() { return json!({ "ok": false, "error": "没有备份，无法还原" }); }
    match fs::copy(&backup, cfg) {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": format!("还原失败：{}", e) }),
    }
}

pub fn perf_apply(app: &tauri::AppHandle, file: &str, preset: &str) -> Value {
    match perf_target(app, file) {
        Some(cfg) => apply_preset(&cfg, preset),
        None => json!({ "ok": false, "error": "这个配置文件不在可修改范围内" }),
    }
}

pub fn perf_restore(app: &tauri::AppHandle, file: &str) -> Value {
    match perf_target(app, file) {
        Some(cfg) => restore_preset(&cfg),
        None => json!({ "ok": false, "error": "这个配置文件不在可修改范围内" }),
    }
}

/* ============================================================ 金手指（RetroArch .cht） */

fn find_cht(root: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 2 { return; }
    let Ok(rd) = fs::read_dir(root) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            find_cht(&p, depth + 1, out);
        } else if p.extension().map(|x| x.eq_ignore_ascii_case("cht")).unwrap_or(false) {
            out.push(p);
        }
    }
}

fn parse_cht(path: &Path) -> Vec<Value> {
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    let mut map: std::collections::BTreeMap<usize, Value> = std::collections::BTreeMap::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with("cheat") { continue; }
        let Some((k, v)) = line.split_once('=') else { continue };
        let k = k.trim();
        let v = v.trim().trim_matches('"').to_string();
        let idx: usize = k.trim_start_matches("cheat")
            .split('_').next().and_then(|x| x.parse().ok()).unwrap_or(0);
        let entry = map.entry(idx).or_insert_with(|| json!({"index": idx}));
        if let Some(o) = entry.as_object_mut() {
            if k.ends_with("_desc") { o.insert("desc".into(), json!(v)); }
            else if k.ends_with("_code") { o.insert("code".into(), json!(v)); }
            else if k.ends_with("_enable") {
                o.insert("enabled".into(), json!(v.eq_ignore_ascii_case("true")));
            }
        }
    }
    map.into_values().filter(|e| e.get("desc").is_some()).collect()
}

fn cheat_root_of(app: &tauri::AppHandle) -> (Value, Option<PathBuf>) {
    // 用「最近一次启动的游戏」重建启动计划，拿到 RetroArch 的 exe 路径
    let last = crate::last_game_id();
    if last.is_empty() {
        return (json!({ "ok": false, "error": "没有正在运行的游戏" }), None);
    }
    let dir = data_dir(app);
    let lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let game = lib.get("games").and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(last.as_str())).cloned());
    let Some(game) = game else {
        return (json!({ "ok": false, "error": "找不到正在运行的游戏" }), None);
    };
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let plats = crate::platforms_json(app);
    let plist: Vec<Value> = plats.as_array().cloned().unwrap_or_default();
    let plan = emulators::build_launch(&game, &settings, &plist);
    if plan.get("error").is_some() {
        return (json!({ "ok": false, "error": plan.get("error").cloned().unwrap_or(json!("启动计划失败")) }), None);
    }
    if plan.get("emulator").and_then(|v| v.as_str()) != Some("retroarch") {
        return (json!({ "ok": false, "error": "这个模拟器暂时不支持金手指面板（目前支持 RetroArch 系）" }), None);
    }
    let cmd = plan.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
    let Some(exe_dir) = Path::new(cmd).parent() else {
        return (json!({ "ok": false, "error": "找不到 RetroArch 目录" }), None);
    };
    (json!({ "ok": true, "game": game, "plan": plan }), Some(exe_dir.join("cheats")))
}

pub fn cheats_info(app: &tauri::AppHandle) -> Value {
    let (ctx, root) = cheat_root_of(app);
    if !ctx.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) { return ctx; }
    let root = match root { Some(r) => r, None => return json!({ "ok": false, "error": "找不到金手指目录" }) };
    let game = ctx.get("game").cloned().unwrap_or(json!({}));
    let title = game.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();

    let mut files = Vec::new();
    find_cht(&root, 0, &mut files);
    let want = norm(&title);
    let mut candidates: Vec<Value> = files.iter().map(|f| {
        let stem = f.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let folder = f.parent().and_then(|p| p.file_name()).map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let hit = norm(&stem).contains(&want) || (!want.is_empty() && want.contains(&norm(&stem)));
        json!({
            "file": f.to_string_lossy(),
            "name": stem,
            "folder": folder,
            "match": hit
        })
    }).collect();
    candidates.sort_by_key(|c| !c.get("match").and_then(|v| v.as_bool()).unwrap_or(false));

    let first = candidates.first().cloned();
    let entries = first.as_ref()
        .and_then(|c| c.get("file").and_then(|v| v.as_str()))
        .map(|f| parse_cht(Path::new(f)))
        .unwrap_or_default();

    json!({
        "ok": true,
        "game": { "id": game.get("id"), "title": title },
        "cheatRoot": root.to_string_lossy(),
        "candidates": candidates,
        "active": first.map(|c| c.get("file").cloned().unwrap_or(Value::Null)),
        "entries": entries
    })
}

pub fn cheats_load(app: &tauri::AppHandle, file: &str) -> Value {
    let (ctx, root) = cheat_root_of(app);
    if !ctx.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) { return ctx; }
    let root = match root { Some(r) => r, None => return json!({ "ok": false, "error": "找不到金手指目录" }) };
    let p = Path::new(file);
    let inside = p.starts_with(&root) && p.extension().map(|x| x.eq_ignore_ascii_case("cht")).unwrap_or(false);
    if !inside { return json!({ "ok": false, "error": "只允许读取金手指目录里的 .cht 文件" }); }
    json!({ "ok": true, "entries": parse_cht(p) })
}

/// 勾选状态直接写回 .cht（Electron 版是「下次启动时应用」，这里立即写盘，
/// 效果等价且少一次重启依赖）
pub fn save_enables(p: &Path, enables: &Value) -> Value {
    if !p.is_file() || !p.extension().map(|x| x.eq_ignore_ascii_case("cht")).unwrap_or(false) {
        return json!({ "ok": false, "error": "只允许写入 .cht 文件" });
    }
    let Ok(text) = fs::read_to_string(p) else {
        return json!({ "ok": false, "error": "读不到这个金手指文件" });
    };
    let mut out = String::new();
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with("cheat") && t.contains("_enable") {
            if let Some((k, _)) = t.split_once('=') {
                let idx: usize = k.trim().trim_start_matches("cheat")
                    .split('_').next().and_then(|x| x.parse().ok()).unwrap_or(0);
                let on = enables.get(idx.to_string()).and_then(|v| v.as_bool()).unwrap_or(false);
                out.push_str(&format!("{} = \"{}\"\n", k.trim(), if on { "true" } else { "false" }));
                continue;
            }
        }
        out.push_str(line);
        out.push('\n');
    }
    match fs::write(p, out) {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": format!("保存失败：{}", e) }),
    }
}

/// core 的 cht 子目录名：优先复用现成目录，否则按首字母大写建
fn core_folder_name(root: &Path, core_path: &str) -> String {
    let base = Path::new(core_path).file_stem().and_then(|s| s.to_str()).unwrap_or("")
        .trim_end_matches("_libretro").to_string();
    let want = norm(&base);
    if let Ok(entries) = fs::read_dir(root) {
        for e in entries.flatten() {
            if e.path().is_dir() {
                let name = e.file_name().to_string_lossy().to_string();
                if norm(&name) == want { return name; }
            }
        }
    }
    if base.is_empty() { return "default".into(); }
    let mut chars = base.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => "default".into(),
    }
}

/// 金手指保存：挂起不立即写。重启游戏时等模拟器退出再落盘，避免被 RetroArch 覆盖。
pub fn cheats_save(app: &tauri::AppHandle, file: &str, enables: &Value) -> Value {
    let (ctx, root) = cheat_root_of(app);
    if !ctx.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) { return ctx; }
    let root = match root { Some(r) => r, None => return json!({ "ok": false, "error": "找不到金手指目录" }) };
    // 只允许操作金手指目录内的 .cht
    let p = Path::new(file);
    if !p.starts_with(&root) || !p.extension().map(|x| x.eq_ignore_ascii_case("cht")).unwrap_or(false) {
        return json!({ "ok": false, "error": "只允许修改金手指目录里的 .cht 文件" });
    }
    let plan = ctx.get("plan").cloned().unwrap_or(json!({}));
    let core_path = plan.get("core").and_then(|v| v.as_str()).unwrap_or("");
    let game = ctx.get("game").cloned().unwrap_or(json!({}));
    let rom_base = game.get("path").and_then(|v| v.as_str())
        .map(|s| Path::new(s).file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string())
        .unwrap_or_default();
    let pending = json!({
        "srcFile": p.to_string_lossy().to_string(),
        "enables": enables,
        "cheatRoot": root.to_string_lossy().to_string(),
        "coreFolder": core_folder_name(&root, core_path),
        "romBase": rom_base
    });
    if let Ok(mut g) = crate::PENDING_CHEAT.lock() { *g = Some(pending); }
    json!({ "ok": true, "pending": true })
}

/// 重启游戏前调用：把挂起的金手指写到「核心目录/ROM名.cht」，原文件不动。
pub fn flush_pending_cheat() -> Option<String> {
    let pending = crate::PENDING_CHEAT.lock().ok()?.take()?;
    let src = pending.get("srcFile").and_then(|v| v.as_str())?;
    let enables = pending.get("enables")?;
    let root = pending.get("cheatRoot").and_then(|v| v.as_str())?;
    let core_folder = pending.get("coreFolder").and_then(|v| v.as_str()).unwrap_or("default");
    let rom_base = pending.get("romBase").and_then(|v| v.as_str()).unwrap_or("");
    if rom_base.is_empty() { return None; }
    let text = fs::read_to_string(src).ok()?;
    let mut out = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("cheat") {
            if let Some(idx_str) = rest.split('_').next() {
                if let Ok(idx) = idx_str.parse::<usize>() {
                    if t.contains("_enable") {
                        if let Some(on) = enables.get(idx.to_string()).and_then(|v| v.as_bool()) {
                            out.push(format!("cheat{}_enable = \"{}\"", idx, if on { "true" } else { "false" }));
                            continue;
                        }
                    }
                }
            }
        }
        out.push(line.to_string());
    }
    let dir = Path::new(root).join(core_folder);
    if fs::create_dir_all(&dir).is_err() { return None; }
    let dst = dir.join(format!("{}.cht", rom_base));
    if fs::write(&dst, out.join("\r\n")).is_err() { return None; }
    Some(dst.to_string_lossy().to_string())
}

pub fn cheats_open_folder(app: &tauri::AppHandle) -> Value {
    let (ctx, root) = cheat_root_of(app);
    if !ctx.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) { return ctx; }
    if let Some(r) = root {
        let _ = fs::create_dir_all(&r);
        // 直接打开金手指目录（不是数据目录）
        crate::library::open_path_native(&r);
        return json!({ "ok": true, "path": r.to_string_lossy().to_string() });
    }
    json!({ "ok": false, "error": "找不到金手指目录" })
}

/* ============================================================ 帮助页 */

pub fn help_open(app: &tauri::AppHandle) -> Value {
    if let Some(w) = app.get_webview_window("help") {
        let _ = w.show();
        let _ = w.set_focus();
        return json!({ "ok": true });
    }
    let built = tauri::WebviewWindowBuilder::new(app, "help", tauri::WebviewUrl::App("help.html".into()))
        .title("点游 · 使用说明")
        .inner_size(960.0, 760.0)
        .center()
        .build();
    match built {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": format!("帮助窗口打不开：{}", e) }),
    }
}

/* ============================================================ 本地导入 */

pub(crate) fn append_games(app: &tauri::AppHandle, fresh: Vec<Value>, settings_key: &str, path_key: &str, dir: Option<&str>) -> Value {
    let dir_data = data_dir(app);
    let mut lib = read_json(&dir_data.join("library.json"), json!({ "games": [] }));
    let mut added = 0;
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        for g in fresh {
            let id = g.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if arr.iter().any(|x| x.get("id").and_then(|v| v.as_str()) == Some(id.as_str())) { continue; }
            arr.push(g);
            added += 1;
        }
    }
    let total = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let _ = write_json(&dir_data.join("library.json"), &lib);

    // 记住来源，重扫/重开时能保留
    let spath = dir_data.join("settings.json");
    let mut settings = read_json(&spath, json!({}));
    let mut list: Vec<String> = settings.get(settings_key).and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    if let Some(d) = dir {
        if !list.iter().any(|x| x == d) { list.push(d.to_string()); }
    }
    if let Some(o) = settings.as_object_mut() {
        o.insert(settings_key.into(), json!(list));
        if path_key == "lastAdd" { o.insert("lastAdd".into(), json!(chrono_now())); }
    }
    let _ = write_json(&spath, &settings);

    let games = lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let visible: Vec<Value> = games.iter()
        .filter(|g| !g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false))
        .map(|g| crate::library::decorate(&dir_data, g))
        .collect();
    let _ = app.emit("library-updated", json!({
        "games": visible,
        "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null)
    }));
    json!({ "ok": true, "added": added, "total": total })
}

fn chrono_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn make_local_game(path: &Path, external: &str) -> Value {
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    make_local_game_titled(path, external, &stem)
}

/// 同上，但标题由调用方指定（文件夹导入时用「游戏文件夹名」而不是 exe 文件名，
/// 避免 Cuphead.exe 显示成 Cuphead、DaveTheDiver.exe 显示成 DaveTheDiver）
fn make_local_game_titled(path: &Path, external: &str, title: &str) -> Value {
    let p = path.to_string_lossy().to_string();
    let title = clean_title(title);
    json!({
        "id": md5_14(&format!("{}|{}", external.to_uppercase(), p.to_lowercase())),
        "title": title,
        "sortTitle": title,
        "platform": "windows",
        "path": p,
        "entry": Value::Null,
        "size": 0,
        "added": chrono_now(),
        "playtime": 0, "playCount": 0, "lastPlayed": 0,
        "favorite": false, "hidden": false,
        "cover": Value::Null, "localCover": Value::Null,
        "source": path.parent().map(|x| x.to_string_lossy().to_string()).unwrap_or_default(),
        "external": external
    })
}

pub async fn add_local_exe(app: &tauri::AppHandle) -> Value {
    let picked = crate::dialogs::pick_file(
        app.clone(),
        "选择游戏启动程序（一次选一个，可重复添加）".into(),
        None,
        vec![("游戏启动程序".into(), vec!["exe".into(), "lnk".into(), "bat".into(), "cmd".into()]),
             ("所有文件".into(), vec!["*".into()])],
    ).await;
    let Some(p) = picked else { return json!({ "ok": false }) };
    let path = PathBuf::from(&p);
    if !path.is_file() { return json!({ "ok": false, "error": "文件不存在" }); }
    let g = make_local_game(&path, "local");
    let r = append_games(app, vec![g], "extraGames", "extra", None);
    // extraGames 单独维护
    let spath = data_dir(app).join("settings.json");
    let mut s = read_json(&spath, json!({}));
    let mut list: Vec<String> = s.get("extraGames").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    if !list.iter().any(|x| x == &p) { list.push(p.clone()); }
    if let Some(o) = s.as_object_mut() { o.insert("extraGames".into(), json!(list)); }
    let _ = write_json(&spath, &s);
    r
}

/// 在目录里找主程序；本层没有就下探一层（常见布局：游戏名/bin、游戏名/runtime、游戏名/游戏名）
fn find_main_exe_shallow(dir: &Path) -> Option<String> {
    if let Some(e) = crate::scanner::detect_main_exe(dir) { return Some(e); }
    let mut subs: Vec<PathBuf> = fs::read_dir(dir).ok()?.flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    subs.sort();
    for sub in subs {
        let name = sub.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        if name.starts_with('.') || crate::scanner::is_junk_dir(&name) { continue; }
        if let Some(e) = crate::scanner::detect_main_exe(&sub) { return Some(e); }
    }
    None
}

/// 添加本地游戏文件夹。
///
/// 设计原则：**一个游戏文件夹 = 一款游戏**。
/// 旧实现递归深度 2、把每个 exe 都收成一条，导致同一个游戏出现多条、
/// UnityCrashHandler64 / createdump / xxx.part1.exe 这类垃圾被当成游戏。
/// 现在：根目录本身有主程序就整根算一款；否则每个一级子目录算一款，
/// 每款只用 detect_main_exe 挑一个主程序，标题取文件夹名。
pub async fn add_local_folder(app: &tauri::AppHandle) -> Value {
    let picked = crate::dialogs::pick_folder(app.clone()).await;
    let Some(dir) = picked else { return json!({ "ok": false }) };
    let root = PathBuf::from(&dir);
    if !root.is_dir() { return json!({ "ok": false, "error": "目录不存在" }); }

    fn folder_name(p: &Path) -> String {
        p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
    }

    let mut found: Vec<Value> = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();

    let mut push = |exe: &str, title: &str, found: &mut Vec<Value>| {
        let key = exe.to_lowercase();
        if !seen_paths.insert(key) { return; }
        found.push(make_local_game_titled(Path::new(exe), "local", title));
    };

    // 情况 A：选中的目录本身就是一个游戏目录（里面有主程序）→ 整根算一款
    if let Some(exe) = crate::scanner::detect_main_exe(&root) {
        let title = folder_name(&root);
        push(&exe, &title, &mut found);
    } else {
        // 情况 B：选中的是游戏集合目录 → 每个一级子目录算一款
        let mut subs: Vec<PathBuf> = match fs::read_dir(&root) {
            Ok(rd) => rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect(),
            Err(_) => Vec::new(),
        };
        subs.sort();
        for sub in subs {
            let name = folder_name(&sub);
            if name.starts_with('.') || crate::scanner::is_junk_dir(&name) { continue; }
            if let Some(exe) = find_main_exe_shallow(&sub) {
                push(&exe, &name, &mut found);
            }
            if found.len() >= 200 { break; }
        }
    }

    if found.is_empty() {
        return json!({ "ok": true, "added": 0, "total": 0, "dir": dir });
    }
    let n = found.len();
    let mut r = append_games(app, found, "localFolders", "folder", Some(&dir));
    if let Some(o) = r.as_object_mut() { o.insert("scanned".into(), json!(n)); }
    r
}

pub fn remove_local_folder(app: &tauri::AppHandle, dir: &str) -> Value {
    if dir.is_empty() { return json!({ "ok": false }); }
    let ddir = data_dir(app);
    let spath = ddir.join("settings.json");
    let mut s = read_json(&spath, json!({}));
    let mut list: Vec<String> = s.get("localFolders").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    list.retain(|x| x != dir);
    if let Some(o) = s.as_object_mut() { o.insert("localFolders".into(), json!(list)); }
    let _ = write_json(&spath, &s);

    let root = dir.replace('\\', "/").to_lowercase();
    let root = if root.ends_with('/') { root } else { format!("{}/", root) };
    let inside = |p: &str| p.replace('\\', "/").to_lowercase().starts_with(&root);

    let mut lib = read_json(&ddir.join("library.json"), json!({ "games": [] }));
    let before = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        arr.retain(|g| {
            let local = g.get("external").and_then(|v| v.as_str()) == Some("local");
            if !local { return true; }
            let hit = ["path", "launchPath", "source"].iter().any(|k| {
                g.get(*k).and_then(|v| v.as_str()).map(|p| inside(p)).unwrap_or(false)
            });
            !hit
        });
    }
    let total = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let _ = write_json(&ddir.join("library.json"), &lib);
    json!({ "ok": true, "total": total, "removed": before.saturating_sub(total) })
}

pub fn import_info(app: &tauri::AppHandle) -> Value {
    let dir = data_dir(app);
    let s = read_json(&dir.join("settings.json"), json!({}));
    let extra: Vec<String> = s.get("extraGames").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let folders: Vec<String> = s.get("localFolders").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    json!({
        "steamRoot": "",
        "steamCount": 0,
        "extraCount": extra.len(),
        "folderCount": folders.len(),
        "steamSupported": false
    })
}

/* ============================================================ 暂不支持（明确报错） */

#[allow(dead_code)] // 全部 stub 已补齐；保留备用（未来新功能临时占位）
pub fn unsupported(feature: &str) -> Value {
    json!({
        "ok": false,
        "error": format!("{} 还没在 Rust 版实现，请先用完整版；这一项已经在补了", feature)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dy-ex-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn cht_parse_reads_entries() {
        let d = tmpdir("cht");
        let f = d.join("game.cht");
        fs::write(&f, "cheat0_desc = \"无限命\"\ncheat0_code = \"AAAA-BBBB\"\ncheat0_enable = \"false\"\ncheat1_desc = \"无限金币\"\ncheat1_code = \"CCCC\"\ncheat1_enable = \"true\"\n").unwrap();
        let e = parse_cht(&f);
        assert_eq!(e.len(), 2);
        assert_eq!(e[0]["desc"].as_str(), Some("无限命"));
        assert_eq!(e[1]["enabled"].as_bool(), Some(true));
    }

    #[test]
    fn cht_save_toggles_only_enable_flags() {
        let d = tmpdir("chtsave");
        let f = d.join("g.cht");
        let src = "cheat0_desc = \"无限命\"\ncheat0_code = \"AAAA\"\ncheat0_enable = \"false\"\ncheat1_desc = \"无限金币\"\ncheat1_code = \"CCCC\"\ncheat1_enable = \"true\"\n";
        fs::write(&f, src).unwrap();
        let r = save_enables(&f, &json!({"0": true, "1": false}));
        assert_eq!(r["ok"].as_bool(), Some(true));
        let out = fs::read_to_string(&f).unwrap();
        assert!(out.contains("cheat0_enable = \"true\""));
        assert!(out.contains("cheat1_enable = \"false\""));
        // 代码和描述不能被改坏
        assert!(out.contains("cheat0_code = \"AAAA\""));
        assert!(out.contains("cheat1_desc = \"无限金币\""));
    }

    #[test]
    fn cht_save_rejects_non_cht() {
        let d = tmpdir("chtbad");
        let f = d.join("x.txt");
        fs::write(&f, "cheat0_enable = \"true\"").unwrap();
        let r = save_enables(&f, &json!({"0": false}));
        assert_eq!(r["ok"].as_bool(), Some(false));
    }

    #[test]
    fn perf_apply_patches_and_restore_returns_original() {
        let d = tmpdir("perf");
        let cfg = d.join("Config.json");
        fs::write(&cfg, serde_json::to_string_pretty(&json!({
            "res_scale": 2, "enable_file_log": true, "show_console": true,
            "graphics_backend": "Vulkan", "gamepad": {"deadzone": 0.1}
        })).unwrap()).unwrap();

        let r = apply_preset(&cfg, "quality");
        assert_eq!(r["ok"].as_bool(), Some(true));
        let after = read_json(&cfg, Value::Null);
        assert_eq!(after["res_scale"].as_f64(), Some(3.0));
        assert_eq!(after["enable_file_log"].as_bool(), Some(false));
        assert_eq!(after["show_console"].as_bool(), Some(false));
        // 与性能无关的键必须原样保留
        assert_eq!(after["graphics_backend"].as_str(), Some("Vulkan"));
        assert_eq!(after["gamepad"]["deadzone"].as_f64(), Some(0.1));

        let r2 = restore_preset(&cfg);
        assert_eq!(r2["ok"].as_bool(), Some(true));
        let back = read_json(&cfg, Value::Null);
        assert_eq!(back["res_scale"].as_f64(), Some(2.0));
        assert_eq!(back["enable_file_log"].as_bool(), Some(true));
    }

    #[test]
    fn perf_apply_is_idempotent_on_backup() {
        let d = tmpdir("perf2");
        let cfg = d.join("Config.json");
        fs::write(&cfg, r#"{"res_scale":1,"enable_file_log":true}"#).unwrap();
        apply_preset(&cfg, "balanced");
        apply_preset(&cfg, "smooth");
        // 备份必须还是最初那份原始配置，不能把改过的当原始版
        let backup = read_json(&PathBuf::from(format!("{}{}", cfg.to_string_lossy(), PERF_BACKUP)), Value::Null);
        assert_eq!(backup["res_scale"].as_f64(), Some(1.0));
        restore_preset(&cfg);
        assert_eq!(read_json(&cfg, Value::Null)["res_scale"].as_f64(), Some(1.0));
    }

    #[test]
    fn perf_unknown_preset_rejected() {
        let d = tmpdir("perf3");
        let cfg = d.join("Config.json");
        fs::write(&cfg, r#"{"res_scale":1}"#).unwrap();
        let r = apply_preset(&cfg, "turbo");
        assert_eq!(r["ok"].as_bool(), Some(false));
    }

    #[test]
    fn title_cleanup_and_match_key() {
        assert_eq!(clean_title("Monster_Hunter - 快捷方式"), "Monster Hunter");
        assert_eq!(norm("Monster Hunter: World"), "monsterhunterworld");
        assert_eq!(md5_14("abc").len(), 14);
    }
}

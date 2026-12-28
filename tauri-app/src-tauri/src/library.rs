//! 游戏库写入类命令：收藏 / 隐藏 / 改名 / 移除 / 换启动程序 / 换封面 / 打开目录
//!
//! 这一组是 Electron 版 `main.js` 里 library:* 与 game:* 的 Rust 替身，
//! 数据契约（字段名、返回结构、事件名）与渲染层一一对齐，前端一行不用改。

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Emitter;

use crate::{data_dir, read_json, thumb_data_url, write_json};

/* ------------------------------------------------------------ 公共小工具 */

fn lib_path(dir: &Path) -> PathBuf {
    dir.join("library.json")
}

pub fn load_lib(dir: &Path) -> Value {
    read_json(&lib_path(dir), json!({ "version": 1, "scannedAt": 0, "games": [] }))
}

fn save_lib(dir: &Path, lib: &Value) -> Result<(), String> {
    write_json(&lib_path(dir), lib)
}

fn mime_of(rel: &str) -> &'static str {
    let l = rel.to_lowercase();
    if l.ends_with(".png") { "image/png" }
    else if l.ends_with(".webp") { "image/webp" }
    else if l.ends_with(".gif") { "image/gif" }
    else { "image/jpeg" }
}

fn data_url(path: &Path, rel: &str) -> Option<String> {
    use base64::Engine;
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 8 * 1024 * 1024 { return None; }
    let bytes = fs::read(path).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{};base64,{}", mime_of(rel), b64))
}

/// 封面 URL：优先缩略图（几十 KB），没有再退回原图。
/// Electron 用 dyimg:// 协议，WebView2 不认，这里统一转成 data URL。
pub fn cover_url(dir: &Path, g: &Value) -> Option<String> {
    if let Some(rel) = g.get("cover").and_then(|v| v.as_str()) {
        let rel = rel.replace('\\', "/");
        if let Some(u) = thumb_data_url(&dir.to_path_buf(), &rel) { return Some(u); }
        if let Some(u) = data_url(&dir.join("covers").join(&rel), &rel) { return Some(u); }
    }
    if let Some(lc) = g.get("localCover").and_then(|v| v.as_str()) {
        let p = PathBuf::from(lc);
        if let Some(u) = data_url(&p, lc) { return Some(u); }
    }
    // 瘦身包不带 81MB 本地封面：官方目录的 Steam 条目按需直连 Steam 官方静态 CDN。
    // 只限 catalog 来源且 appid 为纯数字的条目，绝不误配用户自己的 ROM 封面。
    if g.get("sourceKey").and_then(|v| v.as_str()) == Some("catalog") {
        if let Some(appid) = g.get("appid").and_then(|v| v.as_str()) {
            if !appid.is_empty() && appid.chars().all(|c| c.is_ascii_digit()) {
                return Some(format!(
                    "https://cdn.cloudflare.steamstatic.com/steam/apps/{}/header.jpg",
                    appid
                ));
            }
        }
    }
    None
}

/// 与 Electron decorate() 对齐：附带 coverUrl / sizeText
pub fn decorate(dir: &Path, g: &Value) -> Value {
    let mut item = g.clone();
    if let Some(o) = item.as_object_mut() {
        let cu = cover_url(dir, g);
        o.insert("coverUrl".to_string(), cu.map(Value::String).unwrap_or(Value::Null));
        o.insert("sizeText".to_string(), Value::Null);
    }
    item
}

/// 可见游戏（过滤 hidden）
pub(crate) fn visible(dir: &Path, games: &[Value]) -> Vec<Value> {
    games
        .iter()
        .filter(|g| !g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false))
        .map(|g| decorate(dir, g))
        .collect()
}

fn emit_library(app: &tauri::AppHandle, dir: &Path, lib: &Value) {
    let games = lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let _ = app.emit(
        "library-updated",
        json!({
            "games": visible(dir, &games),
            "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null)
        }),
    );
}

/* ------------------------------------------------------------ 改名 */

/// 统一的改名逻辑：单改、批改共用。
/// 与 Electron applyRename 一致：写 titleOverride（扫描不冲掉）、清零 coverTried、中文名去掉 titleEn。
/// 拼音字段这里不重算（Rust 侧没有随包的拼音库），改名后按拼音搜会退化，
/// 但中文/英文直接搜不受影响；下次用完整版改名会自动补回。
fn apply_rename(hit: &mut Value, raw: &str) -> bool {
    let next: String = raw.trim().chars().take(60).collect();
    let cur = hit.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if next.is_empty() || next == cur { return false; }
    if let Some(o) = hit.as_object_mut() {
        o.insert("title".into(), json!(next));
        o.insert("titleOverride".into(), json!(next));
        o.insert("coverTried".into(), json!(0));
        if next.chars().any(|c| ('\u{4e00}'..='\u{9fa5}').contains(&c)) {
            o.remove("titleEn");
        }
    }
    true
}

/* ------------------------------------------------------------ 命令实现 */

/// 核心逻辑（不依赖 AppHandle，便于单测）
pub fn update_core(dir: &Path, id: &str, patch: &Value) -> (bool, bool, Value) {
    let mut lib = load_lib(dir);
    let mut renamed = false;
    let mut found = false;
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        if let Some(hit) = arr.iter_mut().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id)) {
            found = true;
            if let Some(p) = patch.as_object() {
                for (k, v) in p {
                    match k.as_str() {
                        "title" => renamed = apply_rename(hit, v.as_str().unwrap_or("")),
                        "favorite" | "hidden" | "cover" | "playtime" | "metadata" | "installed" => {
                            if let Some(o) = hit.as_object_mut() { o.insert(k.clone(), v.clone()); }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    if !found { return (false, false, Value::Null); }
    let _ = save_lib(dir, &lib);
    let game = lib
        .get("games").and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id)))
        .map(|g| decorate(dir, g))
        .unwrap_or(Value::Null);
    (true, renamed, game)
}

pub fn library_update(app: &tauri::AppHandle, id: &str, patch: &Value) -> Value {
    let dir = data_dir(app);
    let (found, renamed, game) = update_core(&dir, id, patch);
    if !found { return json!({ "ok": false }); }
    json!({ "ok": true, "game": game, "renamed": renamed })
}

pub fn library_rename_batch(app: &tauri::AppHandle, items: &Value) -> Value {
    let dir = data_dir(app);
    let mut lib = load_lib(&dir);
    let mut ids: Vec<String> = Vec::new();
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        for it in items.as_array().cloned().unwrap_or_default() {
            let iid = it.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let title = it.get("title").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(hit) = arr.iter_mut().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(iid)) {
                if apply_rename(hit, title) {
                    ids.push(iid.to_string());
                }
            }
        }
    }
    if !ids.is_empty() {
        let _ = save_lib(&dir, &lib);
        emit_library(app, &dir, &lib);
    }
    json!({ "ok": true, "renamed": ids.len(), "ids": ids })
}

pub fn game_remove(app: &tauri::AppHandle, id: &str, opts: &Value) -> Value {
    let dir = data_dir(app);
    let mut lib = load_lib(&dir);
    let remember = opts.get("remember").and_then(|v| v.as_bool()).unwrap_or(true);
    let game = lib
        .get("games")
        .and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id)))
        .cloned();
    let game = match game { Some(g) => g, None => return json!({ "ok": false }) };

    let ext = game.get("external").and_then(|v| v.as_str()).unwrap_or("");
    let path = game.get("path").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let launch = game.get("launchPath").and_then(|v| v.as_str()).unwrap_or("").to_string();

    let spath = dir.join("settings.json");
    let mut settings = read_json(&spath, json!({}));

    // 官方目录条目（catalog）没有真实文件，不允许移除——那是软件自带的游戏清单
    if game.get("sourceKey").and_then(|v| v.as_str()) == Some("catalog")
        || ext == "src:catalog" {
        return json!({ "ok": false, "error": "这是官方游戏目录条目，不能移除" });
    }

    if remember && !path.is_empty() {
        // 统一用 hiddenLocal 作排除名单：扫描时会读它跳过这些路径，
        // 所以「识别错了 → 移除 → 重新扫描」不会让错误条目复活。
        let mut list: Vec<String> = settings
            .get("hiddenLocal").and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        if !list.iter().any(|x| x == &path) { list.push(path.clone()); }
        if !launch.is_empty() && !list.iter().any(|x| x == &launch) { list.push(launch); }
        if let Some(o) = settings.as_object_mut() { o.insert("hiddenLocal".into(), json!(list)); }
        let _ = write_json(&spath, &settings);
    }

    // extraGames 是「单独添加的 exe」的持久化来源，移除时也要同步清掉
    if ext == "extra" && !path.is_empty() {
        let mut list: Vec<String> = settings
            .get("extraGames").and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        list.retain(|x| x != &path);
        if let Some(o) = settings.as_object_mut() { o.insert("extraGames".into(), json!(list)); }
        let _ = write_json(&spath, &settings);
    }

    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        arr.retain(|g| g.get("id").and_then(|x| x.as_str()) != Some(id));
    }
    let total = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let _ = save_lib(&dir, &lib);
    emit_library(app, &dir, &lib);
    json!({ "ok": true, "total": total })
}

/// 路径归一化：统一斜杠 + 小写，用于「移除后不再扫回」的比对。
/// Windows 上同一路径可能写成 D:\A\B.nsp 或 D:/A/B.nsp，必须归一化才能命中。
pub fn norm_path_key(p: &str) -> String {
    p.replace('\\', "/").to_lowercase()
}

/// 换机 / 换盘后修路径。
///
/// library.json 里的 `path` / `launchPath` 是绝对路径（例如 `D:\点游\GAME\FC\x.zip`）。
/// 用户把整个点游目录解压到别的盘后，这些路径全部失效：列表能显示，但点开就报找不到文件。
///
/// 这里在启动后跑一次：只要原路径不存在，就把 `GAME\` 或 `emulatorRoot\` 之后的那段
/// 重新拼到当前安装目录上。命中就就地改掉并回写。
///
/// **只改路径，不动 id**。id 是 `md5(external|path)`，改了就会让收藏、游玩时长、
/// 自定义封面这些按 id 关联的数据全部对不上。路径只是「去哪找文件」，主键必须稳定。
pub fn rebase_paths(dir: &Path, install: &Path) -> Result<usize, String> {
    if !install.exists() {
        return Ok(0);
    }
    let mut lib = load_lib(dir);
    let mut fixed = 0usize;
    let games = match lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        Some(a) => a,
        None => return Ok(0),
    };
    for g in games.iter_mut() {
        let obj = match g.as_object_mut() {
            Some(o) => o,
            None => continue,
        };
        for key in ["path", "launchPath"] {
            let cur = match obj.get(key).and_then(|v| v.as_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            if cur.is_empty() || Path::new(&cur).exists() {
                continue;
            }
            let lower = cur.to_lowercase();
            let mut hit: Option<PathBuf> = None;
            for marker in ["\\game\\", "\\emulatorroot\\"] {
                if let Some(idx) = lower.find(marker) {
                    let rest = &cur[idx + 1..]; // "GAME\FC\xxx.zip"
                    let cand = install.join(rest);
                    if cand.exists() {
                        hit = Some(cand);
                    }
                    break;
                }
            }
            if let Some(cand) = hit {
                obj.insert(key.to_string(), json!(cand.to_string_lossy().to_string()));
                fixed += 1;
            }
        }
    }
    if fixed > 0 {
        save_lib(dir, &lib)?;
    }
    Ok(fixed)
}

pub async fn game_pick_exe(app: &tauri::AppHandle, id: String) -> Value {
    let dir = data_dir(app);
    let lib = load_lib(&dir);
    let game = lib
        .get("games").and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id.as_str())))
        .cloned();
    let game = match game { Some(g) => g, None => return json!({ "ok": false }) };

    let title = game.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
    // 默认目录：当前 entry 所在目录，其次 path 所在目录
    let entry = game.get("entry").and_then(|v| v.as_str()).unwrap_or("");
    let path = game.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let base = if !entry.is_empty() && Path::new(entry).is_file() {
        Path::new(entry).parent().map(|p| p.to_path_buf())
    } else {
        Path::new(path).parent().map(|p| p.to_path_buf())
    };

    let platform = game.get("platform").and_then(|v| v.as_str()).unwrap_or("").to_uppercase();

    // 按平台给出可选文件类型：PC 游戏给 exe；ROM 平台给对应的镜像/ROM 格式。
    // 旧版只列 exe/bat/lnk，导致扫描进来的 ROM 条目即使显示按钮也选不到文件。
    let filters: Vec<(String, Vec<String>)> = if platform == "WINDOWS" {
        vec![("可启动程序".into(), vec!["exe".into(), "bat".into(), "cmd".into(), "lnk".into(), "url".into()])]
    } else {
        let roms: Vec<String> = ["nsp", "xci", "nsz", "xcz", "nes", "gba", "gb", "gbc", "nds",
            "zip", "7z", "iso", "cue", "bin", "chd", "img", "gcm", "wbfs", "rom", "elf"]
            .iter().map(|s| s.to_string()).collect();
        vec![("游戏 ROM / 镜像".into(), roms),
             ("所有文件".into(), vec!["*".into()])]
    };
    let picked = crate::dialogs::pick_file(
        app.clone(),
        format!("为《{}》重新选择启动文件", title),
        base,
        filters,
    ).await;
    let picked = match picked { Some(p) => p, None => return json!({ "ok": false }) };

    let mut lib = load_lib(&dir);
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        if let Some(hit) = arr.iter_mut().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id.as_str())) {
            // 存 launchPath 而不是改 path：重扫时 id 不变，手选的主程序不会被冲掉
            if let Some(o) = hit.as_object_mut() { o.insert("launchPath".into(), json!(picked)); }
        }
    }
    let _ = save_lib(&dir, &lib);
    emit_library(app, &dir, &lib);
    json!({ "ok": true, "path": picked, "launchPath": picked })
}

pub async fn game_pick_cover(app: &tauri::AppHandle, id: String) -> Value {
    let dir = data_dir(app);
    let lib = load_lib(&dir);
    if lib.get("games").and_then(|v| v.as_array())
        .map(|a| !a.iter().any(|g| g.get("id").and_then(|x| x.as_str()) == Some(id.as_str())))
        .unwrap_or(true)
    {
        return json!({ "ok": false });
    }

    let picked = crate::dialogs::pick_file(
        app.clone(),
        "选择封面图片".into(),
        None,
        vec![("图片".into(), vec!["jpg".into(), "jpeg".into(), "png".into(), "webp".into()])],
    ).await;
    let picked = match picked { Some(p) => p, None => return json!({ "ok": false }) };

    let ext = Path::new(&picked).extension().and_then(|e| e.to_str()).unwrap_or("jpg").to_lowercase();
    let rel = format!("custom/{}.{}", id, ext);
    let dest = dir.join("covers").join(&rel);
    if let Some(parent) = dest.parent() { let _ = fs::create_dir_all(parent); }
    if fs::copy(&picked, &dest).is_err() {
        return json!({ "ok": false, "error": "封面写入失败，请检查磁盘权限" });
    }

    let mut lib = load_lib(&dir);
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        if let Some(hit) = arr.iter_mut().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id.as_str())) {
            if let Some(o) = hit.as_object_mut() {
                o.insert("cover".into(), json!(rel));
                o.insert("localCover".into(), Value::Null);
            }
        }
    }
    let _ = save_lib(&dir, &lib);
    let url = data_url(&dest, &rel);
    json!({ "ok": true, "coverUrl": url })
}

pub fn metadata_save(app: &tauri::AppHandle, id: &str, patch: &Value) -> Value {
    let dir = data_dir(app);
    let mut lib = load_lib(&dir);
    let mut found = false;
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        if let Some(hit) = arr.iter_mut().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id)) {
            found = true;
            let mut meta = hit.get("metadata").cloned().unwrap_or(json!({}));
            if !meta.is_object() { meta = json!({}); }
            if let (Some(m), Some(p)) = (meta.as_object_mut(), patch.as_object()) {
                for (k, v) in p { m.insert(k.clone(), v.clone()); }
            }
            if let Some(o) = hit.as_object_mut() { o.insert("metadata".into(), meta); }
        }
    }
    if !found { return json!({ "ok": false }); }
    let _ = save_lib(&dir, &lib);
    json!({ "ok": true })
}

/// 在系统文件管理器中打开任意目录
pub fn open_path_native(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let verb: Vec<u16> = std::ffi::OsStr::new("open").encode_wide().chain(std::iter::once(0)).collect();
        let file: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        unsafe {
            ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(),
                std::ptr::null(), std::ptr::null(), 1) as isize > 32
        }
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open").arg(path).status().map(|s| s.success()).unwrap_or(false)
    }
}

pub fn app_open_path(app: &tauri::AppHandle, which: &str) -> Value {
    let dir = data_dir(app);
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let target = match which {
        "data" => Some(dir.to_string_lossy().to_string()),
        "game" => settings
            .get("gameRoots").and_then(|v| v.as_array())
            .and_then(|a| a.first()).and_then(|v| v.as_str()).map(String::from)
            // 新包 gameRoots 为空：回退到 exe 同层的 GAME/，让首启引导的「打开 GAME 文件夹」始终可用
            .or_else(|| dir.parent().map(|p| p.join("GAME").to_string_lossy().to_string())),
        "downloads" => std::env::var("USERPROFILE").ok().map(|h| format!("{}\\Downloads", h)),
        "cover" => Some(dir.join("covers").to_string_lossy().to_string()),
        _ => None,
    };
    let target = match target { Some(t) => t, None => return json!({ "ok": false }) };
    let p = Path::new(&target);
    if which != "downloads" && !p.exists() { return json!({ "ok": false }); }
    let _ = fs::create_dir_all(p);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let verb: Vec<u16> = std::ffi::OsStr::new("open").encode_wide().chain(std::iter::once(0)).collect();
        let file: Vec<u16> = std::ffi::OsStr::new(&target).encode_wide().chain(std::iter::once(0)).collect();
        unsafe {
            ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(),
                std::ptr::null(), std::ptr::null(), 1);
        }
    }
    json!({ "ok": true })
}

/// 扫描/目录同步后，为 cover 为空的游戏从磁盘认领已经存在的封面。
///
/// 背景（2026-11-19 的真实 bug）：用户把带封面的 GAME 包覆盖进去再「重新扫描」，
/// 新扫描出的条目 cover 为空；库里只从旧记录继承 cover，不会去磁盘认领。
/// 于是 covers/ 目录里明明躺着几百张封面，界面上却大部分没有图。
/// 这里纯本地扫描 covers/{平台}/{id|appid}.{jpg,png}，零网络、毫秒级。
///
/// 返回认领到的数量；调用方负责保存 library.json。
pub fn adopt_local_covers(dir: &Path, lib: &mut Value) -> usize {
    let root = dir.join("covers");
    if !root.is_dir() { return 0; }

    // 一次遍历建索引： (平台大写, 文件名去扩展) -> 相对路径
    // 同名时优先 .jpg（与 Electron/抓取端写入顺序一致）
    let mut index: std::collections::HashMap<(String, String), String> = std::collections::HashMap::new();
    if let Ok(plat_dirs) = fs::read_dir(&root) {
        for pd in plat_dirs.flatten() {
            if !pd.path().is_dir() { continue; }
            let platform = pd.file_name().to_string_lossy().to_uppercase();
            if let Ok(entries) = fs::read_dir(pd.path()) {
                for e in entries.flatten() {
                    let p = e.path();
                    if !p.is_file() { continue; }
                    let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
                    if ext != "jpg" && ext != "jpeg" && ext != "png" && ext != "webp" { continue; }
                    let stem = p.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string();
                    if stem.is_empty() { continue; }
                    let name = p.file_name().and_then(|x| x.to_str()).unwrap_or("");
                    if name.is_empty() { continue; }
                    let rel = format!("{}/{}", platform, name);
                    let key = (platform.clone(), stem);
                    // jpg 优先：只有当前是 png 或尚未登记时才覆盖
                    match index.get(&key) {
                        None => { index.insert(key, rel); }
                        Some(old) if !old.to_lowercase().ends_with(".jpg") && ext == "jpg" => {
                            index.insert(key, rel);
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    if index.is_empty() { return 0; }

    let mut adopted = 0usize;
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        for g in arr.iter_mut() {
            let has = g.get("cover").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
                || g.get("localCover").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
            if has { continue; }
            let platform = g.get("platform").and_then(|v| v.as_str()).unwrap_or("").to_uppercase();
            if platform.is_empty() { continue; }
            let id = g.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let appid = g.get("appid").and_then(|v| v.as_str()).unwrap_or("");
            // ROM 的封面按 id(hash) 命名；catalog 的 STEAM 封面按 appid 命名
            let mut found = None;
            for key in [id, appid].iter().filter(|s| !s.is_empty()) {
                if let Some(rel) = index.get(&(platform.clone(), (*key).to_string())) {
                    found = Some(rel.clone());
                    break;
                }
            }
            if let Some(rel) = found {
                if let Some(o) = g.as_object_mut() { o.insert("cover".into(), json!(rel)); }
                adopted += 1;
            }
        }
    }
    adopted
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 回归：移除条目后重扫不复活，依赖路径归一化命中排除名单。
    /// 同一个文件可能写成反斜杠/正斜杠、大小写不同，必须都算同一个。
    #[test]
    fn norm_path_key_matches_hidden_entries() {
        let hidden: std::collections::HashSet<String> = vec![
            norm_path_key(r"D:\点游\GAME\SWITCH\v-ea_sports_fc_26_v262144.nsp"),
            norm_path_key("D:/点游/GAME/SWITCH/NBA 2K26.xcz"),
        ].into_iter().collect();

        assert!(hidden.contains(&norm_path_key(r"D:\点游\GAME\SWITCH\v-ea_sports_fc_26_v262144.nsp")));
        assert!(hidden.contains(&norm_path_key("D:/点游/GAME/switch/V-EA_SPORTS_FC_26_V262144.NSP")));
        assert!(hidden.contains(&norm_path_key(r"D:\点游\GAME\SWITCH\NBA 2K26.xcz")));
        assert!(!hidden.contains(&norm_path_key(r"D:\点游\GAME\SWITCH\Mario Kart 8 Deluxe.xci")),
            "正常游戏不能被排除");
    }

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dy-lib-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// 换盘后路径自动迁移：原路径不存在 → 拼到新安装目录；id 必须保持不变。
    #[test]
    fn rebase_paths_moves_to_new_install_dir_keeping_id() {
        let data = tmpdir("rebase-data");
        let inst = tmpdir("rebase-inst");
        // 新安装目录下真实存在一个游戏文件
        let game_dir = inst.join("GAME").join("FC");
        fs::create_dir_all(&game_dir).unwrap();
        let real = game_dir.join("Contra.zip");
        fs::write(&real, b"x").unwrap();

        let lib = json!({
            "version": 1, "scannedAt": 1,
            "games": [
                // 旧机器路径，本机不存在
                {"id":"keepme","title":"魂斗罗","platform":"FC",
                 "path":"Z:\\nowhere\\点游\\GAME\\FC\\Contra.zip","favorite":true,"hidden":false},
                // 已经正确的路径，不该被动
                {"id":"already","title":"马里奥","platform":"FC",
                 "path": real.to_string_lossy(),"favorite":false,"hidden":false}
            ]
        });
        fs::write(data.join("library.json"), serde_json::to_string(&lib).unwrap()).unwrap();

        let n = rebase_paths(&data, &inst).unwrap();
        assert_eq!(n, 1, "只应修正失效的那一条");

        let after = load_lib(&data);
        let games = after.get("games").and_then(|v| v.as_array()).unwrap();
        let fixed = games.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some("keepme")).unwrap();
        assert_eq!(fixed.get("path").and_then(|x| x.as_str()).unwrap(), real.to_string_lossy());
        assert_eq!(fixed.get("favorite").and_then(|x| x.as_bool()), Some(true), "收藏必须跟着 id 保留");
        assert_eq!(fixed.get("id").and_then(|x| x.as_str()), Some("keepme"), "id 不许改");
    }

    /// 路径里没有 GAME\ / emulatorRoot\ 段落时，不能瞎拼。
    #[test]
    fn rebase_paths_ignores_unrelated_paths() {
        let data = tmpdir("rebase-data2");
        let inst = tmpdir("rebase-inst2");
        let lib = json!({
            "version": 1, "games": [
                {"id":"x","title":"别的","platform":"windows","path":"Z:\\other\\a.exe"}
            ]
        });
        fs::write(data.join("library.json"), serde_json::to_string(&lib).unwrap()).unwrap();
        assert_eq!(rebase_paths(&data, &inst).unwrap(), 0);
        let after = load_lib(&data);
        assert_eq!(after["games"][0]["path"].as_str().unwrap(), "Z:\\other\\a.exe");
    }

    fn seed(dir: &Path) {
        let lib = json!({
            "version": 1, "scannedAt": 1,
            "games": [
                {"id":"a1","title":"塞尔达","platform":"Switch","path":"D:////g////a.xci","favorite":false,"hidden":false,"cover":null},
                {"id":"b2","title":"Hades","platform":"windows","path":"D:////g////b.exe","external":"local","favorite":false,"hidden":false,"cover":null}
            ]
        });
        fs::write(dir.join("library.json"), serde_json::to_string(&lib).unwrap()).unwrap();
    }

    #[test]
    fn update_favorite_persists() {
        let d = tmpdir("fav");
        seed(&d);
        let (found, renamed, game) = update_core(&d, "a1", &json!({"favorite": true}));
        assert!(found && !renamed);
        assert_eq!(game.get("favorite").and_then(|v| v.as_bool()), Some(true));
        let reload = load_lib(&d);
        let g = reload["games"].as_array().unwrap().iter()
            .find(|g| g["id"] == "a1").unwrap();
        assert_eq!(g["favorite"].as_bool(), Some(true), "收藏必须落盘");
    }

    #[test]
    fn update_unknown_id_is_noop() {
        let d = tmpdir("miss");
        seed(&d);
        let (found, _, _) = update_core(&d, "nope", &json!({"favorite": true}));
        assert!(!found);
        let reload = load_lib(&d);
        assert_eq!(reload["games"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn rename_sets_override_and_resets_cover_tried() {
        let d = tmpdir("rename");
        seed(&d);
        let (found, renamed, game) = update_core(&d, "b2", &json!({"title": " 哈迪斯 "}));
        assert!(found && renamed);
        assert_eq!(game["title"].as_str(), Some("哈迪斯"));
        assert_eq!(game["titleOverride"].as_str(), Some("哈迪斯"), "扫描时不能被旧名字冲掉");
        // 中文名要去掉英文名，避免搜索里出现两个标题
        assert!(game.get("titleEn").is_none());
    }

    #[test]
    fn rename_same_title_is_not_a_change() {
        let d = tmpdir("same");
        seed(&d);
        let (_, renamed, _) = update_core(&d, "a1", &json!({"title": "塞尔达"}));
        assert!(!renamed);
    }

    /// 扫描后磁盘已有封面（按 id 命名）必须被认领——这是"覆盖 GAME 包后封面全丢"的根因
    #[test]
    fn adopt_covers_by_game_id() {
        let d = tmpdir("adopt-id");
        let fc = d.join("covers").join("FC");
        fs::create_dir_all(&fc).unwrap();
        fs::write(fc.join("abc123456789ab.jpg"), b"fake jpeg bytes for test").unwrap();
        let mut lib = json!({"games": [
            {"id": "abc123456789ab", "platform": "FC", "title": "三目童子", "cover": null},
            {"id": "zzz", "platform": "FC", "title": "无封面", "cover": null}
        ]});
        let n = adopt_local_covers(&d, &mut lib);
        assert_eq!(n, 1, "只应认领 1 个");
        assert_eq!(lib["games"][0]["cover"], "FC/abc123456789ab.jpg");
        assert!(lib["games"][1]["cover"].is_null());
    }

    /// catalog 的 STEAM 封面按 appid 命名，不是按游戏 id
    #[test]
    fn adopt_covers_by_appid() {
        let d = tmpdir("adopt-appid");
        let sd = d.join("covers").join("STEAM");
        fs::create_dir_all(&sd).unwrap();
        fs::write(sd.join("730.jpg"), b"fake jpeg bytes for test").unwrap();
        let mut lib = json!({"games": [
            {"id": "catalog_hash_xyz", "appid": "730", "platform": "STEAM", "cover": null}
        ]});
        assert_eq!(adopt_local_covers(&d, &mut lib), 1);
        assert_eq!(lib["games"][0]["cover"], "STEAM/730.jpg");
    }

    /// 已有 cover 的游戏不能被磁盘上同名文件覆盖
    #[test]
    fn adopt_does_not_overwrite_existing_cover() {
        let d = tmpdir("adopt-keep");
        let fc = d.join("covers").join("FC");
        fs::create_dir_all(&fc).unwrap();
        fs::write(fc.join("abc.jpg"), b"fake jpeg bytes for test").unwrap();
        let mut lib = json!({"games": [
            {"id": "abc", "platform": "FC", "cover": "FC/custom.png"}
        ]});
        assert_eq!(adopt_local_covers(&d, &mut lib), 0);
        assert_eq!(lib["games"][0]["cover"], "FC/custom.png");
    }

    #[test]
    fn hidden_flag_survives_reload() {
        let d = tmpdir("hidden");
        seed(&d);
        update_core(&d, "a1", &json!({"hidden": true}));
        let reload = load_lib(&d);
        let g = reload["games"].as_array().unwrap().iter()
            .find(|g| g["id"] == "a1").unwrap();
        assert_eq!(g["hidden"].as_bool(), Some(true));
    }
}

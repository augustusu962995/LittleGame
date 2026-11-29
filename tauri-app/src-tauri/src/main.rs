#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tauri::{Emitter, Manager};

mod license;
mod win32;
mod emulators;
mod gamehost;
mod update;
mod dialogs;
mod library;
mod extras;
mod catalog;
mod guard;
mod stubs;
mod scanner;
mod covers_lib;

// 最近一次启动的游戏 id：金手指面板要按它重建启动计划，找出 RetroArch 的 cheats 目录
static LAST_GAME: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// 待写入的金手指：保存时先挂起，等模拟器退出后再落盘（对齐 Electron pendingCheat）。
/// RetroArch 退出时会把内存状态写回 cht，立即写会被覆盖。
static PENDING_CHEAT: std::sync::Mutex<Option<serde_json::Value>> = std::sync::Mutex::new(None);

pub(crate) fn last_game_id() -> String {
    LAST_GAME.lock().map(|g| g.clone()).unwrap_or_default()
}

pub(crate) fn set_last_game(id: &str) {
    if let Ok(mut g) = LAST_GAME.lock() { *g = id.to_string(); }
}

/// 金手指独立窗口（与主界面分离，玩家的存档/游戏窗口不被遮挡）
fn open_cheat_window(app: &tauri::AppHandle) -> Value {
    if let Some(w) = app.get_webview_window("cheats") {
        let _ = w.show();
        let _ = w.set_focus();
        return json!({ "ok": true });
    }
    let built = tauri::WebviewWindowBuilder::new(app, "cheats", tauri::WebviewUrl::App("cheats.html".into()))
        .title("金手指")
        .inner_size(540.0, 660.0)
        .min_inner_size(420.0, 480.0)
        // WebView2 不支持 -webkit-app-region: drag，无边框窗口拖不动，
        // 这里用系统标题栏，省得玩家开了金手指面板就没法挪位置
        .decorations(true)
        .center()
        .build();
    match built {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": format!("金手指窗口打不开：{}", e) }),
    }
}

// ---------------------------------------------------------------- 数据目录
// 正式版：exe 同级 data/；开发态：优先 D:\点游\data（真实游戏库），其次源码仓库 data/

/// Tauri 的 `resource_dir()` 在 Windows 上返回的是 `\\?\D:\...` 逐字路径。
/// 它给 fs 用没问题，但会原样显示在「设置 → 存储位置」里，也会被传给 ShellExecute，
/// 看起来像乱码、个别系统组件也不认，所以对外一律换成普通路径。
fn plain_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest.to_string());
    }
    p
}

pub(crate) fn data_dir(app: &tauri::AppHandle) -> PathBuf {
    // 环境变量覆盖（测试/多实例用）
    if let Ok(d) = std::env::var("DIANYOU_DATA_DIR") {
        let p = PathBuf::from(d);
        if p.exists() { return p; }
    }
    if let Ok(p) = app.path().resource_dir() {
        let d = p.join("data");
        // 发布包里 data/ 一定跟着 exe 走；不能用 library.json 存不存在来判断，
        // 否则全新安装（还没有 library.json）会一路掉到下面的开发态分支去
        if d.is_dir() {
            return plain_path(d);
        }
    }
    // 开发态优先用正在运行的正式版数据（606 个游戏，路径已迁移到 D:\点游\GAME）
    let live = PathBuf::from(r"D:\点游\data");
    if live.join("library.json").exists() {
        return live;
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let dev = manifest.parent().unwrap().parent().unwrap().join("data");
    if dev.exists() {
        return dev;
    }
    let mut p = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    p.push("data");
    let _ = fs::create_dir_all(&p);
    p
}

// 读取平台定义（从打包 resource，开发态从 src-tauri/resources）
pub(crate) fn platforms_json(app: &tauri::AppHandle) -> Value {
    // 优先 data_dir（测试/自定义部署）
    let d = data_dir(app).join("platforms.json");
    let v = read_json(&d, Value::Null);
    if !v.is_null() { return v; }
    if let Ok(p) = app.path().resource_dir() {
        for cand in [p.join("resources").join("platforms.json"), p.join("platforms.json")] {
            let v = read_json(&cand, Value::Null);
            if !v.is_null() { return v; }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("platforms.json");
    read_json(&dev, json!([]))
}

// 缩略图 → data URL（3.9MB 总量，IPC 可接受）
pub(crate) fn thumb_data_url(dir: &PathBuf, rel: &str) -> Option<String> {
    use base64::Engine;
    let rp = rel.replace('\\', "/");
    let p = dir.join("covers_thumb").join(&rp);
    if !p.exists() { return None; }
    let bytes = fs::read(&p).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:image/jpeg;base64,{}", b64))
}

pub(crate) fn read_json(path: &PathBuf, fallback: Value) -> Value {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(fallback)
}

pub(crate) fn write_json(path: &PathBuf, v: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(path, serde_json::to_string_pretty(v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- 第 0 层：真实实现
#[tauri::command]
fn app_info(app: tauri::AppHandle) -> Value {
    let dir = data_dir(&app);
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let emulator_count = settings
        .get("detectedEmulators")
        .and_then(|v| v.as_object())
        .map(|m| m.len())
        .unwrap_or(0);
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "name": "点游",
        "nameEn": "LittleGame",
        "installDir": app.path().resource_dir().ok().map(|p| plain_path(p).to_string_lossy().to_string()).unwrap_or_default(),
        "dataDir": dir.to_string_lossy().to_string(),
        "coverDir": dir.join("covers").to_string_lossy().to_string(),
        "platforms": platforms_json(&app),
        "settings": settings,
        "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null),
        "emulatorCount": emulator_count,
        "sourceDefs": []
    })
}

#[tauri::command]
fn library_get(app: tauri::AppHandle) -> Value {
    let dir = data_dir(&app);
    // 换盘/换机后修一次绝对路径（原路径不存在 → 按 GAME\ 之后的部分重新拼到安装目录）。
    // 只在首次进入时跑，254 条 exists 检查足够快，但没必要每次刷新都做。
    static REBASED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !REBASED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        if let Ok(r) = app.path().resource_dir() {
            let inst = plain_path(r);
            match library::rebase_paths(&dir, &inst) {
                Ok(0) => {}
                Ok(n) => eprintln!("[dianyou] 路径迁移：修正 {n} 条（安装目录 {}）", inst.display()),
                Err(e) => eprintln!("[dianyou] 路径迁移失败：{e}"),
            }
        }
    }
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let catalog_on = settings
        .get("catalogEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    // 全新安装时 library.json 还不存在：先把「官方目录」投影成库条目，
    // 否则新用户第一次打开看到的是整片空白（Electron 版靠 syncExternalGames 做这件事）
    catalog::sync(&dir, catalog_on);

    let lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let games_in = lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut games = Vec::new();
    for g in &games_in {
        // 与 Electron decorate() 一致：过滤 hidden，附加 coverUrl / sizeText
        if g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false) { continue; }
        games.push(library::decorate(&dir, g));
    }
    json!({
        "games": games,
        "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null)
    })
}

// ---------------------------------------------------------------- 游戏扫描（第2层）
fn md5_14(s: &str) -> String {
    use md5::{Md5, Digest};
    let mut h = Md5::new();
    h.update(s.as_bytes());
    format!("{:x}", h.finalize())[..14].to_string()
}

fn clean_title(name: &str) -> String {
    let mut t = name.trim().to_string();
    t = t.replace(" - 快捷方式", "");
    for ext in [".lnk", ".url", ".exe", ".bat", ".cmd"] {
        if t.to_lowercase().ends_with(ext) { t.truncate(t.len() - ext.len()); break; }
    }
    t.split('_').collect::<Vec<_>>().join(" ").split_whitespace().collect::<Vec<_>>().join(" ")
}

#[tauri::command]
fn library_scan(app: tauri::AppHandle) -> Value {
    use tauri::Emitter;
    let dir = data_dir(&app);
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let mut roots: Vec<String> = settings.get("gameRoots").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
    // 新用户往往没设置过游戏目录，直接把 ROM 丢进包里现成的 GAME/ 就点扫描。
    // 若 gameRoots 为空，自动把 exe 同级的 GAME 目录作为默认扫描根，
    // 否则明明放了游戏却一个都扫不到（表现为"添加后无反应、无法识别"）。
    if roots.is_empty() {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(r) = app.path().resource_dir() { candidates.push(r.join("GAME")); }
        candidates.push(dir.parent().map(|p| p.join("GAME")).unwrap_or_default());
        for c in &candidates {
            if c.is_dir() {
                roots.push(plain_path(c.clone()).to_string_lossy().to_string());
                break;
            }
        }
    }
    let platforms = platforms_json(&app);
    let platform_list: Vec<Value> = platforms.as_array().cloned().unwrap_or_default();
    let old_lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    // 保留旧游戏的可变状态（按 id）
    let mut old_map = std::collections::HashMap::new();
    if let Some(arr) = old_lib.get("games").and_then(|v| v.as_array()) {
        for g in arr {
            if let Some(id) = g.get("id").and_then(|v| v.as_str()) {
                old_map.insert(id.to_string(), g.clone());
            }
        }
    }

    // 用户手动移除过的路径：扫描时跳过，避免错误条目被重新扫回来
    let hidden_paths: std::collections::HashSet<String> = {
        let sp = dir.join("settings.json");
        let ss = read_json(&sp, json!({}));
        ss.get("hiddenLocal").and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str())
                .map(library::norm_path_key).collect())
            .unwrap_or_default()
    };

    let mut games: Vec<Value> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for root in &roots {
        let root_path = std::path::Path::new(root);
        if !root_path.is_dir() { continue; }
        let plats = match std::fs::read_dir(root_path) { Ok(x) => x, Err(_) => continue };
        for pd in plats.flatten() {
            let pname = pd.file_name().to_string_lossy().to_string();
            if pname.starts_with('.') || !pd.path().is_dir() { continue; }
            // 匹配平台：支持目录别名（nes→FC / arcade→JIEJI / pc→windows …）
            let key_resolved = match scanner::resolve_platform_key(&pname, &platform_list) {
                Some(k) => k.to_string(),
                None => continue,
            };
            let plat = platform_list.iter().find(|p| {
                p.get("key").and_then(|v| v.as_str()) == Some(key_resolved.as_str())
            });
            let plat = match plat { Some(p) => p, None => continue };
            let key = key_resolved.as_str();
            let exts: Vec<String> = plat.get("exts").and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_lowercase())).collect()).unwrap_or_default();
            let _ = app.emit("library-progress", json!({ "phase": "scan", "message": format!("正在扫描 {} …", pname) }));

            let plat_dir = pd.path();
            let entries = match std::fs::read_dir(&plat_dir) { Ok(x) => x, Err(_) => continue };
            for ent in entries.flatten() {
                let fname = ent.file_name().to_string_lossy().to_string();
                if scanner::should_skip_file(&fname) { continue; }
                let full = ent.path();
                let (target, title, art_dir) = if full.is_file() {
                    let ext = full.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                    let ext = format!(".{}", ext);
                    if !exts.contains(&ext) { continue; }
                    let stem = full.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                    (full.to_string_lossy().to_string(), clean_title(stem), plat_dir.clone())
                } else if full.is_dir() {
                    // 目录：递归解析入口（EBOOT.BIN / 主程序 / 镜像 / 子目录）
                    match scanner::resolve_folder_entry(&full, plat, 0) {
                        Some(e) => (e, clean_title(&fname), full.clone()),
                        None => continue,
                    }
                } else { continue };

                // 被用户移除过的文件/目录不再扫回来
                let tnorm = library::norm_path_key(&target);
                if hidden_paths.contains(&tnorm) { continue; }
                // 目录形式：入口在被排除目录里也跳过
                if full.is_dir() {
                    let dnorm = library::norm_path_key(&full.to_string_lossy());
                    if hidden_paths.contains(&dnorm) { continue; }
                }

                let k = format!("{}|{}", key, target.to_lowercase());
                if seen.contains(&k) { continue; }
                seen.insert(k.clone());
                let id = md5_14(&k);
                let size = scanner::game_size(&target);
                // 本地封面：优先游戏目录内，其次平台目录
                let local_cover = scanner::find_art(&art_dir)
                    .or_else(|| scanner::find_art(&plat_dir));
                let mut g = json!({
                    "id": id, "title": title, "sortTitle": title, "platform": key,
                    "path": target, "entry": Value::Null, "size": size,
                    "added": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
                    "playtime": 0, "playCount": 0, "lastPlayed": 0,
                    "favorite": false, "hidden": false, "cover": Value::Null,
                    "localCover": local_cover.map(|v| json!(v)).unwrap_or(Value::Null), "source": root
                });
                // 合并旧状态
                if let Some(old) = old_map.get(&id) {
                    if let (Some(no), Some(oo)) = (g.as_object_mut(), old.as_object()) {
                        for f in ["playtime","playCount","lastPlayed","favorite","hidden","cover","localCover"] {
                            if let Some(v) = oo.get(f) { no.insert(f.to_string(), v.clone()); }
                        }
                    }
                }
                games.push(g);
            }
        }
    }
    // 合并策略（数据安全优先）：现有库全部保留，只追加扫到的新游戏；
    // 已存在 id 则更新 path/entry/size，保留 playCount/lastPlayed/favorite/cover 等用户状态。
    let mut merged: Vec<Value> = old_lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut by_id: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (i, g) in merged.iter().enumerate() {
        if let Some(id) = g.get("id").and_then(|v| v.as_str()) { by_id.insert(id.to_string(), i); }
    }
    let mut added = 0usize;
    let mut added_ids: Vec<String> = Vec::new();
    for g in games {
        let id = g.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if let Some(&i) = by_id.get(&id) {
            // 更新本地 ROM 的路径/大小，不动用户状态
            if let (Some(oldo), Some(newo)) = (merged[i].as_object_mut(), g.as_object()) {
                for f in ["path", "entry", "size"] {
                    if let Some(v) = newo.get(f) { oldo.insert(f.to_string(), v.clone()); }
                }
            }
        } else {
            by_id.insert(id.clone(), merged.len());
            merged.push(g);
            added += 1;
            added_ids.push(id);
        }
    }
    let scanned_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    let new_lib = json!({ "version": 1, "scannedAt": scanned_at, "games": merged });
    let _ = write_json(&dir.join("library.json"), &new_lib);
    // 扫描只处理本机 ROM，官方目录条目要重新并回去（否则一扫描目录条目就全没了）
    let catalog_on = settings.get("catalogEnabled").and_then(|v| v.as_bool()).unwrap_or(true);
    let total = catalog::sync(&dir, catalog_on);
    // 认领磁盘上已有的封面：重新扫描/覆盖 GAME 包后，新条目 cover 为空，
    // 但 covers/ 里其实躺着封面（按 id 或 appid 命名）。纯本地补回，零网络。
    let mut after = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let adopted = library::adopt_local_covers(&dir, &mut after);
    if adopted > 0 {
        let _ = write_json(&dir.join("library.json"), &after);
    }
    let _ = app.emit("library-progress", json!({ "phase": "done", "message": format!("扫描完成，新增 {} 个，认领封面 {} 张，共 {} 个游戏", added, adopted, total) }));

    // 扫描后必须通知前端刷新：前端的 library.onUpdated 监听 library-updated 事件，
    // 收到后才会 state.games = games + renderAll()。以前这里漏发，导致用户点了
    // 「重新扫描」后端确实扫到了游戏、library.json 也更新了，但界面毫无反应，
    // 要重启软件才看得到——表现为"添加游戏后无反应、类目数字不变"。
    // 构造方式与 library_get 完全一致：读回 sync 后的库，过滤 hidden，逐个 decorate。
    let lib_after = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let games_in = lib_after.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut visible: Vec<Value> = Vec::new();
    for g in &games_in {
        if g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false) { continue; }
        visible.push(library::decorate(&dir, g));
    }
    let _ = app.emit("library-updated", json!({
        "games": visible,
        "scannedAt": lib_after.get("scannedAt").cloned().unwrap_or(Value::Null)
    }));

    // 每添加一次游戏，自动联网搜一次封面：只对本次新增的游戏后台补封面。
    // covers_fetch_for 内部起后台线程并限流（逐个请求），不阻塞扫描返回；
    // 找到后通过 game-cover 事件推给界面即时显示。已有的封面不会被覆盖（内部过滤 null）。
    if !added_ids.is_empty() {
        extras::covers_fetch_for(&app, &json!(added_ids));
    }

    json!({ "ok": true, "count": total, "added": added })
}

/// 设置写入：只接受已知键，并对数值做钳制。
/// 旧实现直接把渲染层传来的任何键写进 settings.json，
/// 一个脏值（padLayout 拼错、deadzone 传字符串）就会让界面拿到 undefined。
const SETTINGS_ALLOW: &[&str] = &[
    "gameRoots", "emulatorRoot", "emulators", "platformEmulator", "platformCore",
    "platformArgs", "accent", "backdropBlur", "startFullscreen", "soundEnabled", "sfxVolume",
    "launchMode", "livingRoom", "gamepadDeadzone", "metadataAuto", "catalogEnabled",
    "gamepadNav", "gameHints", "libraryLayout", "padHomeExit", "hanhua",
    "padLayout", "padConfirm", "extraGames", "localFolders", "importSteam",
];

#[tauri::command]
fn settings_save(app: tauri::AppHandle, patch: Value) -> Result<Value, String> {
    let path = data_dir(&app).join("settings.json");
    let mut cur = read_json(&path, json!({}));
    let mut clean = serde_json::Map::new();
    if let Some(b) = patch.as_object() {
        for (k, v) in b {
            if !SETTINGS_ALLOW.contains(&k.as_str()) { continue; }
            let mut val = v.clone();
            match k.as_str() {
                "padLayout" => {
                    let ok = matches!(val.as_str(), Some("xbox" | "nintendo" | "swapAB" | "swapXY"));
                    if !ok { continue; }
                }
                "padConfirm" => {
                    val = json!(if val.as_str() == Some("b") { "b" } else { "a" });
                }
                "gamepadDeadzone" => {
                    let n = val.as_f64().unwrap_or(0.55).clamp(0.1, 0.95);
                    val = json!(((n * 100.0).round()) / 100.0);
                }
                "sfxVolume" => {
                    let n = val.as_f64().unwrap_or(100.0).clamp(0.0, 150.0);
                    val = json!(n.round() as i64);
                }
                _ => {}
            }
            clean.insert(k.clone(), val);
        }
    }
    if let Some(a) = cur.as_object_mut() {
        for (k, v) in clean { a.insert(k, v); }
    }
    write_json(&path, &cur)?;
    Ok(json!({ "ok": true, "settings": cur }))
}

#[tauri::command]
fn license_status(app: tauri::AppHandle) -> Value {
    let dir = data_dir(&app);
    license::mode(&dir)
}

#[tauri::command]
fn license_register(app: tauri::AppHandle, email: String) -> Value {
    license::register(&data_dir(&app), &email)
}

#[tauri::command]
fn license_activate(app: tauri::AppHandle, code: String) -> Value {
    license::activate(&data_dir(&app), &code)
}

#[tauri::command]
fn license_cloud(app: tauri::AppHandle) -> Value {
    license::cloud_info(&data_dir(&app))
}

#[tauri::command]
fn license_login(email: String, password: String) -> Value {
    // 云端账号登录暂未接入（服务端默认本地 127.0.0.1:8787）；
    // 老用户凭离线激活码即可激活，不受影响。
    let _ = (email, password);
    json!({"ok":false,"error":"当前版本暂不支持在线登录，请使用激活码激活；如需账号登录请联网使用正式版"})
}

#[tauri::command]
fn license_restore() -> Value {
    json!({"ok":false,"error":"当前版本暂不支持换机恢复，请使用激活码激活"})
}

// ---------------------------------------------------------------- 窗口控制
#[tauri::command]
fn window_action(window: tauri::Window, action: String) {
    match action.as_str() {
        "minimize" => { let _ = window.minimize(); }
        "maximize" => {
            // Tauri v2 无 toggle_maximize，手动切换
            if window.is_maximized().unwrap_or(false) {
                let _ = window.unmaximize();
            } else {
                let _ = window.maximize();
            }
        }
        "close" => { let _ = window.close(); }
        "fullscreen" => {
            // toggle：已在全屏则退出，否则进入。F11 / 顶部按钮都走这里。
            let cur = window.is_fullscreen().unwrap_or(false);
            let _ = window.set_fullscreen(!cur);
        }
        "enter_fullscreen" => { let _ = window.set_fullscreen(true); }
        "exit_fullscreen" => { let _ = window.set_fullscreen(false); }
        _ => {}
    }
}

#[tauri::command]
fn window_state(window: tauri::Window) -> Value {
    json!({
        "maximized": window.is_maximized().unwrap_or(false),
        "fullscreen": window.is_fullscreen().unwrap_or(false)
    })
}

/// 选目录：返回字符串（与 Electron 版一致），取消返回 null。
/// 渲染层是 `const dir = await api.dialog.pickFolder()`，返回对象会被当成目录塞进设置里。
#[tauri::command]
async fn dialog_pick_folder(app: tauri::AppHandle) -> Value {
    match dialogs::pick_folder(app).await {
        Some(p) => json!(p),
        None => Value::Null,
    }
}

// ---------------------------------------------------------------- 第 1-4 层占位
// 这些 command 已全部在 tauri-bridge.js 中映射，先返回安全默认值保证界面可跑。
// 后续按 迁移方案.md 的 1→4 层顺序逐个实现真实逻辑。
// ---------------------------------------------------------------- 游戏库写入类命令
#[tauri::command]
fn library_update(app: tauri::AppHandle, id: String, patch: Value) -> Value {
    library::library_update(&app, &id, &patch)
}

#[tauri::command]
fn library_rename_batch(app: tauri::AppHandle, items: Value) -> Value {
    library::library_rename_batch(&app, &items)
}

#[tauri::command]
fn game_remove(app: tauri::AppHandle, id: String, opts: Option<Value>) -> Value {
    library::game_remove(&app, &id, &opts.unwrap_or(json!({})))
}

/// 前端首屏渲染完成后调用：此时再显示主窗口，避免启动瞬间闪一个空白小窗。
#[tauri::command]
fn window_ready(app: tauri::AppHandle) -> Value {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_fullscreen(true);
        let _ = w.show();
        let _ = w.set_focus();
    }
    json!({ "ok": true })
}

#[tauri::command]
async fn game_pick_exe(app: tauri::AppHandle, id: String) -> Value {
    library::game_pick_exe(&app, id).await
}

#[tauri::command]
async fn game_pick_cover(app: tauri::AppHandle, id: String) -> Value {
    library::game_pick_cover(&app, id).await
}

#[tauri::command]
fn metadata_save(app: tauri::AppHandle, id: String, patch: Value) -> Value {
    library::metadata_save(&app, &id, &patch)
}

#[tauri::command]
fn app_open_path(app: tauri::AppHandle, which: String) -> Value {
    library::app_open_path(&app, &which)
}

// ---------------------------------------------------------------- 其余功能命令
#[tauri::command]
fn help_open(app: tauri::AppHandle) -> Value { extras::help_open(&app) }

#[tauri::command]
fn perf_status(app: tauri::AppHandle) -> Value { extras::perf_status(&app) }

#[tauri::command]
fn perf_apply(app: tauri::AppHandle, file: String, preset: String) -> Value {
    extras::perf_apply(&app, &file, &preset)
}

#[tauri::command]
fn perf_restore(app: tauri::AppHandle, file: String) -> Value {
    extras::perf_restore(&app, &file)
}

/// 一键认领磁盘上已有封面（老用户修复用，纯本地零网络）
#[tauri::command]
fn covers_adopt(app: tauri::AppHandle) -> Value {
    let dir = data_dir(&app);
    let mut lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let n = library::adopt_local_covers(&dir, &mut lib);
    if n > 0 {
        let _ = write_json(&dir.join("library.json"), &lib);
        // 推给界面刷新，免去重启
        let mut visible = Vec::new();
        if let Some(arr) = lib.get("games").and_then(|v| v.as_array()) {
            for g in arr {
                if g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false) { continue; }
                visible.push(library::decorate(&dir, g));
            }
        }
        let _ = app.emit("library-updated", json!({
            "games": visible,
            "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null)
        }));
    }
    json!({ "ok": true, "adopted": n })
}

#[tauri::command]
fn covers_fetch(app: tauri::AppHandle) -> Value {
    // 先把磁盘上已有的封面认领回来（零网络、立刻可见），再联网补缺的。
    // 否则用户点「补封面」只看到转圈，本地明明有图却还在等网络。
    let dir = data_dir(&app);
    let mut lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let adopted = library::adopt_local_covers(&dir, &mut lib);
    if adopted > 0 {
        let _ = write_json(&dir.join("library.json"), &lib);
        let mut visible = Vec::new();
        if let Some(arr) = lib.get("games").and_then(|v| v.as_array()) {
            for g in arr {
                if g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false) { continue; }
                visible.push(library::decorate(&dir, g));
            }
        }
        let _ = app.emit("library-updated", json!({
            "games": visible,
            "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null)
        }));
    }
    let mut r = extras::covers_fetch(&app);
    if let Some(o) = r.as_object_mut() { o.insert("adopted".into(), json!(adopted)); }
    r
}

#[tauri::command]
fn covers_fetch_one(app: tauri::AppHandle, id: String) -> Value {
    extras::covers_fetch_one(&app, &id)
}

#[tauri::command]
fn covers_fetch_appid(app: tauri::AppHandle, id: String, appid: Value) -> Value {
    let s = match &appid {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    };
    extras::covers_fetch_appid(&app, &id, &s)
}

#[tauri::command]
fn covers_fetch_for(app: tauri::AppHandle, ids: Value) -> Value {
    extras::covers_fetch_for(&app, &ids)
}

#[tauri::command]
fn cheats_info(app: tauri::AppHandle) -> Value { extras::cheats_info(&app) }

#[tauri::command]
fn cheats_load(app: tauri::AppHandle, file: String) -> Value { extras::cheats_load(&app, &file) }

#[tauri::command]
fn cheats_save(app: tauri::AppHandle, file: String, enables: Value) -> Value {
    extras::cheats_save(&app, &file, &enables)
}

#[tauri::command]
fn cheats_open_folder(app: tauri::AppHandle) -> Value { extras::cheats_open_folder(&app) }

#[tauri::command]
fn cheats_open(app: tauri::AppHandle, id: Option<String>) -> Value {
    if let Some(gid) = id.clone() { if !gid.is_empty() { set_last_game(&gid); } }
    open_cheat_window(&app)
}

#[tauri::command]
fn cheats_close(app: tauri::AppHandle) -> Value {
    if let Some(w) = app.get_webview_window("cheats") { let _ = w.close(); }
    json!({ "ok": true })
}

#[tauri::command]
fn cheats_restart(app: tauri::AppHandle) -> Value {
    let id = last_game_id();
    if let Some(w) = app.get_webview_window("cheats") { let _ = w.close(); }
    if id.is_empty() { return json!({ "ok": false, "error": "没有正在运行的游戏" }); }
    if gamehost::host_state().get("active").and_then(|v| v.as_bool()).unwrap_or(false) {
        gamehost::host_back(&app);
        // 等模拟器真正退出再写金手指，否则 RetroArch 退出时会覆盖我们的修改。
        // 简单轮询等待（最多 5 秒），与 Electron waitPidGone 对齐。
        for _ in 0..40 {
            if !gamehost::host_state().get("active").and_then(|v| v.as_bool()).unwrap_or(false) { break; }
            std::thread::sleep(std::time::Duration::from_millis(120));
        }
    }
    let target = extras::flush_pending_cheat();
    let _ = app.emit("game-relaunch", json!({ "id": id }));
    json!({ "ok": true, "target": target })
}

#[tauri::command]
async fn library_add_local_folder(app: tauri::AppHandle) -> Value {
    extras::add_local_folder(&app).await
}

#[tauri::command]
async fn library_add_local_exe(app: tauri::AppHandle) -> Value {
    extras::add_local_exe(&app).await
}

#[tauri::command]
fn library_remove_local_folder(app: tauri::AppHandle, dir: String) -> Value {
    extras::remove_local_folder(&app, &dir)
}

#[tauri::command]
fn import_info(app: tauri::AppHandle) -> Value { extras::import_info(&app) }

/// 模拟器探测：把设置里配置过、且文件确实存在的挑出来（Rust 版不做注册表全盘扫描）
#[tauri::command]
fn emulators_refresh(app: tauri::AppHandle) -> Value {
    let dir = data_dir(&app);
    let s = read_json(&dir.join("settings.json"), json!({}));
    // 从 emulatorRoot 自动探测 12 类模拟器；没配或配错时自动发现常见位置
    let configured = s.get("emulatorRoot").and_then(|v| v.as_str()).unwrap_or("");
    // 软件安装目录（resource_dir）：支持把模拟器文件夹直接粘进点游目录的零配置布局
    let install_dir = app.path().resource_dir()
        .map(|p| plain_path(p).to_string_lossy().to_string()).unwrap_or_default();
    let root = emulators::discover_emulator_root(configured, &install_dir);
    let mut found = emulators::detect_emulators(&root);
    // 合并用户手动配置的路径（手动优先）
    if let (Some(fmap), Some(cmap)) = (found.as_object_mut(), s.get("emulators").and_then(|v| v.as_object())) {
        for (k, v) in cmap {
            if let Some(p) = v.as_str() {
                if std::path::Path::new(p).is_file() { fmap.insert(k.clone(), json!(p)); }
            }
        }
    }
    let cores = emulators::list_cores(&found);
    let labels = emulators::emulator_labels();
    let mut cur = s.clone();
    if let Some(o) = cur.as_object_mut() {
        // 把自动发现的根目录写回设置，设置页可见、下次直接用
        if !root.is_empty() { o.insert("emulatorRoot".into(), json!(root)); }
        o.insert("detectedEmulators".into(), found.clone());
        o.insert("availableCores".into(), json!(cores));
    }
    let _ = write_json(&dir.join("settings.json"), &cur);
    json!({ "detected": found, "cores": cores, "labels": labels, "root": root })
}

// 还未在 Rust 侧实现的：明确报错，不做「假成功」
#[tauri::command] fn library_hanhua(app: tauri::AppHandle) -> Value { stubs::library_hanhua(&app) }
#[tauri::command] fn import_steam(app: tauri::AppHandle) -> Value { stubs::import_steam(&app) }
#[tauri::command] async fn import_shortcuts(app: tauri::AppHandle) -> Value { stubs::import_shortcuts(&app).await }
#[tauri::command] fn sources_status(app: tauri::AppHandle, force: Option<bool>) -> Value {
    stubs::sources_status(&app, force.unwrap_or(false))
}
#[tauri::command] fn sources_save(app: tauri::AppHandle, patch: Value) -> Value { stubs::sources_save(&app, &patch) }
#[tauri::command] fn sources_sync(app: tauri::AppHandle) -> Value { stubs::sources_sync(&app) }
#[tauri::command] async fn sources_import_list(app: tauri::AppHandle) -> Value { stubs::sources_import_list(&app).await }
#[tauri::command] fn sources_template(app: tauri::AppHandle) -> Value { stubs::sources_template(&app) }
#[tauri::command] fn sources_clear_list(app: tauri::AppHandle) -> Value { stubs::sources_clear_list(&app) }
#[tauri::command] fn catalog_status(app: tauri::AppHandle) -> Value { catalog::catalog_status(&app) }
#[tauri::command] fn catalog_refresh(app: tauri::AppHandle) -> Value { catalog::catalog_refresh(&app) }
#[tauri::command] fn catalog_toggle(app: tauri::AppHandle, enabled: bool) -> Value { catalog::catalog_toggle(&app, enabled) }
#[tauri::command] fn metadata_refresh(app: tauri::AppHandle, opts: Option<Value>) -> Value {
    stubs::metadata_refresh(&app, &opts.unwrap_or(json!({})))
}

// ---------------------------------------------------------------- 第 4 层：启动 / 接管 / 更新

/// 获取点游主窗口的原生句柄（拿不到返回 0，窗口接管自动降级为独立窗口）
fn main_hwnd(app: &tauri::AppHandle) -> win32::Hwnd {
    if let Some(w) = app.get_webview_window("main") {
        #[cfg(windows)]
        {
            use raw_window_handle::HasWindowHandle;
            if let Ok(handle) = w.window_handle() {
                if let raw_window_handle::RawWindowHandle::Win32(h) = handle.as_raw() {
                    return h.hwnd.get() as win32::Hwnd;
                }
            }
        }
    }
    0
}

#[tauri::command]
fn game_launch(app: tauri::AppHandle, id: String) -> Value {
    set_last_game(&id);
    let dir = data_dir(&app);

    // 授权二次校验：前端启动时已有一道 gate，这里在真正拉起游戏前再验一次。
    // 两道校验分散在不同位置，单纯 patch 一处跳转不足以绕过。
    let lic = license::mode(&dir);
    if lic.get("mode").and_then(|v| v.as_str()) == Some("locked") {
        return json!({
            "ok": false,
            "licenseBlocked": true,
            "error": "试用期已结束，请在「设置 → 授权」输入激活码后继续"
        });
    }

    let lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let games = lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let game = match games.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id.as_str())) {
        Some(g) => g.clone(),
        None => return json!({"ok":false,"error":"找不到该游戏"}),
    };
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let platforms = platforms_json(&app);
    let plist: Vec<Value> = platforms.as_array().cloned().unwrap_or_default();

    // 用户指定过启动程序的，用它覆盖
    let mut view = game.clone();
    if let Some(lp) = game.get("launchPath").and_then(|v| v.as_str()) {
        if !lp.is_empty() { view["path"] = json!(lp); view["entry"] = Value::Null; }
    }
    let plan = emulators::build_launch(&view, &settings, &plist);
    if plan.get("error").is_some() {
        return json!({"ok":false,"error":plan.get("error").cloned().unwrap_or(json!("")),"plan":plan});
    }
    let (pid, kind) = match emulators::launch(&plan) {
        Ok(r) => r,
        Err(e) => return json!({"ok":false,"error":e,"plan":plan}),
    };

    // 更新游玩次数/时间
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64).unwrap_or(0);
    let mut new_lib = lib.clone();
    if let Some(arr) = new_lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        for g in arr.iter_mut() {
            if g.get("id").and_then(|x| x.as_str()) == Some(id.as_str()) {
                let pc = g.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0) + 1;
                g["playCount"] = json!(pc);
                g["lastPlayed"] = json!(now);
                break;
            }
        }
    }
    let _ = write_json(&dir.join("library.json"), &new_lib);
    let _ = app.emit("game-started", json!({
        "id": id,
        "title": view.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "platform": view.get("platform").and_then(|v| v.as_str()).unwrap_or("")
    }));

    // 窗口接管（仅 spawn 类型；url/shell 由系统启动，无法接管）
    let mode = settings.get("launchMode").and_then(|v| v.as_str()).unwrap_or("embed").to_string();
    // 沉浸全屏名单：这些窗口被 SetParent 成子窗口后会黑屏（渲染上下文绑在原窗口上）
    // - Qt 系：duckstation / pcsx2 / ppsspp / rpcs3
    // - SDL2+OpenGL/Vulkan 系：ryujinx / retroarch（实测嵌入后不出画面）
    // - 原生 PC 游戏：direct / launcher
    let emu = plan.get("emulator").and_then(|v| v.as_str()).unwrap_or("");
    let force_immersive = matches!(emu,
        "duckstation"|"pcsx2"|"ppsspp"|"rpcs3"|"ryujinx"|"retroarch"|"direct"|"launcher");
    let mut mode = mode;
    if mode == "embed" && force_immersive { mode = "immersive".into(); }
    let can_host = kind == "spawn" && pid != 0 && mode != "window" && cfg!(windows);

    let mut hosting = false;
    if can_host {
        let parent = main_hwnd(&app);
        let (cw, ch) = if parent != 0 { win32::client_rect(parent) } else { (1280, 800) };
        let stage = (0, 54, cw, ch.saturating_sub(54) as i32); // 底部播放栏 54px
        // 全屏矩形取主显示器（简化：用窗口尺寸；多屏可后续扩展）
        let screen = (0, 0, cw as i32, ch as i32);
        let exe_dir = plan.get("cmd").and_then(|v| v.as_str())
            .map(|s| std::path::Path::new(s).parent().map(|p| p.to_string_lossy().to_lowercase()).unwrap_or_default())
            .unwrap_or_default();
        let opt = gamehost::HostOpt {
            pid, mode: mode.clone(),
            title: view.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            exe_dir,
            baseline: win32::hwnd_set().into_iter().collect(),
            parent_hwnd: parent,
            stage_rect: stage,
            screen_rect: screen,
        };
        hosting = true;
        gamehost::start(app.clone(), opt);
    }

    json!({
        "ok": true,
        "plan": plan,
        "emulator": emu,
        "hosting": hosting,
        "mode": if hosting { mode } else { "window".into() }
    })
}

#[tauri::command]
fn game_reveal(app: tauri::AppHandle, id: String) -> Value {
    let dir = data_dir(&app);
    let lib = read_json(&dir.join("library.json"), json!({ "games": [] }));
    let game = lib.get("games").and_then(|v| v.as_array()).and_then(|a| {
        a.iter().find(|g| g.get("id").and_then(|x| x.as_str()) == Some(id.as_str()))
    });
    let target = game.and_then(|g| g.get("entry").and_then(|v| v.as_str()))
        .or_else(|| game.and_then(|g| g.get("path").and_then(|v| v.as_str()))).unwrap_or("");
    if target.is_empty() || !std::path::Path::new(target).exists() {
        return json!({"ok":false,"error":"这是游戏目录条目，本机还没有游戏文件"});
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        let cmd: Vec<u16> = OsStr::new("explorer").encode_wide().chain(std::iter::once(0)).collect();
        // /select, 参数
        let arg = format!("/select,{}", target);
        let a: Vec<u16> = OsStr::new(&arg).encode_wide().chain(std::iter::once(0)).collect();
        unsafe { ShellExecuteW(std::ptr::null_mut(), std::ptr::null(), cmd.as_ptr(), a.as_ptr(),
            std::ptr::null(), 5); }
    }
    json!({"ok":true})
}

#[tauri::command]
fn game_host_back(app: tauri::AppHandle) -> Value {
    gamehost::host_back(&app);
    json!({"ok":true})
}

#[tauri::command]
fn game_host_pop(app: tauri::AppHandle) -> Value {
    gamehost::host_pop(&app);
    json!({"ok":true})
}

#[tauri::command]
fn game_host_state() -> Value { gamehost::host_state() }

#[tauri::command]
fn update_check(app: tauri::AppHandle) -> Value {
    let ver = env!("CARGO_PKG_VERSION");
    update::check(&data_dir(&app), ver)
}

#[tauri::command]
fn update_download(app: tauri::AppHandle, url: String, version: String, parts: Vec<Value>) -> Value {
    let _ = (url, version); // 分卷 URL 已在 parts 里
    update::download(app, parts, "")
}

#[tauri::command]
fn update_open_page(url: String) -> Value { update::open_page(&url) }

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            app_info, library_get, settings_save, license_status,
            window_ready, window_action, window_state, dialog_pick_folder,
            library_scan, library_update, library_rename_batch, library_hanhua,
            game_launch, game_reveal, game_pick_exe, game_remove, game_pick_cover,
            game_host_back, game_host_pop, game_host_state,
            help_open, perf_status, perf_apply, perf_restore,
            cheats_open, cheats_info, cheats_load, cheats_save, cheats_open_folder,
            cheats_restart, cheats_close,
            covers_fetch, covers_fetch_one, covers_fetch_appid, covers_fetch_for, covers_adopt,
            emulators_refresh, import_steam, import_shortcuts, library_add_local_folder,
            library_add_local_exe, library_remove_local_folder, import_info,
            sources_status, sources_save, sources_sync, sources_import_list,
            sources_template, sources_clear_list,
            catalog_status, catalog_refresh, catalog_toggle,
            metadata_refresh, metadata_save, app_open_path,
            update_check, update_download, update_open_page,
            license_register, license_login, license_activate, license_cloud, license_restore
        ])
        .setup(|app| {
            // 注册数据目录到 asset:// 协议 scope（封面、localCover 都在这里）
            let data = data_dir(&app.handle());
            let _ = app.asset_protocol_scope().allow_directory(&data, true);

            // 启动时自动认领磁盘上已有封面：覆盖 GAME 包 / 重新扫描后，
            // 新条目 cover 为空但 covers/ 里其实有图，纯本地补回、零网络。
            // 只补空的，不覆盖用户自定义封面与已有封面。
            {
                let p = data.join("library.json");
                if p.is_file() {
                    let mut lib = read_json(&p, json!({ "games": [] }));
                    let n = library::adopt_local_covers(&data, &mut lib);
                    if n > 0 {
                        let _ = write_json(&p, &lib);
                    }
                }
            }
            // 窗口在 tauri.conf.json 里 initial hidden（visible:false）。
            // 等前端首屏渲染完成后调用 window_ready 命令再 show，
            // 避免「先闪一个空白小窗口、再进入全屏」的观感问题。
            // 保险：万一首屏 JS 整体报错、ready 没发出来，5 秒后强制显示，
            // 否则用户会以为「双击没反应」。
            {
                let h = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    if let Some(w) = h.get_webview_window("main") {
                        if !w.is_visible().unwrap_or(false) {
                            let _ = w.set_fullscreen(true);
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });
            }
            // 启动后台增强链（对齐 Electron）：延迟执行、不阻塞界面。
            // 空库先扫描；否则后台补封面/元数据/官方目录。全部用 clone 的 handle，
            // 在独立线程里跑，命令内部各自有去重/缓存/限流。
            {
                let h = app.handle().clone();
                let d = data.clone();
                std::thread::spawn(move || {
                    let lib = read_json(&d.join("library.json"), json!({ "games": [] }));
                    let game_count = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
                    if game_count == 0 {
                        std::thread::sleep(std::time::Duration::from_millis(900));
                        let _ = library_scan(h.clone());
                    } else {
                        // 本机平台游戏并入（零网络，Steam/商店目录）
                        std::thread::sleep(std::time::Duration::from_millis(900));
                        let _ = sources_sync(h.clone());
                        // 后台补封面
                        std::thread::sleep(std::time::Duration::from_millis(1700));
                        let _ = covers_fetch(h.clone());
                        // 后台补元数据
                        std::thread::sleep(std::time::Duration::from_millis(1600));
                        let _ = metadata_refresh(h.clone(), Some(json!({ "limit": 12 })));
                    }
                });
            }
            // 防调试自检（release 生效）
            guard::start(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("点游 Tauri 启动失败");
}

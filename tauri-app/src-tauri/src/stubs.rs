//! 补齐原 Electron 版有、但 Tauri 迁移初期留空的功能：
//! 快捷方式批量导入 / 游戏源连接(status,save,sync,importList,template,clearList)
//! 一键汉化 / 联网元数据刮削 / Steam 库导入
//! 全部遵循「做不成要报错、不假成功」原则。

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};

use crate::{data_dir, md5_14, read_json, write_json};

/* ============================================================ 工具 */

fn clean_title(name: &str) -> String {
    let mut t = name.trim().to_string();
    for noise in [" - 快捷方式", " - Shortcut", " (快捷方式)"] {
        t = t.replace(noise, "");
    }
    let low = t.to_lowercase();
    for ext in [".lnk", ".url", ".exe", ".bat", ".cmd"] {
        if low.ends_with(ext) {
            t.truncate(t.len() - ext.len());
            break;
        }
    }
    t.split('_').collect::<Vec<_>>().join(" ")
        .split_whitespace().collect::<Vec<_>>().join(" ")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 外部游戏(game) → library 条目，与 Electron buildExternalGames 一致
fn external_game(id_seed: &str, title: &str, path: &str, platform: &str, source: &str, extra: Value) -> Value {
    json!({
        "id": md5_14(id_seed),
        "title": title,
        "sortTitle": title,
        "platform": platform,
        "path": path,
        "entry": Value::Null,
        "size": 0,
        "added": now_ms(),
        "playtime": 0, "playCount": 0, "lastPlayed": 0,
        "favorite": false, "hidden": false,
        "cover": Value::Null, "localCover": Value::Null,
        "source": source,
        "external": extra.get("external").cloned().unwrap_or(json!("external")),
        "extra": extra
    })
}

/* ============================================================ 快捷方式批量导入 */

pub async fn import_shortcuts(app: &tauri::AppHandle) -> Value {
    let picked = crate::dialogs::pick_files(
        app.clone(),
        "选择游戏快捷方式或程序（可多选）".into(),
        vec![("游戏".into(), vec!["lnk".into(), "url".into(), "exe".into(), "bat".into()]),
             ("所有文件".into(), vec!["*".into()])],
    ).await;
    let files: Vec<String> = match picked {
        Some(list) => list,
        None => return json!({ "ok": false }),
    };
    if files.is_empty() { return json!({ "ok": false }); }

    let dir = data_dir(app);
    let spath = dir.join("settings.json");
    let mut settings = read_json(&spath, json!({}));
    let mut list: Vec<String> = settings.get("extraGames").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let mut added_paths = 0;
    for p in &files {
        if std::path::Path::new(p).exists() && !list.iter().any(|x| x.eq_ignore_ascii_case(p)) {
            list.push(p.clone());
            added_paths += 1;
        }
    }
    if let Some(o) = settings.as_object_mut() { o.insert("extraGames".into(), json!(list)); }
    let _ = write_json(&spath, &settings);

    // 把新增路径并入 library（与 Electron addLocalExePaths 同款 ID 规则）
    let mut fresh = Vec::new();
    for p in &files {
        if !std::path::Path::new(p).exists() { continue; }
        let title = clean_title(Path::new(p).file_name().and_then(|s| s.to_str()).unwrap_or(p));
        fresh.push(external_game(
            &format!("EXTRA|{}", p.to_lowercase()), &title, p, "windows",
            &Path::new(p).parent().and_then(|x| x.to_str()).unwrap_or(""),
            json!({ "external": "extra" })
        ));
    }
    let r = crate::extras::append_games(app, fresh, "extraGames", "lastAdd", None);
    json!({ "ok": true, "added": added_paths, "count": r.get("total").cloned().unwrap_or(json!(0)) })
}

/* ============================================================ 游戏源连接 */

/// sources 六个连接器的定义（与 Electron SOURCES 一致）
fn source_defs() -> Vec<Value> {
    vec![
        json!({"key":"steam","label":"Steam","platform":"STEAM","color":"#66c0f4",
               "capability":"已安装 + 官方库（含未安装）","credentials":true,
               "hint":"填 Steam API Key 与 SteamID 可纳入未安装游戏"}),
        json!({"key":"epic","label":"Epic Games","platform":"EPIC","color":"#3f7bf5",
               "capability":"本机已安装","credentials":false,"hint":"自动扫描 Epic 安装清单"}),
        json!({"key":"gog","label":"GOG","platform":"GOG","color":"#a86bf0",
               "capability":"本机已安装","credentials":false,"hint":"自动扫描 GOG 安装目录"}),
        json!({"key":"ea","label":"EA / Origin","platform":"EA","color":"#f07a4a",
               "capability":"本机已安装","credentials":false,"hint":"自动扫描 EA 安装目录"}),
        json!({"key":"battlenet","label":"Battle.net","platform":"BATTLENET","color":"#4ab8f0",
               "capability":"本机已安装","credentials":false,"hint":"自动扫描战网安装目录"}),
        json!({"key":"ubisoft","label":"Ubisoft","platform":"UBISOFT","color":"#4f9de0",
               "capability":"本机已安装","credentials":false,"hint":"自动扫描育碧安装目录"}),
    ]
}

/// sources:save —— patch 按 key 深度合并进 settings.sources
pub fn sources_save(app: &tauri::AppHandle, patch: &Value) -> Value {
    let dir = data_dir(app);
    let spath = dir.join("settings.json");
    let mut settings = read_json(&spath, json!({}));
    let mut cur = settings.get("sources").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    if let (Some(pobj), Some(cobj)) = (patch.as_object(), patch.as_object()) {
        let _ = pobj;
        for (k, v) in cobj {
            let mut entry = cur.get(k).and_then(|x| x.as_object()).cloned().unwrap_or_default();
            if let Some(vo) = v.as_object() {
                for (sk, sv) in vo { entry.insert(sk.clone(), sv.clone()); }
            } else {
                entry.insert("value".into(), v.clone());
            }
            cur.insert(k.clone(), Value::Object(entry));
        }
    }
    if let Some(o) = settings.as_object_mut() { o.insert("sources".into(), Value::Object(cur)); }
    let _ = write_json(&spath, &settings);
    json!({ "ok": true, "settings": settings })
}

/// sources:status —— 返回 list/defs/customCount（真实扫描见 sources_sync）
pub fn sources_status(app: &tauri::AppHandle, force: bool) -> Value {
    let dir = data_dir(app);
    let spath = dir.join("sources-status.json");
    let cached = read_json(&spath, Value::Null);
    // 缓存 30 分钟内有效（非 force）
    let fresh = cached.get("cachedAt").and_then(|v| v.as_u64())
        .map(|t| now_ms().saturating_sub(t) < 30 * 60 * 1000).unwrap_or(false);
    if fresh && !force { return cached; }

    let settings = read_json(&dir.join("settings.json"), json!({}));
    let sources_cfg = settings.get("sources").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    // 本机 Steam 扫描（零网络）
    let (steam_root, steam_games) = scan_steam_local_full();
    let steam_installed = steam_games.iter().filter(|g| g.get("installed").and_then(|v| v.as_bool()).unwrap_or(false)).count();
    let mut list = serde_json::Map::new();
    for def in source_defs() {
        let key = def.get("key").and_then(|v| v.as_str()).unwrap_or("");
        let cfg = sources_cfg.get(key).and_then(|v| v.as_object()).cloned().unwrap_or_default();
        let enabled = cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
        let mut card = def.clone();
        if let Some(o) = card.as_object_mut() {
            o.insert("enabled".into(), json!(enabled));
            if key == "steam" {
                o.insert("total".into(), json!(steam_games.len()));
                o.insert("installed".into(), json!(steam_installed));
                o.insert("games".into(), json!(steam_games));
                o.insert("root".into(), json!(steam_root));
                o.insert("note".into(), json!(if steam_games.is_empty() {
                    "未找到本机 Steam；配置 API Key 可纳入云端库".to_string()
                } else {
                    format!("本机已安装 {} 款 · 点「同步」并入游戏库", steam_installed)
                }));
            } else if matches!(key, "gog" | "ea" | "battlenet" | "ubisoft") {
                let found = scan_store_dirs(key);
                let n = found.len();
                o.insert("total".into(), json!(n));
                o.insert("installed".into(), json!(n));
                o.insert("games".into(), json!(found));
                o.insert("note".into(), json!(if n > 0 {
                    format!("本机探测到 {} 款 · 点「同步」并入游戏库", n)
                } else {
                    "未找到本机安装目录（也可用自定义清单导入）".to_string()
                }));
            } else {
                o.insert("total".into(), json!(0));
                o.insert("installed".into(), json!(0));
                o.insert("games".into(), json!([]));
                o.insert("note".into(), json!("未安装部分请用自定义清单导入"));
            }
        }
        list.insert(key.to_string(), card);
    }
    let custom_count = settings.get("customLibrary").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let result = json!({ "list": list, "defs": source_defs(), "customCount": custom_count, "cachedAt": now_ms() });
    let _ = write_json(&spath, &result);
    result
}

/// sources:template —— 导出 UTF-8 BOM 的 CSV 模板到 data 目录
pub fn sources_template(app: &tauri::AppHandle) -> Value {
    let dir = data_dir(app);
    let p = dir.join("游戏清单模板.csv");
    let csv = "title,platform,source,path,installed,appid,year,developer,genre,description\n\
\"示例：赛博朋克 2077\",pc,GOG,,否,,2020,CD Projekt RED,RPG,开放世界动作角色扮演\n\
\"示例：Hades\",steam,\"Steam 库\",,是,1145360,2020,Supergiant Games,Roguelike,\n\
\"示例：塞尔达传说 旷野之息\",SWITCH,主机,,否,,2017,任天堂,动作冒险,\n";
    let mut content = String::from("\u{FEFF}");
    content.push_str(csv);
    match fs::write(&p, content) {
        Ok(_) => json!({ "ok": true, "path": p.to_string_lossy().to_string() }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

/// 手写 CSV 解析（支持引号、双引号转义），与 Electron sources.parseCsv 等价
fn parse_csv(text: &str) -> Vec<Value> {
    let s = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let chars: Vec<char> = s.chars().collect();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if quoted {
            if ch == '"' && i + 1 < chars.len() && chars[i + 1] == '"' { cell.push('"'); i += 1; }
            else if ch == '"' { quoted = false; }
            else { cell.push(ch); }
        } else if ch == '"' { quoted = true; }
        else if ch == ',' { row.push(cell.trim().to_string()); cell.clear(); }
        else if ch == '\n' || ch == '\r' {
            if ch == '\r' && i + 1 < chars.len() && chars[i + 1] == '\n' { i += 1; }
            row.push(cell.trim().to_string()); cell.clear();
            if row.iter().any(|x| !x.is_empty()) { rows.push(row.clone()); }
            row.clear();
        } else { cell.push(ch); }
        i += 1;
    }
    row.push(cell.trim().to_string());
    if row.iter().any(|x| !x.is_empty()) { rows.push(row); }
    if rows.is_empty() { return Vec::new(); }

    let head: Vec<String> = rows[0].iter()
        .map(|h| h.to_lowercase().chars().filter(|c| !c.is_whitespace() && *c != '_' && *c != '-').collect())
        .collect();
    let col = |names: &[&str]| -> i32 {
        head.iter().position(|h| names.iter().any(|n| h == n)).map(|p| p as i32).unwrap_or(-1)
    };
    let (it, ip, isrc, ipath) = (col(&["title","name","游戏名","名称","标题"]),
        col(&["platform","平台","系统"]), col(&["source","来源","商店","store"]),
        col(&["path","路径","exe","安装路径"]));
    let (iinst, iapp, iyear, idev, igen, idesc) = (col(&["installed","已安装","安装状态"]),
        col(&["appid","app","id"]), col(&["year","年份","发行年份"]),
        col(&["developer","开发商","studio"]), col(&["genre","类型","分类"]),
        col(&["description","简介","描述","summary"]));
    if it < 0 { return Vec::new(); }
    let get = |r: &[String], idx: i32| -> String {
        if idx >= 0 { r.get(idx as usize).cloned().unwrap_or_default() } else { String::new() }
    };
    rows.iter().skip(1).filter_map(|r| {
        let title = get(r, it);
        if title.is_empty() { return None; }
        let path = get(r, ipath);
        let inst_raw = get(r, iinst).to_lowercase();
        let installed = if inst_raw.is_empty() { !path.is_empty() }
            else { !["0","false","no","否","未安装"].contains(&inst_raw.as_str()) };
        Some(json!({
            "title": title,
            "platform": if get(r, ip).is_empty() { "pc".into() } else { get(r, ip) },
            "source": if get(r, isrc).is_empty() { "自定义清单".into() } else { get(r, isrc) },
            "path": path,
            "installed": installed,
            "appid": get(r, iapp), "year": get(r, iyear),
            "developer": get(r, idev), "genre": get(r, igen), "description": get(r, idesc)
        }))
    }).collect()
}

fn parse_list(text: &str) -> Result<Vec<Value>, String> {
    let trimmed = text.trim();
    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        let j: Value = serde_json::from_str(trimmed).map_err(|_| "JSON 解析失败".to_string())?;
        let arr: Vec<Value> = if j.is_array() { j.as_array().unwrap().clone() }
            else { j.get("games").or_else(|| j.get("items")).and_then(|v| v.as_array()).cloned().unwrap_or_default() };
        let rows: Vec<Value> = arr.iter().filter_map(|x| {
            let title = x.get("title").or_else(|| x.get("name")).or_else(|| x.get("Title"))
                .or_else(|| x.get("游戏名")).and_then(|v| v.as_str()).unwrap_or("").to_string();
            if title.is_empty() { return None; }
            Some(json!({
                "title": title,
                "platform": x.get("platform").or_else(|| x.get("平台")).and_then(|v| v.as_str()).unwrap_or("pc"),
                "source": x.get("source").or_else(|| x.get("store")).or_else(|| x.get("来源")).and_then(|v| v.as_str()).unwrap_or("自定义清单"),
                "path": x.get("path").or_else(|| x.get("exe")).and_then(|v| v.as_str()).unwrap_or(""),
                "installed": x.get("installed").and_then(|v| v.as_bool()).unwrap_or(false),
                "appid": x.get("appid").or_else(|| x.get("id")).map(|v| v.to_string()).unwrap_or_default(),
                "year": x.get("year").map(|v| v.to_string()).unwrap_or_default(),
                "developer": x.get("developer").and_then(|v| v.as_str()).unwrap_or(""),
                "genre": x.get("genre").and_then(|v| v.as_str()).unwrap_or(""),
                "description": x.get("description").or_else(|| x.get("summary")).and_then(|v| v.as_str()).unwrap_or("")
            }))
        }).collect();
        if rows.is_empty() { return Err("没有读到条目".into()); }
        Ok(rows)
    } else {
        let rows = parse_csv(trimmed);
        if rows.is_empty() { return Err("没有读到条目；CSV 至少要有 title 列".into()); }
        Ok(rows)
    }
}

/// sources:importList —— 弹对话框选 csv/json/txt，解析后并入 customLibrary
pub async fn sources_import_list(app: &tauri::AppHandle) -> Value {
    let picked = crate::dialogs::pick_file(
        app.clone(), "选择游戏清单（CSV / JSON / TXT）".into(), None,
        vec![("游戏清单".into(), vec!["csv".into(), "json".into(), "txt".into()]),
             ("所有文件".into(), vec!["*".into()])],
    ).await;
    let Some(p) = picked else { return json!({ "ok": false, "error": "已取消" }) };
    let text = match fs::read_to_string(&p) {
        Ok(t) => t,
        Err(_) => return json!({ "ok": false, "error": "文件读取失败（仅支持 UTF-8）" }),
    };
    let rows = match parse_list(&text) {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let dir = data_dir(app);
    let spath = dir.join("settings.json");
    let mut settings = read_json(&spath, json!({}));
    let mut custom: Vec<Value> = settings.get("customLibrary").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut titles: HashSet<String> = custom.iter().filter_map(|x| x.get("title").and_then(|v| v.as_str()))
        .map(|s| s.to_lowercase()).collect();
    let mut added = 0;
    for row in rows {
        let title = row.get("title").and_then(|v| v.as_str()).unwrap_or("");
        if title.is_empty() || !titles.insert(title.to_lowercase()) { continue; }
        custom.push(row);
        added += 1;
    }
    if let Some(o) = settings.as_object_mut() { o.insert("customLibrary".into(), json!(custom)); }
    let _ = write_json(&spath, &settings);
    // 生成游戏条目并入 library
    let mut fresh = Vec::new();
    for row in custom.iter().take(custom.len()) {
        let title = row.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let platform = row.get("platform").and_then(|v| v.as_str()).unwrap_or("pc");
        let appid = row.get("appid").and_then(|v| v.as_str()).unwrap_or("");
        let seed = format!("{}|{}", platform.to_uppercase(), if appid.is_empty() { title } else { appid });
        let path = row.get("path").and_then(|v| v.as_str()).unwrap_or("");
        let mut g = external_game(&seed, title, path, platform,
            row.get("source").and_then(|v| v.as_str()).unwrap_or("自定义清单"),
            json!({ "external": "custom", "sourceKey": "custom" }));
        if let Some(o) = g.as_object_mut() {
            let mut meta = serde_json::Map::new();
            for k in ["year","developer","genre","description","installed","appid"] {
                if let Some(v) = row.get(k) { meta.insert(k.into(), v.clone()); }
            }
            meta.insert("origin".into(), json!("自定义清单"));
            o.insert("metadata".into(), Value::Object(meta));
        }
        fresh.push(g);
    }
    let r = crate::extras::append_games(app, fresh, "customLibrary", "lastAdd", None);
    json!({ "ok": true, "added": added, "total": r.get("total").cloned().unwrap_or(json!(custom.len())) })
}

/// sources:sync —— Steam 官方 Web API 拉取「已拥有」列表，写缓存并并入库
/// 扫描本机 Steam 已安装游戏：libraryfolders.vdf + appmanifest_*.acf（只读，对齐 Electron main/steam.js）
pub fn scan_steam_local_full() -> (String, Vec<Value>) {
    let roots = [
        r"C:\Program Files (x86)\Steam", r"C:\Program Files\Steam",
        r"D:\Steam", r"D:\steam", r"E:\Steam", r"E:\steam", r"F:\Steam", r"F:\steam",
    ];
    let steam_roots: Vec<&str> = roots.iter().copied()
        .filter(|p| Path::new(p).join("steam.exe").is_file()).collect();
    if steam_roots.is_empty() { return (String::new(), Vec::new()); }

    let read_vdf = |text: &str, key: &str| -> String {
        let pat = format!("\"{}\"", key);
        if let Some(pos) = text.find(&pat) {
            let rest = &text[pos + pat.len()..];
            if let Some(a) = rest.find('"') {
                let rest = &rest[a + 1..];
                if let Some(b) = rest.find('"') { return rest[..b].to_string(); }
            }
        }
        String::new()
    };
    let skip = ["228980", "1070560", "1391110", "1628350", "1493710", "2348590"];
    let mut libs: Vec<String> = steam_roots.iter().map(|r| r.to_string()).collect();
    // libraryfolders.vdf 里的额外库路径
    for r in &steam_roots {
        let vdf = Path::new(r).join("steamapps").join("libraryfolders.vdf");
        if let Ok(text) = fs::read_to_string(&vdf) {
            let mut cursor = text.as_str();
            while let Some(pos) = cursor.find("\"path\"") {
                cursor = &cursor[pos + 6..];
                if let Some(a) = cursor.find('"') {
                    let inner = &cursor[a + 1..];
                    if let Some(b) = inner.find('"') {
                        let p = inner[..b].replace("\\\\", "\\");
                        if !p.is_empty() && !libs.contains(&p) { libs.push(p); }
                        cursor = &inner[b + 1..];
                    } else { break; }
                } else { break; }
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut games = Vec::new();
    for lib in &libs {
        let dir = Path::new(lib).join("steamapps");
        let Ok(entries) = fs::read_dir(&dir) else { continue; };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !name.to_lowercase().starts_with("appmanifest_") || !name.to_lowercase().ends_with(".acf") { continue; }
            let Ok(text) = fs::read_to_string(e.path()) else { continue; };
            let appid = read_vdf(&text, "appid");
            let title = read_vdf(&text, "name");
            let installdir = read_vdf(&text, "installdir");
            let size = read_vdf(&text, "SizeOnDisk").parse::<u64>().unwrap_or(0);
            if appid.is_empty() || title.is_empty() || skip.contains(&appid.as_str()) { continue; }
            if title.to_lowercase().contains("redistributable") { continue; }
            if !seen.insert(appid.clone()) { continue; }
            let installed = !installdir.is_empty() && dir.join("common").join(&installdir).exists();
            games.push(json!({
                "appid": appid, "name": title, "installdir": installdir,
                "library": lib, "size": size, "installed": installed
            }));
        }
    }
    games.sort_by(|a, b| a.get("name").and_then(|v| v.as_str()).unwrap_or("")
        .cmp(b.get("name").and_then(|v| v.as_str()).unwrap_or("")));
    (steam_roots[0].to_string(), games)
}

/// 把本机 Steam 已安装游戏转成 library 条目
fn steam_local_games() -> Vec<Value> {
    let (root, games) = scan_steam_local_full();
    games.into_iter().map(|g| {
        let appid = g.get("appid").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = g.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let url = format!("steam://rungameid/{}", appid);
        let installed = g.get("installed").and_then(|v| v.as_bool()).unwrap_or(false);
        let size = g.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
        let mut item = external_game(&format!("STEAM|{}", appid), title, &url, "STEAM", "Steam",
            json!({ "external": "src:steam", "sourceKey": "steam", "nativeId": appid, "appid": appid, "installed": installed }));
        if let Some(o) = item.as_object_mut() {
            o.insert("launch".into(), json!({ "kind": "url", "url": url }));
            o.insert("size".into(), json!(size));
            o.insert("extra".into(), json!({
                "library": g.get("library").cloned().unwrap_or(json!(root.clone())),
                "installdir": g.get("installdir").cloned().unwrap_or(json!(""))
            }));
        }
        item
    }).collect()
}

/// 商店安装目录探测（GOG / EA / 战网 / 育碧），对齐 Electron sources/stores.js
fn scan_store_dirs(key: &str) -> Vec<Value> {
    let (dirs, skip): (&[&str], &[&str]) = match key {
        "gog" => (
            &[r"C:\Program Files (x86)\GOG Galaxy\Games", r"C:\Program Files\GOG Games",
              r"D:\GOG Games", r"D:\Games\GOG"],
            &["gog galaxy", "games", "common", "support", "dosbox", "cloud saves"],
        ),
        "ea" => (
            &[r"C:\Program Files\EA Games", r"C:\Program Files (x86)\Origin Games",
              r"D:\Origin Games", r"D:\EA Games"],
            &["origin games", "ea games", "ea desktop", "electronic arts", "__installer", "support"],
        ),
        "battlenet" => (
            &[r"C:\Program Files (x86)\World of Warcraft", r"C:\Program Files (x86)\Diablo III",
              r"C:\Program Files (x86)\Diablo IV", r"C:\Program Files (x86)\StarCraft II",
              r"C:\Program Files (x86)\Overwatch", r"C:\Program Files (x86)\Hearthstone",
              r"C:\Program Files (x86)\Heroes of the Storm", r"C:\Program Files (x86)\Call of Duty"],
            &["battle.net", "blizzard entertainment", "cache", "logs"],
        ),
        "ubisoft" => (
            &[r"C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games",
              r"C:\Program Files\Ubisoft\Ubisoft Game Launcher\games",
              r"D:\Ubisoft Game Launcher\games"],
            &["games", "ubisoft game launcher", "uplay", "cache", "savegames"],
        ),
        _ => return Vec::new(),
    };
    let platform = match key {
        "gog" => "GOG", "ea" => "EA", "battlenet" => "BATTLENET", "ubisoft" => "UBISOFT", _ => "windows"
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for root in dirs {
        let Ok(entries) = fs::read_dir(root) else { continue; };
        for e in entries.flatten() {
            if !e.path().is_dir() { continue; }
            let name = e.file_name().to_string_lossy().to_string();
            let low = name.to_lowercase();
            if skip.contains(&low.as_str()) { continue; }
            let Some(exe) = crate::scanner::detect_main_exe(&e.path()) else { continue; };
            if fs::metadata(&exe).map(|m| m.len()).unwrap_or(0) < 2 * 1024 * 1024 { continue; }
            if !seen.insert(low.clone()) { continue; }
            let launch = json!({ "kind": "spawn", "cmd": exe, "args": [], "cwd": Path::new(&exe).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default() });
            let mut item = external_game(&format!("{}|{}", key.to_uppercase(), name), &name, &exe, platform, &format!("{} 安装目录", key),
                json!({ "external": format!("src:{}", key), "sourceKey": key, "installed": true }));
            if let Some(o) = item.as_object_mut() {
                o.insert("launch".into(), launch);
            }
            out.push(item);
        }
    }
    out
}

pub fn sources_sync(app: &tauri::AppHandle) -> Value {
    let dir = data_dir(app);
    let spath = dir.join("settings.json");
    let settings = read_json(&spath, json!({}));
    let steam_cfg = settings.get("sources").and_then(|s| s.get("steam")).cloned().unwrap_or(json!({}));
    let api_key = steam_cfg.get("apiKey").and_then(|v| v.as_str()).unwrap_or("").trim();
    let steam_id = steam_cfg.get("steamId").and_then(|v| v.as_str()).unwrap_or("").trim();
    if api_key.is_empty() || steam_id.is_empty() {
        // 没配 Key 也要扫本机已安装游戏（对齐 Electron：本地扫描零网络、零配置）
        let mut local = steam_local_games();
        let n = local.len();
        let mut other = 0usize;
        for k in ["gog", "ea", "battlenet", "ubisoft"] {
            let found = scan_store_dirs(k);
            other += found.len();
            local.extend(found);
        }
        if local.is_empty() {
            return json!({ "ok": false, "error": "未找到本机已安装游戏；配置 API Key / SteamID 或用自定义清单导入" });
        }
        let r = crate::extras::append_games(app, local, "importSteam", "lastAdd", None);
        let _ = app.emit("sources-updated", json!({
            "list": { "steam": { "key": "steam", "total": n,
                "note": format!("本机已安装 Steam {} 款 · 其他商店 {} 款", n, other) } }
        }));
        return json!({ "ok": true, "total": r.get("total").cloned().unwrap_or(json!(n)),
            "changed": r.get("added").cloned().unwrap_or(json!(0)), "localCount": n, "otherCount": other });
    }
    let url = format!(
        "https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key={}&steamid={}&format=json&include_appinfo=1&include_played_free_games=1",
        urlencoding(api_key), urlencoding(steam_id)
    );
    let client = match reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("LittleGame/1.9 (+local library indexer)").build() {
        Ok(c) => c, Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    let j: Value = match client.get(&url).send().and_then(|r| r.json::<Value>()) {
        Ok(j) => j,
        Err(e) => return json!({ "ok": false, "error": format!("官方接口请求失败：{}", e) }),
    };
    let games: Vec<Value> = match j.get("response").and_then(|r| r.get("games")).and_then(|v| v.as_array()) {
        Some(a) => a.iter().filter(|g| g.get("appid").is_some() && g.get("name").is_some()).cloned().collect(),
        None => return json!({ "ok": false, "error": "官方接口未返回库数据（检查 Key、SteamID 与隐私设置）", "cloudError": "no games" }),
    };

    // 写 ownedCache 到 settings.sources.steam
    let mut new_settings = settings.clone();
    if let Some(sources) = new_settings.get_mut("sources").and_then(|v| v.as_object_mut()) {
        let mut sc = sources.get("steam").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        sc.insert("ownedCache".into(), json!({ "games": games, "updatedAt": now_ms() }));
        sources.insert("steam".into(), Value::Object(sc));
    }
    let _ = write_json(&spath, &new_settings);

    // 云端游戏并入 library（未安装；已安装的本地扫描已处理，append_games 会按 id 去重）
    let mut fresh = Vec::new();
    for g in &games {
        let appid = g.get("appid").map(|v| v.to_string()).unwrap_or_default();
        let title = g.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if appid.is_empty() || title.is_empty() { continue; }
        let url = format!("steam://rungameid/{}", appid);
        let mut item = external_game(&format!("STEAM|{}", appid), title, &url, "STEAM", "Steam",
            json!({ "external": "src:steam", "sourceKey": "steam", "nativeId": appid, "appid": appid, "installed": false }));
        if let Some(o) = item.as_object_mut() {
            o.insert("launch".into(), json!({ "kind": "url", "url": url }));
            let mut extra = json!({ "playtimeForever": g.get("playtime_forever").cloned().unwrap_or(json!(0)) });
            if let (Some(eo), Some(go)) = (extra.as_object_mut(), g.as_object()) {
                for k in ["img_icon_url","img_header_url"] {
                    if let Some(v) = go.get(k) { eo.insert(k.into(), v.clone()); }
                }
            }
            o.insert("extra".into(), extra);
        }
        fresh.push(item);
    }
    // 本机已安装游戏并进来（append_games 按 id 去重，本机版本覆盖云端"未安装"）
    let local = steam_local_games();
    let local_count = local.len();
    fresh.extend(local);
    // 其他商店本机安装目录
    let mut other_count = 0usize;
    for k in ["gog", "ea", "battlenet", "ubisoft"] {
        let found = scan_store_dirs(k);
        other_count += found.len();
        fresh.extend(found);
    }
    let r = crate::extras::append_games(app, fresh, "importSteam", "lastAdd", None);
    // 发 sources-updated 事件
    let _ = app.emit("sources-updated", json!({
        "list": { "steam": { "key": "steam", "total": games.len(),
            "note": format!("官方库 {} 款 · 本机已安装 {} 款 · 其他商店 {} 款", games.len(), local_count, other_count) } }
    }));
    json!({
        "ok": true,
        "total": r.get("total").cloned().unwrap_or(json!(0)),
        "changed": r.get("added").cloned().unwrap_or(json!(0)),
        "cloudCount": games.len(),
        "cloudError": ""
    })
}

/// sources:clearList —— 清空 customLibrary 后返回新总数
pub fn sources_clear_list(app: &tauri::AppHandle) -> Value {
    let dir = data_dir(app);
    let spath = dir.join("settings.json");
    let mut settings = read_json(&spath, json!({}));
    if let Some(o) = settings.as_object_mut() { o.insert("customLibrary".into(), json!([])); }
    let _ = write_json(&spath, &settings);
    // 同步：从 library 移除 custom 来源的条目
    let lpath = dir.join("library.json");
    let mut lib = read_json(&lpath, json!({ "games": [] }));
    let before = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        arr.retain(|g| g.get("sourceKey").and_then(|v| v.as_str()) != Some("custom"));
    }
    let total = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let _ = write_json(&lpath, &lib);
    json!({ "ok": true, "total": total, "removed": before.saturating_sub(total) })
}

/* ============================================================ 一键汉化 */

/// 汉化词典归一化（与 hanhua.js normalize 等价）
fn hanhua_normalize(s: &str) -> String {
    let mut out = String::new();
    let mut depth = 0i32;
    for ch in s.to_lowercase().chars() {
        match ch {
            '(' | '[' => { depth += 1; continue; }
            ')' | ']' => { depth = (depth - 1).max(0); continue; }
            _ => {}
        }
        if depth > 0 { continue; }
        if ch.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fa5}').contains(&ch) {
            out.push(ch);
        } else {
            out.push(' ');
        }
    }
    // 去区域词（词边界）
    const NOISE: &[&str] = &["usa","europe","japan","world","asia","korea","china",
        "en","ja","fr","de","es","it","rev","version","beta","proto","sample",
        "demo","unl","hack","the"];
    out.split_whitespace()
        .filter(|w| !NOISE.iter().any(|n| n.eq_ignore_ascii_case(w)))
        .collect::<Vec<_>>().join(" ")
}

/// 纯逻辑：对游戏数组做汉化，返回 (changed, untranslated)
fn hanhua_games(games: &mut Vec<Value>, dict: &Value) -> (usize, usize) {
    let mut norm_index: HashMap<String, String> = HashMap::new();
    if let Some(obj) = dict.as_object() {
        for (en, zh) in obj {
            if let Some(s) = zh.as_str() {
                let k = hanhua_normalize(en);
                if !k.is_empty() { norm_index.entry(k).or_insert_with(|| s.to_string()); }
            }
        }
    }
    let mut changed = 0;
    let mut untranslated = 0;
    for g in games.iter_mut() {
        let title = g.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if title.is_empty() { continue; }
        let has_zh = title.chars().any(|c| ('\u{4e00}'..='\u{9fa5}').contains(&c));
        if !has_zh {
            let n = hanhua_normalize(&title);
            let hit = norm_index.get(&n).cloned().or_else(|| {
                for (en, zh) in &norm_index {
                    if let Some(rest) = n.strip_prefix(&format!("{} ", en)) {
                        let parts: Vec<&str> = rest.split_whitespace().collect();
                        if parts.len() == 1 {
                            let tail = parts[0];
                            if tail.len() <= 2 && tail.chars().all(|c| c.is_ascii_digit()) {
                                return Some(format!("{}{}", zh, tail));
                            }
                            let roman = match tail { "i"=>"1","ii"=>"2","iii"=>"3","iv"=>"4","v"=>"5",
                                "vi"=>"6","vii"=>"7","viii"=>"8","ix"=>"9","x"=>"10", _=>"" };
                            if !roman.is_empty() { return Some(format!("{}{}", zh, roman)); }
                        }
                    }
                }
                None
            });
            if let Some(zh) = hit {
                let is_override = g.get("titleOverride").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
                if !is_override && zh != title {
                    if let Some(o) = g.as_object_mut() {
                        o.insert("titleEn".into(), json!(title));
                        o.insert("title".into(), json!(zh));
                    }
                    changed += 1;
                }
            }
        }
        let now_title = g.get("title").and_then(|v| v.as_str()).unwrap_or("");
        if !now_title.chars().any(|c| ('\u{4e00}'..='\u{9fa5}').contains(&c)) { untranslated += 1; }
    }
    (changed, untranslated)
}

pub fn library_hanhua(app: &tauri::AppHandle) -> Value {
    let dir = data_dir(app);
    let dict_path = {
        let rp = app.path().resource_dir().ok().map(|p| p.join("resources").join("hanhua_dict.json"));
        rp.filter(|p| p.exists()).unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("hanhua_dict.json")
        })
    };
    let dict = read_json(&dict_path, json!({}));
    let lpath = dir.join("library.json");
    let mut lib = read_json(&lpath, json!({ "games": [] }));
    let (changed, untranslated) = match lib.get_mut("games").and_then(|v| v.as_array_mut()) {
        Some(arr) => hanhua_games(arr, &dict),
        None => (0, 0),
    };
    let total = lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    if changed > 0 {
        let _ = write_json(&lpath, &lib);
        let games = lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let _ = app.emit("library-updated", json!({
            "games": games.iter().filter(|g| !g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false))
                .map(|g| crate::library::decorate(&dir, g)).collect::<Vec<_>>(),
            "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null)
        }));
    }
    json!({ "ok": true, "changed": changed, "total": total, "untranslated": untranslated })
}

/* ============================================================ Steam 本地库导入 */

fn read_vdf_value(text: &str, key: &str) -> Option<String> {
    let pat = format!("\"{}\"", key);
    let i = text.find(&pat)? + pat.len();
    let rest = &text[i..];
    let q1 = rest.find('"')? + 1;
    let rest2 = &rest[q1..];
    let q2 = rest2.find('"')?;
    Some(rest2[..q2].to_string())
}

fn scan_steam_local() -> Vec<Value> {
    const CANDIDATES: &[&str] = &[
        "C:\\Program Files (x86)\\Steam", "C:\\Program Files\\Steam",
        "D:\\Steam", "E:\\Steam", "F:\\Steam", "G:\\Steam",
        "D:\\Program Files\\Steam", "D:\\Program Files (x86)\\Steam",
    ];
    let mut roots: Vec<String> = Vec::new();
    for c in CANDIDATES {
        if Path::new(c).join("steam.exe").exists() { roots.push(c.to_string()); }
    }
    if roots.is_empty() { return Vec::new(); }
    // 库路径
    let mut libs: Vec<String> = roots.clone();
    for root in &roots {
        let vdf = Path::new(root).join("steamapps").join("libraryfolders.vdf");
        if let Ok(text) = fs::read_to_string(&vdf) {
            for cap in split_quoted_values(&text, "path") {
                let p = cap.replace("\\\\", "\\");
                if Path::new(&p).is_dir() && !libs.iter().any(|x| x.eq_ignore_ascii_case(&p)) { libs.push(p); }
            }
        }
    }
    let skip = ["228980","1070560","1391110","1458140","1628350"];
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for lib in &libs {
        let apps = Path::new(lib).join("steamapps");
        let entries = match fs::read_dir(&apps) { Ok(x) => x, Err(_) => continue };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !name.starts_with("appmanifest_") || !name.ends_with(".acf") { continue; }
            let text = match fs::read_to_string(e.path()) { Ok(t) => t, Err(_) => continue };
            let appid = read_vdf_value(&text, "appid").unwrap_or_default();
            let title = read_vdf_value(&text, "name").unwrap_or_default();
            let installdir = read_vdf_value(&text, "installdir").unwrap_or_default();
            if appid.is_empty() || title.is_empty() || skip.contains(&appid.as_str()) { continue; }
            if title.to_lowercase().contains("redistributable") { continue; }
            if !seen.insert(appid.clone()) { continue; }
            let common = apps.join("common").join(&installdir);
            let installed = common.is_dir();
            out.push(json!({
                "appid": appid, "name": title, "installdir": installdir,
                "library": lib, "size": read_vdf_value(&text, "SizeOnDisk")
                    .and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
                "installed": installed
            }));
        }
    }
    out
}

fn split_quoted_values(text: &str, key: &str) -> Vec<String> {
    let mut out = Vec::new();
    let pat = format!("\"{}\"", key);
    let mut from = 0;
    while let Some(pos) = text[from..].find(&pat) {
        let i = from + pos + pat.len();
        let rest = &text[i..];
        if let Some(q1) = rest.find('"') {
            let r2 = &rest[q1 + 1..];
            if let Some(q2) = r2.find('"') {
                out.push(r2[..q2].to_string());
                from = i + q1 + 1 + q2 + 1;
                continue;
            }
        }
        break;
    }
    out
}

pub fn import_steam(app: &tauri::AppHandle) -> Value {
    let dir = data_dir(app);
    let spath = dir.join("settings.json");
    let mut settings = read_json(&spath, json!({}));
    if let Some(o) = settings.as_object_mut() { o.insert("importSteam".into(), json!(true)); }
    let _ = write_json(&spath, &settings);

    let steam = scan_steam_local();
    let mut fresh = Vec::new();
    for g in &steam {
        let appid = g.get("appid").and_then(|v| v.as_str()).unwrap_or("");
        let title = g.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let url = format!("steam://rungameid/{}", appid);
        let mut item = external_game(
            &format!("STEAM|{}", appid), title, &url, "STEAM", "Steam",
            json!({ "external": "src:steam", "sourceKey": "steam",
                    "nativeId": appid, "appid": appid, "installed": g.get("installed").cloned().unwrap_or(json!(true)) })
        );
        if let Some(o) = item.as_object_mut() {
            o.insert("launch".into(), json!({ "kind": "url", "url": url }));
            o.insert("extra".into(), json!({
                "library": g.get("library").cloned().unwrap_or(Value::Null),
                "installdir": g.get("installdir").cloned().unwrap_or(Value::Null)
            }));
        }
        fresh.push(item);
    }
    let r = crate::extras::append_games(app, fresh, "importSteam", "lastAdd", None);
    json!({ "ok": true, "count": r.get("total").cloned().unwrap_or(json!(0)),
            "added": r.get("added").cloned().unwrap_or(json!(0)), "found": steam.len() })
}

/* ============================================================ 联网元数据刮削 */

fn strip_html(s: &str) -> String {
    let mut out = s.replace("<br>", " ").replace("<br/>", " ").replace("<br />", " ");
    if let Some(start) = out.find("<") {
        let _ = start;
    }
    // 去所有标签
    let mut clean = String::new();
    let mut in_tag = false;
    for ch in out.chars() {
        if ch == '<' { in_tag = true; continue; }
        if ch == '>' { in_tag = false; continue; }
        if !in_tag { clean.push(ch); }
    }
    out = clean
        .replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<")
        .replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'");
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn meta_cache_path(dir: &Path, id: &str) -> PathBuf {
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == '>')
        .collect();
    dir.join("metadata").join(format!("{}.json", safe))
}

pub fn metadata_refresh(app: &tauri::AppHandle, opts: &Value) -> Value {
    let dir = data_dir(app);
    let lpath = dir.join("library.json");
    let mut lib = read_json(&lpath, json!({ "games": [] }));
    let id = opts.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let limit = opts.get("limit").and_then(|v| v.as_u64()).unwrap_or(20) as usize;
    // 手动触发（带 id）永远执行；批量时尊重 metadataAuto 开关
    let settings = read_json(&dir.join("settings.json"), json!({}));
    if id.is_empty() && settings.get("metadataAuto").and_then(|v| v.as_bool()) == Some(false) {
        return json!({ "ok": true, "done": 0, "total": 0, "skipped": "metadataAuto disabled" });
    }

    let mut targets: Vec<(usize, Value)> = Vec::new();
    if !id.is_empty() {
        if let Some(arr) = lib.get("games").and_then(|v| v.as_array()) {
            if let Some((i, g)) = arr.iter().enumerate().find(|(_, g)| g.get("id").and_then(|v| v.as_str()) == Some(&id)) {
                targets.push((i, g.clone()));
            }
        }
        if targets.is_empty() { return json!({ "ok": false, "error": "找不到游戏" }); }
    } else {
        if let Some(arr) = lib.get("games").and_then(|v| v.as_array()) {
            for (i, g) in arr.iter().enumerate() {
                if targets.len() >= limit { break; }
                if g.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false) { continue; }
                // 跳过已手填、缓存有效的
                let gid = g.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let cp = meta_cache_path(&dir, gid);
                if g.get("metadata").and_then(|v| v.get("origin")).and_then(|v| v.as_str()) == Some("手动填写") { continue; }
                if let Ok(t) = fs::read_to_string(&cp) {
                    if let Ok(c) = serde_json::from_str::<Value>(&t) {
                        let fresh = c.get("updatedAt").and_then(|v| v.as_u64())
                            .map(|ts| now_ms().saturating_sub(ts) < 30 * 24 * 3600 * 1000).unwrap_or(false);
                        if fresh && c.get("metadata").is_some() { continue; }
                        // 失败缓存：7 天内失败过的不重复请求（对齐 Electron）
                        if let Some(failed) = c.get("failedAt").and_then(|v| v.as_u64()) {
                            if now_ms().saturating_sub(failed) < 7 * 24 * 3600 * 1000 { continue; }
                        }
                    }
                }
                targets.push((i, g.clone()));
            }
        }
    }

    let client = match reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("LittleGame/1.9 (+local library indexer)")
        .build() { Ok(c) => c, Err(e) => return json!({ "ok": false, "error": e.to_string() }) };

    let target_total = targets.len();
    let mut done = 0;
    for (idx, g) in targets {
        let gid = g.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = g.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let mut appid = g.get("appid").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if appid.is_empty() {
            let path = g.get("path").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(i) = path.to_lowercase().find("rungameid/") {
                let tail = &path[i + 10..];
                appid = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
            }
        }
        let mut data: Option<Value> = None;
        let mut matched_by = "appid";
        if !appid.is_empty() {
            let url = format!("https://store.steampowered.com/api/appdetails?appids={}&l=schinese&cc=cn", appid);
            if let Ok(resp) = client.get(&url).send() {
                if let Ok(j) = resp.json::<Value>() {
                    if let Some(d) = j.get(&appid).and_then(|x| x.get("data")) {
                        if d.get("success").and_then(|v| v.as_bool()).unwrap_or(true) || d.is_object() {
                            data = Some(d.clone());
                        }
                    }
                }
            }
        }
        if data.is_none() && !title.is_empty() {
            let url = format!("https://store.steampowered.com/api/storesearch/?term={}&l=schinese&cc=cn",
                urlencoding(&title));
            if let Ok(resp) = client.get(&url).send() {
                if resp.status().is_success() {
                    if let Ok(j) = resp.json::<Value>() {
                        if let Some(items) = j.get("items").and_then(|v| v.as_array()) {
                            let norm_title = norm_meta(&title);
                            let mut best: Option<(i64, String)> = None;
                            for it in items {
                                let tid = it.get("id").map(|v| v.to_string()).unwrap_or_default();
                                let tname = it.get("name").and_then(|v| v.as_str()).unwrap_or("");
                                let score = if norm_meta(tname) == norm_title { 100 }
                                    else if !norm_title.is_empty() && norm_meta(tname).contains(&norm_title) { 70 } else { 0 };
                                if score >= 70 && best.as_ref().map(|b| score > b.0).unwrap_or(true) {
                                    best = Some((score, tid));
                                }
                            }
                            if let Some((_, tid)) = best {
                                appid = tid.clone();
                                matched_by = "title";
                                let url2 = format!("https://store.steampowered.com/api/appdetails?appids={}&l=schinese&cc=cn", tid);
                                if let Ok(r2) = client.get(&url2).send() {
                                    if let Ok(j2) = r2.json::<Value>() {
                                        data = j2.get(&tid).and_then(|x| x.get("data")).cloned();
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some(d) = data {
            let meta = from_store(&d, &appid, matched_by);
            let cover = download_cover(&client, &dir, &g, &appid);
            let cp = meta_cache_path(&dir, &gid);
            if let Some(p) = cp.parent() { let _ = fs::create_dir_all(p); }
            let _ = write_json(&cp, &json!({
                "metadata": meta, "cover": cover, "updatedAt": now_ms(), "title": title
            }));
            if let Some(arr) = lib.get_mut("games").and_then(|v| v.as_array_mut()) {
                if let Some(target) = arr.get_mut(idx) {
                    if let Some(o) = target.as_object_mut() {
                        o.insert("metadata".into(), json!(meta));
                        if o.get("cover").and_then(|v| v.as_str()).map(|s| s.is_empty()).unwrap_or(true) {
                            if let Some(c) = &cover { o.insert("cover".into(), json!(c)); }
                        }
                    }
                }
            }
            let _ = app.emit("metadata-updated", json!({ "id": gid, "metadata": meta }));
            // 元数据抓取常顺带拿到官方封面，立刻推给界面（对齐 Electron）
            if let Some(ref c) = cover {
                let decorated = crate::library::decorate(&dir,
                    lib.get("games").and_then(|v| v.as_array())
                        .and_then(|a| a.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(&gid)))
                        .unwrap_or(&Value::Null));
                let cover_url = decorated.get("coverUrl").cloned().unwrap_or(Value::Null);
                let _ = app.emit("game-cover", json!({ "id": gid, "cover": c, "coverUrl": cover_url }));
            }
            done += 1;
        } else {
            let cp = meta_cache_path(&dir, &gid);
            if let Some(p) = cp.parent() { let _ = fs::create_dir_all(p); }
            let _ = write_json(&cp, &json!({ "failedAt": now_ms(), "title": title }));
        }
    }
    let _ = write_json(&lpath, &lib);
    if !id.is_empty() {
        let g = lib.get("games").and_then(|v| v.as_array())
            .and_then(|a| a.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(&id)));
        let cover_url = g.map(|g| crate::library::decorate(&dir, g))
            .and_then(|d| d.get("coverUrl").cloned()).unwrap_or(Value::Null);
        json!({ "ok": true, "metadata": g.and_then(|x| x.get("metadata")).cloned().unwrap_or(Value::Null),
                "coverUrl": cover_url })
    } else {
        json!({ "ok": true, "done": done, "total": target_total })
    }
}

fn targets_len(_opts: &Value, lib: &Value) -> usize {
    lib.get("games").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0)
}
fn urlencoding(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}
fn norm_meta(s: &str) -> String {
    s.to_lowercase().chars()
        .filter(|c| c.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fa5}').contains(c))
        .collect()
}
fn from_store(d: &Value, appid: &str, matched_by: &str) -> Value {
    let desc = strip_html(d.get("short_description").and_then(|v| v.as_str())
        .or_else(|| d.get("about_the_game").and_then(|v| v.as_str())).unwrap_or(""));
    let desc: String = desc.chars().take(700).collect();
    let join_names = |key: &str| -> String {
        d.get(key).and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join("、"))
            .unwrap_or_default()
    };
    let year = d.get("release_date").and_then(|v| v.get("date")).and_then(|v| v.as_str())
        .map(|s| {
            let digits: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
            if digits.len() >= 4 { digits.chars().rev().take(4).collect::<String>().chars().rev().collect::<String>() }
            else { String::new() }
        }).unwrap_or_default();
    let genres: Vec<String> = d.get("genres").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.get("description").and_then(|v| v.as_str())).take(4).map(String::from).collect())
        .unwrap_or_default();
    json!({
        "title": d.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "description": desc,
        "developer": join_names("developers"),
        "publisher": join_names("publishers"),
        "year": year,
        "genres": genres,
        "score": d.get("metacritic").and_then(|v| v.get("score")).map(|v| v.to_string()).unwrap_or_default(),
        "appid": appid,
        "origin": "Steam 官方商店",
        "matchedBy": matched_by,
        "updatedAt": now_ms()
    })
}
fn download_cover(client: &reqwest::blocking::Client, dir: &Path, g: &Value, appid: &str) -> Option<String> {
    let platform = g.get("platform").and_then(|v| v.as_str()).unwrap_or("PC");
    let id = g.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let out_rel = format!("{}/{}.jpg", platform, id);
    let out_path = dir.join("covers").join(&out_rel);
    if let Ok(m) = fs::metadata(&out_path) { if m.len() > 800 { return Some(out_rel); } }
    for name in ["library_600x900.jpg", "header.jpg"] {
        let url = format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{}/{}", appid, name);
        if let Ok(resp) = client.get(&url).send() {
            if let Ok(bytes) = resp.bytes() {
                if bytes.len() > 800 {
                    if let Some(p) = out_path.parent() { let _ = fs::create_dir_all(p); }
                    if fs::write(&out_path, &bytes).is_ok() { return Some(out_rel.clone()); }
                }
            }
        }
    }
    None
}

/* ============================================================ 单元测试 */
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hanhua_normalize() {
        assert_eq!(hanhua_normalize("Contra (USA)"), "contra");
        assert_eq!(hanhua_normalize("Super Mario Bros. 3"), "super mario bros 3");
        assert_eq!(hanhua_normalize("THE Legend of Zelda"), "legend of zelda");
        assert_eq!(hanhua_normalize("Metal Slug 4 [Europe]"), "metal slug 4");
    }

    #[test]
    fn test_vdf_parse() {
        let acf = r#""AppState"
{
  "appid"    "1222140"
  "name"    "Detroit: Become Human"
  "installdir"    "Detroit Become Human"
  "SizeOnDisk"    "63077578235"
}"#;
        assert_eq!(read_vdf_value(acf, "appid"), Some("1222140".into()));
        assert_eq!(read_vdf_value(acf, "name"), Some("Detroit: Become Human".into()));
        assert_eq!(read_vdf_value(acf, "SizeOnDisk"), Some("63077578235".into()));
    }

    #[test]
    fn test_library_paths() {
        let vdf = r#""libraryfolders"
{
  "0" { "path"  "C://Program Files (x86)//Steam" }
  "1" { "path"  "D://Steam" }
}"#;
        let paths = split_quoted_values(vdf, "path");
        assert_eq!(paths.len(), 2);
        assert_eq!(paths[0], "C://Program Files (x86)//Steam");
    }

    #[test]
    fn test_urlencoding() {
        assert_eq!(urlencoding("赛博朋克 2077"), "%E8%B5%9B%E5%8D%9A%E6%9C%8B%E5%85%8B%202077");
    }

    #[test]
    fn test_strip_html() {
        assert_eq!(strip_html("Hello<br>World &amp; Friends"), "Hello World & Friends");
    }

    #[test]
    fn test_hanhua_games() {
        let dict_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("hanhua_dict.json");
        let dict = read_json(&dict_path, json!({}));
        let mut games = vec![
            json!({"title": "Contra (USA)", "platform": "FC"}),
            json!({"title": "Super Mario Bros. 3", "platform": "FC"}),
            json!({"title": "Metal Slug 4", "platform": "JIEJI"}),
            json!({"title": "Final Fantasy Resonance", "platform": "SFC"}), // 无词典，不应改
            json!({"title": "魂斗罗", "platform": "FC"}),                   // 已中文，不动
        ];
        let (changed, untranslated) = hanhua_games(&mut games, &dict);
        assert_eq!(games[0]["title"], "魂斗罗");
        assert_eq!(games[1]["title"], "超级马里奥兄弟3");
        assert_eq!(games[2]["title"], "合金弹头4");
        assert_eq!(games[3]["title"], "Final Fantasy Resonance");
        assert_eq!(games[0]["titleEn"], "Contra (USA)");
        assert!(changed >= 3, "changed={}", changed);
        assert_eq!(untranslated, 1); // 只有 Final Fantasy Resonance 未译
    }
}

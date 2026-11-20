//! 官方游戏目录（`data/catalog.json`）→ 游戏库条目
//!
//! 为什么需要这一层：Electron 版靠 `main/catalog.js::toGames` + `syncExternalGames`
//! 把「官方目录」投影成统一库里的条目，所以全新安装打开就有 200 款 PC + 97 款 Switch
//! 的条目可看可点。Rust 版原来只读 `library.json`，而发布包里没有 `library.json`
//! —— 新用户解压后第一次打开就是一个空壳。
//!
//! 这里补齐同一套投影：id 算法、字段名、`external`/`sourceKey` 标记与 JS 版逐字对齐，
//! 两版的 `library.json` 可以互相搬。目录条目只是「名称 + 资料 + 官方封面」，
//! 不含任何游戏文件。

use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use tauri::Emitter;

use crate::{library, read_json};

fn md5_14(s: &str) -> String {
    use md5::{Digest, Md5};
    let mut h = Md5::new();
    h.update(s.as_bytes());
    format!("{:x}", h.finalize())[..14].to_string()
}

/// 与 JS `gameId(kind, key)` 完全一致，两版共享同一批 id
fn game_id(kind: &str, key: &str) -> String {
    md5_14(&format!("CATALOG|{}|{}", kind, key))
}

fn s_of(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k).and_then(|x| x.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
}

pub fn load(dir: &Path) -> Value {
    let v = read_json(&dir.join("catalog.json"), Value::Null);
    if v.is_object() {
        v
    } else {
        json!({ "version": 1, "fetchedAt": 0, "offline": true, "steam": [], "switch": [] })
    }
}

fn save(dir: &Path, data: &Value) -> Result<(), String> {
    let dest = dir.join("catalog.json");
    let tmp = dir.join("catalog.json.tmp");
    fs::write(&tmp, serde_json::to_string(data).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    fs::rename(&tmp, &dest).map_err(|e| e.to_string())
}

/// 目录状态：设置页那张卡片直接读这些字段
pub fn status(dir: &Path, enabled: bool) -> Value {
    let d = load(dir);
    let steam = list(&d, "steam");
    let sw = list(&d, "switch");
    let cover = steam
        .iter()
        .chain(sw.iter())
        .filter(|x| !s_of(x, "cover").is_empty())
        .count();
    json!({
        "enabled": enabled,
        "offline": d.get("offline").and_then(|v| v.as_bool()).unwrap_or(true),
        "fetchedAt": d.get("fetchedAt").and_then(|v| v.as_i64()).unwrap_or(0),
        "steamCount": steam.len(),
        "switchCount": sw.len(),
        "coverCount": cover,
        "total": steam.len() + sw.len(),
    })
}

/// 目录 → 统一库条目（对齐 main/catalog.js::toGames）
/// catalog.json 里 cover 为空时，按命名规则回退查磁盘已有封面。
/// STEAM 用 appid，SWITCH 用 md5(title)[:14]——与 repair_covers/coverRel 一致。
fn disk_cover(dir: &Path, kind: &str, key: &str) -> Option<String> {
    if key.is_empty() { return None; }
    let p = dir.join("covers").join(kind).join(format!("{}.jpg", key));
    if p.is_file() {
        Some(format!("{}/{}.jpg", kind, key))
    } else {
        None
    }
}

pub fn to_games(dir: &Path) -> Vec<Value> {
    let d = load(dir);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut out = Vec::new();

    for it in list(&d, "steam") {
        let appid = s_of(it, "appid");
        let title = s_of(it, "title");
        if appid.is_empty() || title.is_empty() {
            continue;
        }
        let group = {
            let g = s_of(it, "group");
            if g.is_empty() { "商店".to_string() } else { g }
        };
        let cover = s_of(it, "cover");
        let cover = if cover.is_empty() { disk_cover(dir, "STEAM", &appid).unwrap_or_default() } else { cover };
        out.push(json!({
            "id": game_id("STEAM", &appid),
            "title": title, "sortTitle": title, "platform": "STEAM",
            "path": "", "entry": Value::Null, "size": 0, "added": now,
            "playtime": 0, "playCount": 0, "lastPlayed": 0,
            "favorite": false, "hidden": false,
            "cover": if cover.is_empty() { Value::Null } else { json!(cover) },
            "localCover": Value::Null,
            "source": "Steam 官方目录", "external": "src:catalog", "sourceKey": "catalog",
            "nativeId": format!("catalog:steam:{}", appid), "appid": appid,
            "installed": false,
            "launch": { "kind": "url", "url": format!("https://store.steampowered.com/app/{}/", appid) },
            "note": format!("官方目录 · {} · 未安装，点开前往 Steam 官方商店", group),
            "metadata": { "description": "", "year": "", "developer": "",
                          "genre": group, "origin": "官方目录" }
        }));
    }

    for it in list(&d, "switch") {
        let title = s_of(it, "title");
        if title.is_empty() {
            continue;
        }
        let cover = s_of(it, "cover");
        let cover = if cover.is_empty() { disk_cover(dir, "SWITCH", &md5_14(&title)).unwrap_or_default() } else { cover };
        out.push(json!({
            "id": game_id("SWITCH", &title),
            "title": title, "sortTitle": title, "platform": "SWITCH",
            "path": "", "entry": Value::Null, "size": 0, "added": now,
            "playtime": 0, "playCount": 0, "lastPlayed": 0,
            "favorite": false, "hidden": false,
            "cover": if cover.is_empty() { Value::Null } else { json!(cover) },
            "localCover": Value::Null,
            "source": "Switch 游戏目录", "external": "src:catalog", "sourceKey": "catalog",
            "nativeId": format!("catalog:switch:{}", title), "appid": "",
            "installed": false, "launch": Value::Null,
            "note": "游戏目录 · 未安装，请把游戏文件放进 SWITCH 目录后重新扫描",
            "metadata": {
                "description": format!("{}（Switch）· 游戏目录条目，尚未安装，需自行准备游戏文件。", title),
                "year": s_of(it, "year"), "developer": s_of(it, "developer"),
                "genre": s_of(it, "genre"), "origin": "官方目录"
            }
        }));
    }

    out
}

fn is_catalog(g: &Value) -> bool {
    g.get("sourceKey").and_then(|v| v.as_str()) == Some("catalog")
}

/// 把官方目录并进 `library.json`，返回统一库里的游戏总数。
///
/// - 只追加缺的条目，已存在的原样保留（收藏 / 隐藏 / 改名 / 时长 / 手换的封面都不动）
/// - 目录里新补了封面、而库里这一条还没封面时才回填
/// - 关掉「官方目录」时把目录条目整批移除，本机游戏不受影响
pub fn sync(dir: &Path, enabled: bool) -> usize {
    let mut lib = library::load_lib(dir);
    let mut games: Vec<Value> = lib
        .get("games")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut changed = false;

    if enabled {
        for w in to_games(dir) {
            let wid = w.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if wid.is_empty() {
                continue;
            }
            match games.iter().position(|g| g.get("id").and_then(|v| v.as_str()) == Some(wid.as_str())) {
                Some(i) => {
                    let new_cover = w.get("cover").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if new_cover.is_empty() {
                        continue;
                    }
                    let old_cover = games[i].get("cover").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    // 手换的封面存在 covers/custom/ 下，永远不覆盖
                    if old_cover.is_empty() {
                        if let Some(o) = games[i].as_object_mut() {
                            o.insert("cover".into(), json!(new_cover));
                        }
                        changed = true;
                    }
                }
                None => {
                    games.push(w);
                    changed = true;
                }
            }
        }
    } else {
        let before = games.len();
        games.retain(|g| !is_catalog(g));
        changed = before != games.len();
    }

    if changed {
        if let Some(o) = lib.as_object_mut() {
            o.insert("games".into(), json!(games));
        }
        let _ = crate::write_json(&dir.join("library.json"), &lib);
    }
    games.len()
}

fn emit_library(app: &tauri::AppHandle, dir: &Path) {
    let lib = library::load_lib(dir);
    let games = lib.get("games").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let _ = app.emit(
        "library-updated",
        json!({
            "games": library::visible(dir, &games),
            "scannedAt": lib.get("scannedAt").cloned().unwrap_or(Value::Null)
        }),
    );
}

/// 目录修复（离线可用）：按磁盘上真实存在的封面文件补齐 `catalog.json` 的 cover 字段。
///
/// 联网抓 Steam 商店列表在部分网络下拿不到（官方接口常被墙），所以这里只做能确定的事，
/// 不假装「已更新商店列表」。
///
/// 只补空、不清除——封面文件可能被用户手动整理过，删掉引用等于把已经下好的封面作废。
/// 命名规则与 JS `coverRel` 一致：STEAM 用 appid，SWITCH 用 md5(title) 前 14 位。
fn repair_covers(dir: &Path) -> (Value, usize) {
    let mut d = load(dir);
    let mut fixed = 0usize;
    for k in ["steam", "switch"] {
        let kind = if k == "steam" { "STEAM" } else { "SWITCH" };
        let Some(arr) = d.get_mut(k).and_then(|v| v.as_array_mut()) else { continue };
        for it in arr.iter_mut() {
            if !s_of(it, "cover").is_empty() {
                continue;
            }
            let stem = if kind == "STEAM" {
                s_of(it, "appid")
            } else {
                md5_14(&s_of(it, "title"))
            };
            if stem.is_empty() {
                continue;
            }
            let file = dir.join("covers").join(kind).join(format!("{}.jpg", stem));
            if !file.is_file() {
                continue;
            }
            if let Some(o) = it.as_object_mut() {
                o.insert("cover".into(), json!(format!("{}/{}.jpg", kind, stem)));
            }
            fixed += 1;
        }
    }
    if fixed > 0 {
        let _ = save(dir, &d);
    }
    (d, fixed)
}

/* ------------------------------------------------------------ 命令 */

pub fn catalog_status(app: &tauri::AppHandle) -> Value {
    let dir = crate::data_dir(app);
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let enabled = settings
        .get("catalogEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    status(&dir, enabled)
}

pub fn catalog_toggle(app: &tauri::AppHandle, enabled: bool) -> Value {
    let dir = crate::data_dir(app);
    let path = dir.join("settings.json");
    let mut settings = read_json(&path, json!({}));
    if let Some(o) = settings.as_object_mut() {
        o.insert("catalogEnabled".into(), json!(enabled));
    }
    let _ = crate::write_json(&path, &settings);
    let total = sync(&dir, enabled);
    emit_library(app, &dir);
    let mut st = status(&dir, enabled);
    if let Some(o) = st.as_object_mut() {
        o.insert("ok".into(), json!(true));
        o.insert("libraryTotal".into(), json!(total));
    }
    st
}

/// Steam 官方商店目录接口（无需登录/Key），对齐 Electron SEARCH_URLS + FEATURED_URL
const SEARCH_URLS: &[(&str, &str)] = &[
    ("热门", "https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=topsellers&cc=cn&l=schinese"),
    ("新品", "https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=popularnew&cc=cn&l=schinese"),
    ("特惠", "https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=specials&cc=cn&l=schinese"),
    ("免费开玩", "https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&maxprice=free&cc=cn&l=schinese"),
    ("即将推出", "https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=popularcomingsoon&cc=cn&l=schinese"),
    ("新品推荐", "https://store.steampowered.com/search/results/?query&start=100&count=100&json=1&filter=popularnew&cc=cn&l=schinese"),
    ("热门更多", "https://store.steampowered.com/search/results/?query&start=100&count=100&json=1&filter=topsellers&cc=cn&l=schinese"),
];
const FEATURED_URL: &str = "https://store.steampowered.com/api/featuredcategories?cc=cn&l=schinese";

fn catalog_http_json(url: &str, timeout_secs: u64) -> Option<Value> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .user_agent("Mozilla/5.0 LittleGame/1.20")
        .build().ok()?;
    let resp = client.get(url).send().ok()?;
    if !resp.status().is_success() { return None; }
    serde_json::from_slice(&resp.bytes().ok()?).ok()
}

fn is_non_game(title: &str) -> bool {
    let low = title.to_lowercase();
    ["demo", "playtest", "soundtrack", "sdk", "benchmark", "obs studio", "software",
     "原声带", "试玩版", "测试版"].iter().any(|w| low.contains(w))
}

/// 联网拉取官方目录，写回 catalog.json。失败时保留旧数据不破坏。
fn refresh_catalog_online(dir: &Path) -> Option<usize> {
    let mut map: std::collections::HashMap<String, (String, String)> = std::collections::HashMap::new();
    let mut jobs: Vec<(String, String, bool)> = SEARCH_URLS.iter()
        .map(|(g, u)| (g.to_string(), u.to_string(), false)).collect();
    jobs.push(("精选".into(), FEATURED_URL.into(), true));
    let client_ok = catalog_http_json(SEARCH_URLS[0].1, 12).is_some();
    if !client_ok { return None; } // Steam 接口不可用，调用方保留旧数据

    for (group, url, featured) in jobs {
        let Some(data) = catalog_http_json(&url, 12) else { continue; };
        let mut lists: Vec<(String, Vec<Value>)> = Vec::new();
        if featured {
            for k in ["top_sellers", "new_releases", "specials", "coming_soon"] {
                let items = data.get(k).and_then(|v| v.get("items")).and_then(|v| v.as_array())
                    .cloned().unwrap_or_default();
                lists.push((group.clone(), items));
            }
        } else {
            let items = data.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            lists.push((group.clone(), items));
        }
        for (grp, items) in lists {
            for it in items {
                let appid = it.get("id").and_then(|v| v.as_str())
                    .or_else(|| it.get("appid").and_then(|v| v.as_str()))
                    .map(|s| s.to_string())
                    .or_else(|| it.get("id").and_then(|v| v.as_u64()).map(|n| n.to_string()))
                    .unwrap_or_default();
                let title = it.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                if appid.is_empty() || title.is_empty() || !appid.chars().all(|c| c.is_ascii_digit()) { continue; }
                if is_non_game(&title) { continue; }
                map.entry(appid.clone()).or_insert((title, grp.clone()));
            }
        }
    }
    if map.is_empty() { return None; }

    let previous = load(dir);
    let old_covers: std::collections::HashMap<String, String> = [previous.get("steam"), previous.get("switch")]
        .into_iter()
        .filter_map(|v| v.and_then(|x| x.as_array()))
        .flat_map(|a| a.iter())
        .filter_map(|x| {
            let key = x.get("appid").and_then(|v| v.as_str()).or_else(|| x.get("title").and_then(|v| v.as_str()))?.to_string();
            let cover = x.get("cover").and_then(|v| v.as_str())?.to_string();
            Some((key, cover))
        }).collect();

    let mut steam: Vec<Value> = map.into_iter()
        .map(|(appid, (title, group))| {
            let cover = old_covers.get(&appid).cloned().unwrap_or_default();
            json!({ "appid": appid, "title": title, "group": group, "cover": cover })
        }).collect();
    steam.truncate(260);
    if steam.is_empty() { return None; }

    // 保留现有 switch 数据（Rust 未硬编码 SWITCH_TITLES）
    let switch = previous.get("switch").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let data = json!({
        "version": 1,
        "fetchedAt": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
        "offline": false,
        "steam": steam,
        "switch": switch
    });
    let dest = dir.join("catalog.json");
    let tmp = dir.join("catalog.json.tmp");
    let _ = fs::write(&tmp, serde_json::to_string(&data).unwrap_or_default());
    let _ = fs::rename(&tmp, &dest);
    Some(steam.len())
}

pub fn catalog_refresh(app: &tauri::AppHandle) -> Value {
    let dir = crate::data_dir(app);
    let _ = app.emit(
        "catalog-progress",
        json!({ "phase": "fetch", "message": "正在联网读取 Steam 官方目录…" }),
    );
    let online_count = refresh_catalog_online(&dir);
    let _ = app.emit(
        "catalog-progress",
        json!({ "phase": "covers", "message": "正在核对官方封面…" }),
    );
    let (_d, added) = repair_covers(&dir);
    let settings = read_json(&dir.join("settings.json"), json!({}));
    let enabled = settings
        .get("catalogEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let total = sync(&dir, enabled);
    emit_library(app, &dir);
    let done_msg = match online_count {
        Some(n) => format!("官方目录已更新：{} 款游戏", n),
        None => "Steam 接口不可用，已保留现有目录".to_string(),
    };
    let _ = app.emit(
        "catalog-progress",
        json!({ "phase": "done", "message": done_msg }),
    );
    let mut st = status(&dir, enabled);
    if let Some(o) = st.as_object_mut() {
        o.insert("ok".into(), json!(true));
        o.insert("added".into(), json!(added));
        o.insert("libraryTotal".into(), json!(total));
        o.insert("onlineUpdated".into(), json!(online_count));
    }
    st
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dy-cat-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn seed_catalog(dir: &Path) {
        let cat = json!({
            "version": 1, "fetchedAt": 1, "offline": true,
            "steam": [
                {"appid": "730", "title": "Counter-Strike 2", "group": "热门", "cover": "STEAM/730.jpg"},
                {"appid": "570", "title": "Dota 2", "group": "热门", "cover": ""}
            ],
            "switch": [
                {"title": "塞尔达传说 旷野之息", "year": 2017, "developer": "任天堂",
                 "genre": "动作冒险", "en": "", "cover": "", "steamAppId": ""}
            ]
        });
        fs::write(dir.join("catalog.json"), serde_json::to_string(&cat).unwrap()).unwrap();
    }

    #[test]
    fn ids_match_js_implementation() {
        // 与 main/catalog.js 的 crypto md5('CATALOG|STEAM|730').slice(0,14) 对齐
        use md5::{Digest, Md5};
        let mut h = Md5::new();
        h.update(b"CATALOG|STEAM|730");
        let want = format!("{:x}", h.finalize())[..14].to_string();
        assert_eq!(game_id("STEAM", "730"), want);
    }

    #[test]
    fn projection_shape_matches_renderer_expectations() {
        let d = tmpdir("proj");
        seed_catalog(&d);
        let games = to_games(&d);
        assert_eq!(games.len(), 3);
        let cs = games.iter().find(|g| g["appid"] == "730").unwrap();
        assert_eq!(cs["sourceKey"].as_str(), Some("catalog"));
        assert_eq!(cs["external"].as_str(), Some("src:catalog"));
        assert_eq!(cs["installed"].as_bool(), Some(false));
        assert_eq!(cs["platform"].as_str(), Some("STEAM"));
        assert_eq!(cs["cover"].as_str(), Some("STEAM/730.jpg"));
        assert_eq!(cs["launch"]["kind"].as_str(), Some("url"));
        // 无封面的条目必须是 null 而不是空串，否则界面会去加载空地址
        let dota = games.iter().find(|g| g["appid"] == "570").unwrap();
        assert!(dota["cover"].is_null());
        let zelda = games.iter().find(|g| g["platform"] == "SWITCH").unwrap();
        assert!(zelda["launch"].is_null());
        assert_eq!(zelda["metadata"]["year"].as_str(), Some("2017"));
    }

    #[test]
    fn sync_adds_and_keeps_user_state() {
        let d = tmpdir("sync");
        seed_catalog(&d);
        let total = sync(&d, true);
        assert_eq!(total, 3);
        // 用户收藏 + 改名
        let id = game_id("STEAM", "730");
        let (found, renamed, _) = library::update_core(&d, &id, &json!({"favorite": true, "title": "CS2 国服"}));
        assert!(found && renamed);
        // 再同步一次不能把状态冲掉、也不能重复添加
        let total = sync(&d, true);
        assert_eq!(total, 3);
        let lib = library::load_lib(&d);
        let g = lib["games"].as_array().unwrap().iter()
            .find(|g| g["id"] == json!(id)).unwrap();
        assert_eq!(g["favorite"].as_bool(), Some(true));
        assert_eq!(g["title"].as_str(), Some("CS2 国服"));
    }

    #[test]
    fn sync_disabled_removes_only_catalog_entries() {
        let d = tmpdir("off");
        seed_catalog(&d);
        let native = json!({
            "id": "native1", "title": "本机游戏", "platform": "windows",
            "path": "D:/g/a.exe", "external": "local", "favorite": false, "hidden": false
        });
        fs::write(
            d.join("library.json"),
            serde_json::to_string(&json!({"version":1,"scannedAt":1,"games":[native]})).unwrap(),
        )
        .unwrap();
        assert_eq!(sync(&d, true), 4);
        assert_eq!(sync(&d, false), 1, "关掉目录只清目录条目");
        let lib = library::load_lib(&d);
        let games = lib["games"].as_array().unwrap();
        assert_eq!(games.len(), 1);
        assert_eq!(games[0]["id"].as_str(), Some("native1"));
    }

    #[test]
    fn status_counts_covers() {
        let d = tmpdir("st");
        seed_catalog(&d);
        let st = status(&d, true);
        assert_eq!(st["steamCount"].as_u64(), Some(2));
        assert_eq!(st["switchCount"].as_u64(), Some(1));
        assert_eq!(st["coverCount"].as_u64(), Some(1));
        assert_eq!(st["total"].as_u64(), Some(3));
        assert_eq!(st["enabled"].as_bool(), Some(true));
    }

    #[test]
    fn repair_fills_cover_from_disk() {
        let d = tmpdir("repair");
        seed_catalog(&d);
        let cd = d.join("covers").join("STEAM");
        fs::create_dir_all(&cd).unwrap();
        fs::write(cd.join("570.jpg"), b"\xff\xd8\xff").unwrap();
        let (_v, added) = repair_covers(&d);
        assert_eq!(added, 1);
        let v = load(&d);
        let dota = v["steam"].as_array().unwrap().iter()
            .find(|g| g["appid"] == "570").unwrap();
        assert_eq!(dota["cover"].as_str(), Some("STEAM/570.jpg"));
    }

    /// 目录投影时 cover 为空，也要按 appid 从磁盘认领（否则全新安装/重扫后没封面）
    #[test]
    fn to_games_fills_cover_from_disk() {
        let d = tmpdir("to-games-disk");
        seed_catalog(&d);
        let cd = d.join("covers").join("STEAM");
        fs::create_dir_all(&cd).unwrap();
        fs::write(cd.join("570.jpg"), b"\xff\xd8\xff").unwrap();
        let games = to_games(&d);
        let dota = games.iter().find(|g| g["appid"] == "570").unwrap();
        assert_eq!(dota["cover"].as_str(), Some("STEAM/570.jpg"));
        // catalog 里本来就带 cover 的，保持原值不被磁盘覆盖
        let cs = games.iter().find(|g| g["appid"] == "730").unwrap();
        assert_eq!(cs["cover"].as_str(), Some("STEAM/730.jpg"));
    }
}

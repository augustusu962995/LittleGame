//! 多源封面抓取：libretro 图库（主机/街机 ROM）+ 必应图片（最后兜底）。
//! 对齐 Electron main/covers.js + main/imgsearch.js 的核心能力。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const LIBRETRO: &str = "https://thumbnails.libretro.com";
const CDN: &str = "https://gcore.jsdelivr.net/gh/libretro-thumbnails";

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// HTTP GET（返回 bytes），带超时。复用极简实现，避免依赖额外 crate。
fn http_get(url: &str, timeout_secs: u64) -> Option<Vec<u8>> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) LittleGame/1.20")
        .build().ok()?;
    let resp = client.get(url).send().ok()?;
    if !resp.status().is_success() { return None; }
    let bytes = resp.bytes().ok()?;
    Some(bytes.to_vec())
}

/// 名称归一化：去扩展名/括号/冠词/标点，小写
pub fn normalize(name: &str) -> String {
    let exts = [".zip", ".7z", ".nes", ".smc", ".sfc", ".gba", ".gb", ".gbc", ".md", ".bin",
        ".gen", ".iso", ".cue", ".chd", ".gdi", ".cdi", ".3ds", ".cci", ".cxi", ".cia",
        ".3dsx", ".nsp", ".xci", ".wud", ".wux", ".rpx", ".lnk", ".exe"];
    let mut s = name.to_lowercase();
    for e in exts {
        if s.ends_with(e) { s.truncate(s.len() - e.len()); break; }
    }
    s = s.replace('&', " and ");
    // 去括号内容 (...) [...] （...）
    while let Some(a) = s.find('(') {
        if let Some(b) = s[a..].find(')') { s.replace_range(a..a + b + 1, " "); } else { break; }
    }
    while let Some(a) = s.find('[') {
        if let Some(b) = s[a..].find(']') { s.replace_range(a..a + b + 1, " "); } else { break; }
    }
    // 去冠词：只过滤独立单词（str::replace 会把 zelda 的 "a " 也吃掉，必须按 token）
    s = s.split_whitespace()
        .filter(|w| !matches!(*w, "the" | "a" | "an"))
        .collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() || (c as u32) >= 0x4e00 { out.push(c); }
        else { out.push(' '); }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

struct Index {
    exact: HashMap<String, String>,
    list: Vec<(String, String)>,
}

fn build_index(names: &[String]) -> Index {
    let mut exact = HashMap::new();
    let mut list = Vec::new();
    for name in names {
        let n = normalize(name);
        if n.is_empty() { continue; }
        exact.entry(n.clone()).or_insert_with(|| name.clone());
        list.push((n, name.clone()));
    }
    Index { exact, list }
}

fn match_name(index: &Index, title: &str) -> Option<String> {
    let mut bases: Vec<String> = Vec::new();
    let mut add = |t: &str| {
        let n = normalize(t);
        if n.len() > 1 && !bases.contains(&n) { bases.push(n); }
    };
    add(title);
    // 去副标题（ - / : / ：）
    add(title.split(|c| c == '-' || c == '–' || c == '—' || c == ':' || c == '：').next().unwrap_or(title));
    // 去前导编号
    let trimmed = title.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == '_' || c == '、').trim();
    add(trimmed);
    // 去中文（保留英文部分）
    add(&title.chars().filter(|c| (*c as u32) < 0x4e00).collect::<String>());

    for b in &bases {
        if let Some(v) = index.exact.get(b) { return Some(v.clone()); }
    }
    for b in &bases {
        if b.len() < 5 { continue; }
        for (n, name) in &index.list {
            if n == b || n.starts_with(&format!("{} ", b)) || n.starts_with(b) {
                return Some(name.clone());
            }
        }
    }
    None
}

fn index_path(cache_dir: &Path, system: &str) -> PathBuf {
    // 用 system 的 hex 前 40 位作文件名（对齐 Electron）
    let hex: String = system.as_bytes().iter().map(|b| format!("{:02x}", b)).collect();
    cache_dir.join("index").join(format!("{}.json", &hex[..40.min(hex.len())]))
}

/// 索引拉取失败缓存：README 图库 API 常限流，失败后本次会话不再重复拉（否则每个游戏都卡 60 秒）
static INDEX_FAILED: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();

fn load_index(system: &str, cache_dir: &Path) -> Option<Index> {
    let failed = INDEX_FAILED.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()));
    if failed.lock().map(|m| m.contains(system)).unwrap_or(false) { return None; }
    let path = index_path(cache_dir, system);
    // 先读缓存（30 天有效，对齐 Electron INDEX_TTL）
    if let Ok(text) = fs::read_to_string(&path) {
        if let Ok(cached) = serde_json::from_str::<Value>(&text) {
            let ts = cached.get("fetchedAt").and_then(|v| v.as_u64()).unwrap_or(0);
            if now_ms().saturating_sub(ts) < 30 * 24 * 3600 * 1000 {
                if let Some(names) = cached.get("names").and_then(|v| v.as_array()) {
                    let names: Vec<String> = names.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                    if !names.is_empty() { return Some(build_index(&names)); }
                }
            }
        }
    }
    // 联网拉索引：libretro 目录页 → GitHub API
    let names = match fetch_from_libretro(system).or_else(|| fetch_from_github(system)) {
        Some(n) if !n.is_empty() => n,
        _ => {
            if let Ok(mut m) = failed.lock() { m.insert(system.to_string()); }
            return None;
        }
    };
    if let Some(p) = path.parent() { let _ = fs::create_dir_all(p); }
    let _ = fs::write(&path, serde_json::to_string(&json!({ "fetchedAt": now_ms(), "names": names })).unwrap_or_default());
    Some(build_index(&names))
}

fn fetch_from_libretro(system: &str) -> Option<Vec<String>> {
    let url = format!("{}/{}/Named_Boxarts/", LIBRETRO, urlencode(system));
    let bytes = http_get(&url, 8)?;
    let html = String::from_utf8_lossy(&bytes);
    let mut names = Vec::new();
    // 解析 href="xxx.png"
    let mut rest = html.as_ref();
    while let Some(pos) = rest.find("href=\"") {
        rest = &rest[pos + 6..];
        let end = rest.find('"')?;
        let href = &rest[..end];
        if href.to_lowercase().ends_with(".png") && !href.contains('?') {
            let name = href.rsplit('/').next().unwrap_or("").trim_end_matches(".png");
            if !name.is_empty() { names.push(url_decode(name)); }
        }
        rest = &rest[end + 1..];
    }
    if names.is_empty() { None } else { Some(names) }
}

fn fetch_from_github(system: &str) -> Option<Vec<String>> {
    let repo = system.replace(' ', "_");
    let url = format!("https://api.github.com/repos/libretro-thumbnails/{}/git/trees/master?recursive=1", repo);
    let bytes = http_get(&url, 15)?;
    let data: Value = serde_json::from_slice(&bytes).ok()?;
    let mut names = Vec::new();
    if let Some(tree) = data.get("tree").and_then(|v| v.as_array()) {
        for item in tree {
            if let Some(p) = item.get("path").and_then(|v| v.as_str()) {
                let low = p.to_lowercase();
                if low.starts_with("named_boxarts/") && low.ends_with(".png") {
                    names.push(p.rsplit('/').next().unwrap_or("").trim_end_matches(".png").to_string());
                }
            }
        }
    }
    if names.is_empty() { None } else { Some(names) }
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push(h * 16 + l); i += 3; continue;
            }
        }
        out.push(bytes[i]); i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn repo_of(system: &str) -> String { system.replace(' ', "_") }

/// 下载 libretro 封面：CDN 优先，源站兜底
fn download_image(system: &str, name: &str) -> Option<Vec<u8>> {
    let encoded = urlencode(name);
    let repo = repo_of(system);
    let cdn = format!("{}/{}@master/Named_Boxarts/{}.png", CDN, repo, encoded);
    if let Some(b) = http_get(&cdn, 25) {
        if b.len() > 800 { return Some(b); }
    }
    let origin = format!("{}/{}/Named_Boxarts/{}.png", LIBRETRO, urlencode(system), encoded);
    if let Some(b) = http_get(&origin, 40) {
        if b.len() > 800 { return Some(b); }
    }
    None
}

/// 按平台 system + 游戏标题找 libretro 封面图字节
pub fn find_cover(system: &str, title: &str, cache_dir: &Path) -> Option<(Vec<u8>, String)> {
    if system.is_empty() || title.is_empty() { return None; }
    let index = load_index(system, cache_dir)?;
    let name = match_name(&index, title)?;
    let bytes = download_image(system, &name)?;
    Some((bytes, name))
}

/// 必应图片搜索兜底：抓图片搜索结果页第一张合适的竖版图
pub fn bing_cover(title: &str) -> Option<Vec<u8>> {
    let query = urlencode(&format!("{} game cover poster", title));
    // 直接用 cn.bing.com：www.bing.com 会 302 到这里，reqwest 跟随不稳定
    let url = format!("https://cn.bing.com/images/search?q={}&form=HDRSC3", query);
    let bytes = http_get(&url, 20)?;
    let html = String::from_utf8_lossy(&bytes);
    // 从 murl（媒体 URL）里取第一个 jpg/png
    let pat = "murl&quot;:&quot;";
    let mut rest = html.as_ref();
    while let Some(pos) = rest.find(pat) {
        rest = &rest[pos + pat.len()..];  // 用 pat.len() 不要写死魔数（&quot; 是 6 字符）
        let end = match rest.find("&quot;") { Some(e) => e, None => break };
        let imgurl = &rest[..end];
        if imgurl.starts_with("http") && (imgurl.contains(".jpg") || imgurl.contains(".png") || imgurl.contains(".jpeg")) {
            if let Some(img) = http_get(imgurl, 15) {
                if img.len() > 3000 { return Some(img); }
            }
        }
        rest = &rest[end + 6..];
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_strips_extension_articles_and_punctuation() {
        assert_eq!(normalize("Super Mario Bros. (USA).zip"), "super mario bros");
        assert_eq!(normalize("The Legend of Zelda [USA]"), "legend of zelda");
        assert_eq!(normalize("Final Fantasy VII"), "final fantasy vii");
    }

    #[test]
    fn match_name_exact_and_prefix() {
        let idx = build_index(&[
            "Super Mario Bros. (USA).png".into(),
            "Zelda's Adventure (USA).png".into(),
        ]);
        assert_eq!(match_name(&idx, "Super Mario Bros."), Some("Super Mario Bros. (USA).png".into()));
        assert_eq!(match_name(&idx, "Zelda's Adventure"), Some("Zelda's Adventure (USA).png".into()));
        assert_eq!(match_name(&idx, "完全不相干的游戏"), None);
    }

    #[test]
    fn url_decode_handles_percent_encoding() {
        assert_eq!(url_decode("Super%20Mario%20Bros"), "Super Mario Bros");
        assert_eq!(url_decode("Pok%C3%A9mon"), "Pokémon");
    }
}


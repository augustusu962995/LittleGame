//! 多源封面抓取：libretro 图库（主机/街机 ROM）+ 必应图片（最后兜底）。
//! 对齐 Electron main/covers.js + main/imgsearch.js 的核心能力。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const LIBRETRO: &str = "https://thumbnails.libretro.com";
const CDN: &str = "https://cdn.jsdelivr.net/gh/libretro-thumbnails";
/// 封面下载走 GitHub 加速代理：raw.githubusercontent.com 直连被墙（HTTP 000），
/// jsDelivr 因 libretro-thumbnails 仓库过大返回 403，官方 thumbnails.libretro.com 已停用（404）。
/// 实测 gh-proxy.com 可直连并返回真实图片。
const GH_PROXY: &str = "https://gh-proxy.com/https://raw.githubusercontent.com/libretro-thumbnails";

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// HTTP GET（返回 bytes），带超时。复用极简实现，避免依赖额外 crate。
/// 注意：必须 no_proxy —— 图库/CDN 域名常不在系统代理白名单里，走代理会静默失败。
fn http_get(url: &str, timeout_secs: u64) -> Option<Vec<u8>> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::limited(5))
        .no_proxy()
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
        ".3dsx", ".nsp", ".xci", ".wud", ".wux", ".rpx", ".lnk", ".exe",
        // 图库索引里给的是图片文件名，扩展名也要剥掉，否则精确匹配失效
        ".png", ".jpg", ".jpeg", ".webp"];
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

/// 地区优先级：同一游戏多版本时优先选通用美术（World > US > Europe > Japan/Asia）
fn region_rank(name: &str) -> u8 {
    let l = name.to_lowercase();
    if l.contains("(world") { 0 }
    else if l.contains("(us") { 1 }
    else if l.contains("(europe") { 2 }
    else if l.contains("(japan") { 3 }
    else { 4 }
}

fn build_index(names: &[String]) -> Index {
    let mut exact: HashMap<String, String> = HashMap::new();
    let mut list = Vec::new();
    for name in names {
        let n = normalize(name);
        if n.is_empty() { continue; }
        match exact.get(&n) {
            None => { exact.insert(n.clone(), name.clone()); }
            Some(cur) => {
                // 同名多地区版本：保留地区优先级更高的那个
                if region_rank(name) < region_rank(cur) {
                    exact.insert(n.clone(), name.clone());
                }
            }
        }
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
    // 中文名 → 英文基础名（中文 ROM 名的关键）
    if let Some(en) = cn_to_en(title) {
        add(&en);
        let head = en.trim_end_matches(|c: char| c.is_ascii_digit()).trim();
        if head.len() > 1 { add(head); }
    }

    for b in &bases {
        if let Some(v) = index.exact.get(b) { return Some(v.clone()); }
    }
    for b in &bases {
        if b.len() < 5 { continue; }
        for (n, name) in &index.list {
            if n == b || n.starts_with(&format!("{} ", b)) || n.starts_with(b.as_str()) {
                return Some(name.clone());
            }
            // 反向兼容：查询名带续作号（"contra 2"），图库只有基础名（"Contra"）
            if n.len() >= 5 && b.starts_with(&format!("{} ", n)) {
                return Some(name.clone());
            }
        }
    }
    None
}

/// 中文游戏名 → 英文名别名表（对齐 Electron main/covers.js 的 CN_ALIAS）
const CN_ALIAS: [(&str, &str); 44] = [
    ("重装机兵", "Metal Max"), ("魂斗罗", "Contra"), ("坦克大战", "Battle City"),
    ("三目童子", "Mitsume ga Tooru"), ("冒险岛", "Adventure Island"), ("加纳战机", "Gun-Nac"),
    ("双截龙", "Double Dragon"), ("幽游白书", "Yuu Yuu Hakusho"), ("影子传说", "The Legend of Kage"),
    ("忍者神龟", "Teenage Mutant Ninja Turtles"), ("忍者龙剑传", "Ninja Gaiden"),
    ("成龙踢馆", "Spartan X"), ("松鼠大作战", "Chip 'n Dale Rescue Rangers"),
    ("沙罗曼蛇", "Salamander"), ("超级马里奥", "Super Mario Bros"), ("马里奥", "Super Mario Bros"),
    ("塞尔达传说", "The Legend of Zelda"), ("口袋妖怪", "Pokemon"), ("囗袋妖怪", "Pokemon"),
    ("龙珠", "Dragon Ball"), ("怒之铁拳", "Streets of Rage"), ("蝙蝠侠", "Batman"),
    ("惩罚者", "The Punisher"), ("超级忍", "Shinobi"), ("阿拉丁", "Aladdin"),
    ("快打旋风", "Final Fight"), ("圆桌武士", "Knights of the Round"), ("恶魔城", "Castlevania"),
    ("火箭骑士", "Rocket Knight"), ("炸弹人", "Bomberman"), ("俄罗斯方块", "Tetris"),
    ("最终幻想", "Final Fantasy"), ("真女神转生", "Shin Megami Tensei"),
    ("侠盗猎车手", "Grand Theft Auto"), ("古惑狼", "Crash Bandicoot"),
    ("网球王子", "Tennis no Ouji-sama"), ("赤色要塞", "Jackal"), ("绿色兵团", "Rush'n Attack"),
    ("荒野大镖客", "Gun.Smoke"), ("洛克人", "Mega Man"), ("功夫", "Kung Fu"),
    ("热血", "Kunio-kun"), ("快打刑事", "Riot City"), ("雷鸟", "Thunderbirds"),
];

/// ROM 名字里的汉化/魔改标记词，匹配前要去掉
const HACK_WORDS: [&str; 23] = [
    "无限命", "无限血", "无敌版", "无敌", "加强版", "汉化版", "中文版", "修改版",
    "完全版", "国际版", "日版", "欧版", "美版", "版本", "hack", "HACK", "作弊",
    "不减", "齐全", "完美", "版", "强植版", "强植",
];

/// 中文名转英文基础名：命中别名后，剥掉汉化/魔改词，再取续作编号。
/// 例：「重装机兵强植版V63」→ Metal Max；「魂斗罗2」→ Contra 2
pub fn cn_to_en(title: &str) -> Option<String> {
    let (cn, en) = CN_ALIAS.iter().find(|(cn, _)| title.contains(cn))?;
    let pos = title.find(cn)? + cn.len();
    let mut rest = title[pos..].to_string();
    for w in HACK_WORDS { rest = rest.replace(w, " "); }
    for c in ['：', ':', '，', ',', '、', '。', '.', '-'] { rest = rest.replace(c, " "); }
    // 只认纯数字 token（"V63" 这类版本号不当作续作编号）
    let num = rest
        .split_whitespace()
        .find(|t| !t.is_empty() && t.len() <= 2 && t.chars().all(|c| c.is_ascii_digit()))
        .unwrap_or("");
    if num.is_empty() { Some((*en).to_string()) } else { Some(format!("{} {}", en, num)) }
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
    // 联网拉索引：GitHub 子树 API
    let names = match fetch_from_github(system) {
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

/// 索引源：GitHub 子树 API —— 只列 Named_Boxarts 一个目录。
/// 不用 `?recursive=1`（整个仓库数万文件，JSON 4MB+/易截断超时）；
/// 子树接口 + gzip 实测 448KB / 12 秒 / 13896 条，完整不截断。
fn fetch_from_github(system: &str) -> Option<Vec<String>> {
    let repo = repo_of(system);
    let url = format!(
        "https://api.github.com/repos/libretro-thumbnails/{}/git/trees/master:Named_Boxarts",
        repo
    );
    let bytes = http_get(&url, 90)?;
    let data: Value = serde_json::from_slice(&bytes).ok()?;
    if data.get("truncated").and_then(|v| v.as_bool()).unwrap_or(false) {
        // 截断说明目录超大，仍尽量用已拿到的部分
    }
    let mut names = Vec::new();
    if let Some(tree) = data.get("tree").and_then(|v| v.as_array()) {
        for item in tree {
            if let Some(p) = item.get("path").and_then(|v| v.as_str()) {
                if !p.to_lowercase().ends_with(".png") { continue; }
                // 子树的 path 相对于 Named_Boxarts（可能含子目录前缀）
                let name = p.rsplit('/').next().unwrap_or("").trim_end_matches(".png");
                if !name.is_empty() { names.push(name.to_string()); }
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

/// 下载 libretro 封面：GitHub 加速代理优先 → jsDelivr → 官方源站
fn download_image(system: &str, name: &str) -> Option<Vec<u8>> {
    let file = urlencode(&format!("{}.png", name));
    let repo = repo_of(system);
    // 1) 加速代理（实测可直连，返回真实图片）
    let proxied = format!("{}/{}/master/Named_Boxarts/{}", GH_PROXY, repo, file);
    if let Some(b) = http_get(&proxied, 30) {
        if b.len() > 800 { return Some(b); }
    }
    // 2) jsDelivr（libretro 仓库过大时 403，小仓库可用）
    let cdn = format!("{}/{}@master/Named_Boxarts/{}", CDN, repo, file);
    if let Some(b) = http_get(&cdn, 20) {
        if b.len() > 800 { return Some(b); }
    }
    // 3) 官方源站（目录索引已停用，但文件可能仍在）
    let origin = format!("{}/{}/Named_Boxarts/{}", LIBRETRO, urlencode(system), file);
    if let Some(b) = http_get(&origin, 20) {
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

    #[test]
    fn cn_name_maps_to_english_base() {
        // 汉化/魔改词要被剥掉，不把 V63 这类版本号当续作编号
        assert_eq!(cn_to_en("5.重装机兵强植版V63").as_deref(), Some("Metal Max"));
        assert_eq!(cn_to_en("魂斗罗2").as_deref(), Some("Contra 2"));
        assert_eq!(cn_to_en("超级马里奥").as_deref(), Some("Super Mario Bros"));
        assert_eq!(cn_to_en("完全不相干"), None);
    }

    #[test]
    fn chinese_rom_title_matches_libretro_index() {
        let idx = build_index(&[
            "Metal Max (Japan).png".into(),
            "Contra (USA).png".into(),
        ]);
        assert_eq!(match_name(&idx, "5.重装机兵强植版V63"), Some("Metal Max (Japan).png".into()));
        assert_eq!(match_name(&idx, "魂斗罗"), Some("Contra (USA).png".into()));
    }

    #[test]
    fn multi_region_prefers_world_then_us() {
        let idx = build_index(&[
            "Aliens (Asia).png".into(),
            "Aliens (US).png".into(),
            "Aliens (World set 1).png".into(),
        ]);
        assert_eq!(match_name(&idx, "aliens"), Some("Aliens (World set 1).png".into()));
    }
}



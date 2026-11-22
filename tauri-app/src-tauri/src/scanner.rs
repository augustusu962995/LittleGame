//! ROM 扫描辅助：平台目录别名、文件夹入口解析、垃圾 exe 过滤、
//! 本地封面识别、真实文件大小计算。对齐 Electron main/scanner.js + platforms.js。

use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// 目录别名 → 平台 key（与 Electron platforms.js ALIASES 一致）
const ALIASES: &[(&str, &str)] = &[
    ("nes", "FC"), ("famicom", "FC"), ("snes", "SFC"), ("superfamicom", "SFC"),
    ("megadrive", "MD"), ("genesis", "MD"), ("arcade", "JIEJI"), ("mame", "JIEJI"),
    ("fba", "JIEJI"), ("playstation", "PS1"), ("psx", "PS1"), ("psone", "PS1"),
    ("dreamcast", "DC"), ("saturn", "Saturn"), ("ss", "Saturn"),
    ("ns", "SWITCH"), ("switch", "SWITCH"), ("nsw", "SWITCH"),
    ("wiiu", "WIIU"), ("three_ds", "3DS"), ("n3ds", "3DS"),
    ("pc", "windows"), ("win", "windows"),
    ("epic", "EPIC"), ("epicgames", "EPIC"), ("gog", "GOG"), ("goggalaxy", "GOG"),
    ("origin", "EA"), ("ea", "EA"), ("eadesktop", "EA"),
    ("battlenet", "BATTLENET"), ("blizzard", "BATTLENET"),
    ("ubisoft", "UBISOFT"), ("ubisoftconnect", "UBISOFT"), ("uplay", "UBISOFT"),
];

/// 把目录名归一成平台 key：先精确匹配 platforms 配置，再查别名表。
pub fn resolve_platform_key<'a>(folder: &str, platforms: &'a [Value]) -> Option<&'a str> {
    let low = folder.to_lowercase();
    for p in platforms {
        if let Some(k) = p.get("key").and_then(|v| v.as_str()) {
            if k.eq_ignore_ascii_case(folder) { return Some(k); }
        }
    }
    if let Some((_, key)) = ALIASES.iter().find(|(a, _)| *a == low) {
        // 别名指向的 key 必须在 platforms 里存在
        if platforms.iter().any(|p| p.get("key").and_then(|v| v.as_str()) == Some(*key)) {
            return Some(key);
        }
    }
    None
}

/// 垃圾可执行文件名（安装器 / 运行库 / 反作弊 / 崩溃处理 / 更新器…）
const EXE_JUNK: &[&str] = &[
    "unins", "uninstall", "uninst", "setup", "installer", "install",
    "dxsetup", "dxwebsetup", "dxdiag", "directx", "d3d", "opengl", "vulkan",
    "vcredist", "vc_redist", "vcredist", "redist", "dotnet", "oalinst", "physx", "prereq",
    "easyanticheat", "battleye", "anticheat", "crashhandler", "crashreport", "bugreport",
    "werfault", "crashpad", "config", "settings", "options", "launcher_config",
    "update", "updater", "patch", "repair", "regsvr", "activate", "activation",
    "service", "helper", "tool", "tools", "editor", "leveleditor", "benchmark",
    "sdk", "server", "dedicated", "readme", "eula", "license", "licence",
    "manual", "doc", "docs", "help", "quit", "exit", "steam_api", "galaxyclient",
    "touchup", "cleanup",
];

fn is_junk_exe(name: &str) -> bool {
    let low = name.to_lowercase();
    // 分卷/版本号打头的载荷：xxx.part1.exe、v1.0.6.2087.exe、1.0.0.exe
    if low.contains("part1") || low.contains("part2") { return true; }
    if low.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) && low.matches('.').count() >= 2 {
        return true;
    }
    if low.starts_with('v') && low[1..].chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
        && low.matches('.').count() >= 2 { return true; }
    EXE_JUNK.iter().any(|j| low.starts_with(j) || low.ends_with(j) || low.contains(j))
}

/// 不应作为游戏入口的目录
pub fn is_junk_dir(name: &str) -> bool {
    const JUNK_DIRS: &[&str] = &[
        "redist", "_commonredist", "commonredist", "directx", "vcredist", "dotnet", "dotnetfx",
        "support", "installer", "installers", "prerequisites", "prereq", "__installer", "_installer",
        "docs", "doc", "manual", "saves", "save", "savedata", "savegame", "cache", "temp", "tmp",
        "logs", "log", "crashdumps", "crashreport", "easyanticheat", "battleye", "anticheat",
        "tools", "tool", "sdk", "editor", "tests", "test", "benchmark", "backup", "steam_api",
    ];
    JUNK_DIRS.contains(&name.to_lowercase().as_str())
}

const MEDIA_EXT: &[&str] = &[".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"];
const ART_NAMES: &[&str] = &["cover", "boxart", "folder", "poster", "front", "盒面", "封面"];

/// 在目录里找本地封面（cover.jpg / folder.png / 封面.jpg 等）
pub fn find_art(dir: &Path) -> Option<String> {
    let entries = fs::read_dir(dir).ok()?;
    let mut cands: Vec<PathBuf> = Vec::new();
    for e in entries.flatten() {
        if !e.path().is_file() { continue; }
        let ext = e.path().extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
        if MEDIA_EXT.contains(&format!(".{}", ext).as_str()) { cands.push(e.path()); }
    }
    if cands.is_empty() { return None; }
    for wanted in ART_NAMES {
        for p in &cands {
            let stem = p.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
            if stem == *wanted { return Some(p.to_string_lossy().to_string()); }
        }
    }
    None
}

/// Windows 目录：挑真正的主程序（不取第一个 exe）
///
/// 修正记录：旧版有 `<2MB 一律跳过` 的硬门槛，但 Unity / MonoGame / XNA 类小游戏
/// 主程序本身就很小（实测 Cuphead.exe 0.6MB、Stardew Valley.exe 0.2MB、
/// DaveTheDiver.exe 0.9MB），全被跳过；反而会选中 4GB 的分卷安装包。
/// 现在改为「垃圾词表过滤 + 与目录名同名优先 + 体积兜底」，不再按绝对体积卡门槛。
pub fn detect_main_exe(dir: &Path) -> Option<String> {
    let entries = fs::read_dir(dir).ok()?;
    let dir_name = dir.file_name().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
    // 目录名归一化：只留字母数字，便于与 exe 名比对（"Stardew Valley" → "stardewvalley"）
    let dir_key: String = dir_name.chars().filter(|c| c.is_alphanumeric()).collect();

    let mut cands: Vec<(String, String, u64)> = Vec::new(); // (完整路径, 归一化名, 体积)
    for e in entries.flatten() {
        let p = e.path();
        if !p.is_file() { continue; }
        let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
        if ext != "exe" { continue; }
        let stem = p.file_stem().and_then(|x| x.to_str()).unwrap_or("");
        if is_junk_exe(stem) { continue; }
        let key: String = stem.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
        let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        cands.push((p.to_string_lossy().to_string(), key, size));
    }
    if cands.is_empty() { return None; }

    // 1) 与目录同名 / 互相包含（Cuphead/Cuphead.exe、游戏名/游戏名.exe）
    if !dir_key.is_empty() {
        if let Some((p, _, _)) = cands.iter().find(|(_, k, _)| {
            !k.is_empty() && (k == &dir_key || dir_key.contains(k.as_str()) || k.contains(&dir_key))
        }) {
            return Some(p.clone());
        }
    }
    // 2) 名字像主程序（game / launch / main）
    if let Some((p, _, _)) = cands.iter().find(|(_, k, _)| {
        k.contains("game") || k.contains("launch") || k.ends_with("main")
    }) {
        return Some(p.clone());
    }
    // 3) 体积最大的非垃圾 exe
    cands.sort_by(|a, b| b.2.cmp(&a.2));
    Some(cands[0].0.clone())
}

/// 文件夹形式游戏的入口解析：精确文件名 → 扩展名 → 镜像 → 递归子目录（深度≤3）
pub fn resolve_folder_entry(dir: &Path, platform: &Value, depth: u32) -> Option<String> {
    if depth > 3 { return None; }
    let key = platform.get("key").and_then(|v| v.as_str()).unwrap_or("");
    if key.eq_ignore_ascii_case("windows") { return detect_main_exe(dir); }

    let entries: Vec<_> = fs::read_dir(dir).ok()?.flatten().collect();
    let want: Vec<String> = platform.get("folder").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_lowercase())).collect())
        .unwrap_or_default();
    let exts: Vec<String> = platform.get("exts").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_lowercase())).collect())
        .unwrap_or_default();

    // 精确文件名（EBOOT.BIN 等）
    for e in &entries {
        if !e.path().is_file() { continue; }
        let name = e.file_name().to_string_lossy().to_lowercase();
        if want.contains(&name) { return Some(e.path().to_string_lossy().to_string()); }
    }
    // 指定扩展名
    for w in &want {
        if !w.starts_with('.') { continue; }
        for e in &entries {
            if !e.path().is_file() { continue; }
            let ext = e.path().extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
            if format!(".{}", ext) == *w { return Some(e.path().to_string_lossy().to_string()); }
        }
    }
    // 任意支持的镜像，按文件名排序取第一个
    let mut media: Vec<PathBuf> = entries.iter().filter(|e| {
        if !e.path().is_file() { return false; }
        let ext = e.path().extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
        exts.contains(&format!(".{}", ext))
    }).map(|e| e.path()).collect();
    media.sort();
    if let Some(p) = media.first() { return Some(p.to_string_lossy().to_string()); }
    // 递归子目录
    for e in &entries {
        let dname = e.file_name().to_string_lossy().to_string();
        if e.path().is_dir() && !dname.starts_with('.') && !is_junk_dir(&dname) {
            if let Some(found) = resolve_folder_entry(&e.path(), platform, depth + 1) { return Some(found); }
        }
    }
    None
}

/// 计算游戏真实大小（文件=自身，目录=递归求和， limits: 深度≤4、文件数≤20000）
pub fn game_size(target: &str) -> u64 {
    let p = Path::new(target);
    let Ok(meta) = fs::metadata(p) else { return 0; };
    if meta.is_file() { return meta.len(); }
    fn walk(dir: &Path, depth: u32, seen: &mut u32) -> u64 {
        if depth > 4 || *seen > 20000 { return 0; }
        let Ok(entries) = fs::read_dir(dir) else { return 0; };
        let mut total = 0u64;
        for e in entries.flatten() {
            *seen += 1;
            if *seen > 20000 { break; }
            let p = e.path();
            if p.is_file() { total += fs::metadata(&p).map(|m| m.len()).unwrap_or(0); }
            else if p.is_dir() { total += walk(&p, depth + 1, seen); }
        }
        total
    }
    let mut seen = 0u32;
    walk(p, 0, &mut seen)
}

/// 扫描单个文件时判断是否为垃圾 exe
pub fn should_skip_file(name: &str) -> bool {
    let low = name.to_lowercase();
    if low.starts_with('.') || low == "desktop.ini" || low == "thumbs.db" { return true; }
    let ext = Path::new(name).extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
    if ext == "exe" || ext == "bat" || ext == "cmd" {
        let stem = Path::new(name).file_stem().and_then(|x| x.to_str()).unwrap_or("");
        if is_junk_exe(stem) { return true; }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn platforms() -> Vec<Value> {
        vec![
            json!({"key":"FC","exts":[".nes",".zip"],"folder":[]}),
            json!({"key":"windows","exts":[".exe"],"folder":[]}),
            json!({"key":"PS2","exts":[".iso"],"folder":[]}),
        ]
    }

    #[test]
    fn alias_resolves_to_platform_key() {
        let ps = platforms();
        assert_eq!(resolve_platform_key("nes", &ps), Some("FC"));
        assert_eq!(resolve_platform_key("NES", &ps), Some("FC"));
        assert_eq!(resolve_platform_key("pc", &ps), Some("windows"));
        assert_eq!(resolve_platform_key("unknowndir", &ps), None);
    }

    #[test]
    fn junk_exe_is_filtered() {
        assert!(should_skip_file("unins000.exe"));
        assert!(should_skip_file("vcredist_x64.exe"));
        assert!(should_skip_file("UnityCrashHandler64.exe"));
        assert!(should_skip_file("v1.0.6.2087.part1.exe"));
        assert!(!should_skip_file("MyAwesomeGame.exe"));
    }

    /// 回归：真实用户目录里的主程序选择。
    /// 反例（旧逻辑会选错或选不到）：
    /// - Cuphead.exe 仅 0.6MB，旧版 <2MB 门槛直接跳过
    /// - 潜水员戴夫目录里 UnityCrashHandler64.exe(1.5MB) 比主程序(0.9MB) 还大
    /// - 茶杯头/BK01327 里的 CD.v1.3.4.part1.exe 有 4GB，是分卷安装包
    #[test]
    fn detect_main_exe_real_layout() {
        let cases = [
            (r"D:\点游\GAME\windows\分手厨房", "Overcooked2.exe"),
            (r"D:\点游\GAME\windows\潜水员戴夫", "DaveTheDiver.exe"),
            (r"D:\点游\GAME\windows\茶杯头", "Cuphead.exe"),
            (r"D:\点游\GAME\windows\星露谷物语\Stardew Valley", "Stardew Valley.exe"),
            (r"D:\点游\GAME\windows\塞尔达传说 时之笛\runtime", "hookshot.exe"),
        ];
        for (dir, want) in cases {
            let p = Path::new(dir);
            if !p.is_dir() { continue; }
            let got = detect_main_exe(p);
            assert_eq!(
                got.as_deref().map(|s| Path::new(s).file_name().unwrap().to_string_lossy().to_string()),
                Some(want.to_string()),
                "目录 {} 应选中 {}，实际 {:?}", dir, want, got
            );
        }
    }

    /// 回归：分卷安装包目录不应识别出任何主程序
    #[test]
    fn part1_exe_dir_has_no_main_exe() {
        let p = Path::new(r"D:\点游\GAME\windows\茶杯头\BK01327");
        if !p.is_dir() { return; }
        assert!(detect_main_exe(p).is_none(), "只含分卷安装包的目录不应产出游戏");
    }
}

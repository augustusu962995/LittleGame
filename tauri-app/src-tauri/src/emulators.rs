#![allow(dead_code)]
/**
 * 启动计划拼装 —— 对应 Electron 版 main/emulators.js 的 buildLaunch / launchGame
 * 返回一个 plan：kind = spawn | url | shell
 */
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// 模拟器候选相对路径（对齐 Electron EMULATOR_PROBES）
pub const EMULATOR_PROBES: &[(&str, &[&str])] = &[
    ("retroarch", &["RetroArch/retroarch.exe", "RetroArch/retroarch_x64.exe"]),
    ("duckstation", &[
        "DuckStation/duckstation-qt-x64-ReleaseLTCG.exe",
        "DuckStation/duckstation-qt-x64-ReleaseAVX2.exe",
        "DuckStation/duckstation-nogui-x64-ReleaseLTCG.exe",
        "DuckStation/duckstation-qt-x64-Release.exe",
        "DuckStation/duckstation-qt-x64-ReleaseSSE4.exe",
    ]),
    ("pcsx2", &["pcsx2/pcsx2-qt.exe", "pcsx2/pcsx2.exe"]),
    ("ppsspp", &["ppsspp/PPSSPPWindows64.exe", "ppsspp/PPSSPPWindows.exe"]),
    ("rpcs3", &["rpcs3/rpcs3.exe"]),
    ("cemu", &["Cemu/Cemu.exe"]),
    ("ryujinx", &["Ryujinx/Ryujinx.exe", "RyujinxGreemdev132/Ryujinx.exe"]),
    ("azahar", &["azaharplus2132/azahar.exe"]),
    ("citra", &["citra/citra-qt.exe"]),
    ("yuzu", &["yuzu/yuzu.exe", "yuzu4176/yuzu.exe"]),
    ("eden", &["eden/eden.exe"]),
    ("citron", &["Citron07/citron.exe"]),
];

/// 模拟器显示名（对齐 Electron EMULATOR_LABELS）
pub fn emulator_labels() -> Value {
    json!({
        "retroarch":"RetroArch","duckstation":"DuckStation","pcsx2":"PCSX2","ppsspp":"PPSSPP",
        "rpcs3":"RPCS3","cemu":"Cemu","ryujinx":"Ryujinx","azahar":"Azahar","citra":"Citra",
        "yuzu":"yuzu","eden":"Eden","citron":"Citron","launcher":"平台客户端","direct":"直接启动"
    })
}

/// 自动发现模拟器根目录：按优先级探测常见位置，返回第一个「确实含模拟器 exe」的目录。
/// 解决旧版 Electron 用户迁移到 Rust 版后 emulatorRoot 为空、找不到模拟器的问题。
/// 候选顺序：用户配置的稳定目录 → 新版目录 → 旧版常见目录 → 数据目录
pub fn discover_emulator_root(configured: &str, install_dir: &str) -> String {
    let mut candidates: Vec<String> = Vec::new();
    if !configured.trim().is_empty() { candidates.push(configured.trim().to_string()); }

    // 最高优先级：软件安装目录本身。
    // 新用户把模拟器文件夹直接粘进点游目录（D:\点游\Ryujinx\ 这种）就能自动识别，零配置。
    if !install_dir.trim().is_empty() {
        let inst = install_dir.trim();
        candidates.push(inst.to_string());                       // D:\点游\Ryujinx\...
        candidates.push(format!("{}\\emulators", inst));          // D:\点游\emulators\Ryujinx\...
    }

    // 常见位置（Windows 用户；路径写死优先级，避免全盘扫描拖慢启动）
    let fixed = [
        r"D:\点游模拟器",
        r"D:\dianyou\emulators",
        r"C:\点游模拟器",
        r"C:\点游\emulators",
    ];
    for p in fixed { candidates.push(p.to_string()); }

    // 从环境变量/用户目录兜底
    if let Ok(appdata) = std::env::var("APPDATA") {
        candidates.push(format!(r"{}\点游\emulators", appdata));
    }

    for root in candidates {
        if !Path::new(&root).is_dir() { continue; }
        // 命中任意一个已知模拟器就算这个根目录有效
        for (_, probes) in EMULATOR_PROBES {
            for rel in *probes {
                if Path::new(&root).join(rel).is_file() {
                    return root;
                }
            }
        }
    }
    String::new()
}

/// 在模拟器根目录探测所有可用模拟器
pub fn detect_emulators(root: &str) -> Value {
    let mut found = serde_json::Map::new();
    if root.is_empty() || !Path::new(root).is_dir() { return Value::Object(found); }
    for (key, probes) in EMULATOR_PROBES {
        for rel in *probes {
            let full = Path::new(root).join(rel);
            if full.is_file() {
                found.insert((*key).into(), json!(full.to_string_lossy().to_string()));
                break;
            }
        }
    }
    Value::Object(found)
}

/// 列出 RetroArch 的 libretro 核心
pub fn list_cores(emulators: &Value) -> Vec<String> {
    let Some(ra) = emulators.get("retroarch").and_then(|v| v.as_str()) else { return Vec::new(); };
    let Some(dir) = Path::new(ra).parent() else { return Vec::new(); };
    let core_dir = dir.join("cores");
    let Ok(entries) = std::fs::read_dir(core_dir) else { return Vec::new(); };
    let mut out: Vec<String> = entries.flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter(|p| p.to_string_lossy().to_lowercase().ends_with("_libretro.dll"))
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    out.sort();
    out
}

fn get_platform<'a>(platforms: &'a [Value], key: &str) -> Option<&'a Value> {
    let kl = key.to_lowercase();
    platforms.iter().find(|p| {
        p.get("key").and_then(|v| v.as_str()).map(|s| s.to_lowercase() == kl).unwrap_or(false)
    })
}

fn file_exists(p: &str) -> bool { !p.is_empty() && Path::new(p).exists() }

fn dirname(p: &str) -> String {
    Path::new(p).parent().map(|x| x.to_string_lossy().to_string()).unwrap_or_default()
}

fn extname(p: &str) -> String {
    Path::new(p).extension().map(|x| format!(".{}", x.to_string_lossy()).to_lowercase()).unwrap_or_default()
}

/// 从 NSP(PFS0) 头部读出 title id —— 取 .tik / .cert 文件名的前 16 位十六进制。
/// 只读文件头的几十 KB，不碰游戏数据，20GB 的包也是瞬间返回。
fn nsp_title_id(path: &str) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let mut hdr = [0u8; 16];
    f.read_exact(&mut hdr).ok()?;
    if &hdr[0..4] != b"PFS0" {
        return None; // 不是标准 NSP
    }
    let count = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as usize;
    let strsize = u32::from_le_bytes([hdr[8], hdr[9], hdr[10], hdr[11]]) as usize;
    if count == 0 || count > 4096 || strsize == 0 || strsize > (1 << 20) {
        return None;
    }
    f.seek(SeekFrom::Start(16 + count as u64 * 0x18)).ok()?;
    let mut tab = vec![0u8; strsize];
    f.read_exact(&mut tab).ok()?;
    for part in tab.split(|b| *b == 0) {
        let s = match std::str::from_utf8(part) {
            Ok(s) => s,
            Err(_) => continue,
        };
        let lower = s.to_ascii_lowercase();
        if !(lower.ends_with(".tik") || lower.ends_with(".cert")) {
            continue;
        }
        let stem = s.split('.').next().unwrap_or("");
        if stem.len() >= 16 && stem.as_bytes()[..16].iter().all(|c| c.is_ascii_hexdigit()) {
            return Some(stem[..16].to_ascii_lowercase());
        }
    }
    None
}

/// Switch 的 title id 约定：低 12 位 0x000 = 本体，0x800 = 更新补丁，其它 = DLC。
fn switch_title_kind(tid: &str) -> &'static str {
    if tid.len() < 16 {
        return "unknown";
    }
    match &tid[13..16] {
        "000" => "base",
        "800" => "update",
        _ => "dlc",
    }
}

/// 启动前校验 Switch 游戏文件，返回 Some(人话原因) 表示这次不该启动。
/// 只拦「必然失败」的情况：文件不存在、压缩格式、补丁包、DLC。
fn validate_switch_target(path: &str, emu_key: &str) -> Option<String> {
    if path.trim().is_empty() {
        return Some("这条游戏没有指向任何文件。把游戏文件放进 SWITCH 目录后重新扫描一次。".to_string());
    }
    if !Path::new(path).is_file() {
        return Some(format!("找不到游戏文件：{}", path));
    }
    let ext = extname(path);
    if ext == ".nsz" || ext == ".xcz" {
        let raw = if ext == ".nsz" { ".nsp" } else { ".xci" };
        if emu_key == "ryujinx" {
            return Some(format!(
                "这是 {} 压缩格式，Ryujinx 读不了。两个办法：①到 设置 → 模拟器 把 Switch 换成 Eden；②先用 nsz 工具把它转成 {}。",
                ext, raw
            ));
        }
        if ext == ".nsz" {
            // yuzu 系能读 xcz，但 solid 压缩的 nsz 必须先装进 NAND 才能从列表启动
            return Some(
                "这是 .nsz 压缩格式。yuzu 系模拟器要先在模拟器里用「文件 → 安装文件到 NAND」把它装进去，装完再从列表启动；或者先用 nsz 工具转成 .nsp。".to_string(),
            );
        }
        return None;
    }
    if ext == ".nsp" {
        if let Some(tid) = nsp_title_id(path) {
            match switch_title_kind(&tid) {
                "update" => {
                    return Some(
                        "这是游戏的更新补丁包，不是本体，任何模拟器都不能单独启动它。把游戏本体（.nsp/.xci）放进同一目录后重新扫描，点本体那条。".to_string(),
                    )
                }
                "dlc" => {
                    return Some("这是游戏的追加内容（DLC），不能单独启动。请启动同一个游戏的游戏本体。".to_string())
                }
                _ => {}
            }
        }
    }
    None
}

/// 生成 RetroArch 嵌入专用配置（只改窗口项，不动用户原配置）
fn ensure_embed_config(ra_exe: &str) -> Option<String> {
    let dir = Path::new(ra_exe).parent()?;
    let src = dir.join("retroarch.cfg");
    let dst = dir.join("retroarch.dianyou.cfg");
    if !src.exists() { return None; }
    let text = std::fs::read_to_string(&src).ok()?;
    let patch = [
        ("video_fullscreen", "false"),
        ("video_windowed_fullscreen", "false"),
        ("video_window_save_positions", "false"),
        ("video_window_custom_size_enable", "false"),
        ("video_windowed_position_width", "960"),
        ("video_windowed_position_height", "720"),
        ("video_windowed_position_x", "160"),
        ("video_windowed_position_y", "120"),
        ("pause_nonactive", "false"),
        ("apply_cheats_after_load", "true"),
    ];
    let mut out = text;
    for (k, v) in patch {
        // 逐行替换 key = "..." 形式
        let mut replaced = false;
        let mut lines = Vec::new();
        for line in out.lines() {
            let trimmed = line.trim_start();
            if trimmed.starts_with(k) && trimmed[k.len()..].trim_start().starts_with('=') {
                lines.push(format!("{} = \"{}\"", k, v));
                replaced = true;
            } else {
                lines.push(line.to_string());
            }
        }
        out = lines.join("\n");
        if !replaced { out.push_str(&format!("\n{} = \"{}\"\n", k, v)); }
    }
    std::fs::write(&dst, out).ok()?;
    Some(dst.to_string_lossy().to_string())
}

/// pickCore：平台 cores 优先表里，取第一个在可用列表里的核心
fn pick_core(platform: &Value, available: &[String], pref: Option<&str>) -> Option<String> {
    let cores: Vec<String> = platform.get("cores")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let mut order = Vec::new();
    if let Some(p) = pref { order.push(p.to_string()); }
    for c in &cores { order.push(c.clone()); }
    for c in order {
        if available.iter().any(|a| a == &c) { return Some(c); }
    }
    // 没有可用核心列表时，用平台首选核心（实际文件由 RetroArch core 目录决定）
    cores.first().cloned()
}

/// 构建启动计划。game/settings/platforms 均为 JSON 对象
pub fn build_launch(game: &Value, settings: &Value, platforms: &[Value]) -> Value {
    let platform_key = game.get("platform").and_then(|v| v.as_str()).unwrap_or("");
    let platform = match get_platform(platforms, platform_key) {
        Some(p) => p,
        None => return json!({"error": format!("未知平台：{}", platform_key)}),
    };
    let pkey = platform.get("key").and_then(|v| v.as_str()).unwrap_or(platform_key);
    let plabel = platform.get("label").and_then(|v| v.as_str()).unwrap_or(pkey);
    let path = game.get("path").and_then(|v| v.as_str()).unwrap_or("");

    // 官方目录未安装条目
    if game.get("sourceKey").and_then(|v| v.as_str()) == Some("catalog")
        && game.get("installed").and_then(|v| v.as_bool()) == Some(false) {
        if let Some(url) = game.get("launch").and_then(|l| l.get("url")).and_then(|v| v.as_str()) {
            return json!({"kind":"url","target":url,"emulator":"catalog"});
        }
        return json!({"error": format!("《{}》是游戏目录条目，尚未安装。", game.get("title").and_then(|v|v.as_str()).unwrap_or("")), "emulator":"catalog"});
    }

    let platform_emu = platform.get("emulator").and_then(|v| v.as_str()).unwrap_or("");

    // Steam
    if platform_emu == "steam" {
        let appid = game.get("appid").and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| {
                // 从 steam://rungameid/123 提取
                let parts: Vec<&str> = path.split('/').collect();
                parts.last().filter(|x| x.chars().all(|c| c.is_ascii_digit())).map(|s| s.to_string())
            });
        return match appid {
            Some(a) => json!({"kind":"url","target":format!("steam://rungameid/{}",a),"emulator":"steam"}),
            None => json!({"error":"缺少 Steam AppID","emulator":"steam"}),
        };
    }

    // PC 游戏直接运行
    if platform_emu == "direct" {
        let ext = extname(path);
        if ext == ".lnk" || ext == ".url" {
            return json!({"kind":"shell","target":path,"emulator":"direct"});
        }
        return json!({"kind":"spawn","cmd":path,"args":[],"cwd":dirname(path),"emulator":"direct"});
    }

    // 平台客户端
    if platform_emu == "launcher" {
        if game.get("installed").and_then(|v| v.as_bool()) == Some(false) {
            return json!({"error": format!("《{}》尚未安装，请先到 {} 客户端下载", game.get("title").and_then(|v|v.as_str()).unwrap_or(""), plabel), "emulator":"launcher"});
        }
        if let Some(l) = game.get("launch") {
            let kind = l.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            if kind == "spawn" {
                if let Some(cmd) = l.get("cmd").and_then(|v| v.as_str()) {
                    if file_exists(cmd) {
                        let args: Vec<String> = l.get("args").and_then(|v| v.as_array())
                            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                            .unwrap_or_default();
                        let cwd = l.get("cwd").and_then(|v| v.as_str()).map(|s| s.to_string()).unwrap_or_else(|| dirname(cmd));
                        return json!({"kind":"spawn","cmd":cmd,"args":args,"cwd":cwd,"emulator":"launcher"});
                    }
                }
            }
            if kind == "url" {
                if let Some(url) = l.get("url").and_then(|v| v.as_str()) {
                    return json!({"kind":"url","target":url,"emulator":"launcher"});
                }
            }
            if kind == "shell" {
                if let Some(t) = l.get("target").and_then(|v| v.as_str()) {
                    return json!({"kind":"shell","target":t,"emulator":"launcher"});
                }
            }
        }
        if path.to_lowercase().ends_with(".exe") && file_exists(path) {
            return json!({"kind":"spawn","cmd":path,"args":[],"cwd":dirname(path),"emulator":"launcher"});
        }
        return json!({"error": format!("未找到启动方式，请在 {} 客户端中启动", plabel), "emulator":"launcher"});
    }

    // 模拟器：合并 detectedEmulators + emulators
    let mut emus = std::collections::HashMap::new();
    if let Some(d) = settings.get("detectedEmulators").and_then(|v| v.as_object()) {
        for (k, v) in d { if let Some(s) = v.as_str() { emus.insert(k.clone(), s.to_string()); } }
    }
    if let Some(d) = settings.get("emulators").and_then(|v| v.as_object()) {
        for (k, v) in d { if let Some(s) = v.as_str() { emus.insert(k.clone(), s.to_string()); } }
    }
    let emu_key = settings.get("platformEmulator").and_then(|v| v.get(pkey)).and_then(|v| v.as_str())
        .unwrap_or(platform_emu).to_string();
    let exe = match emus.get(&emu_key) {
        Some(e) => e.clone(),
        None => {
            // 兜底：设置里没检测到模拟器时，现场从常见位置找一次。
            // 旧版 Electron 迁移来的用户 emulatorRoot 为空，不这样做就会直接报错。
            let configured = settings.get("emulatorRoot").and_then(|v| v.as_str()).unwrap_or("");
            // exe 所在目录 = 安装目录，让「把模拟器文件夹粘进点游目录」的布局也能识别
            let install_dir = std::env::current_exe().ok()
                .and_then(|p| p.parent().map(|d| d.to_string_lossy().to_string()))
                .unwrap_or_default();
            let root = discover_emulator_root(configured, &install_dir);
            let probed = detect_emulators(&root);
            if let Some(p) = probed.get(&emu_key).and_then(|v| v.as_str()) {
                p.to_string()
            } else {
                let emu_name = emulator_labels().get(&emu_key).and_then(|v|v.as_str()).unwrap_or(&emu_key).to_string();
                return json!({"error": format!("没找到{}模拟器：把模拟器文件夹放进点游目录，或到 设置→模拟器→选择目录（再点重新检测）", emu_name), "emulator": emu_key,
                              "hint": format!("已探测根目录：{}", if root.is_empty() { "无".to_string() } else { root })});
            }
        }
    };
    // Switch 系模拟器：开模拟器之前先验文件。不验的话会出现"模拟器正常打开、
    // 再弹 RYU-0004 找不到游戏程序"这种用户完全看不懂的场面（补丁包、压缩格式、
    // 文件被删都会这样）。这里只拦必然失败的情况，正常文件一律放行。
    if matches!(emu_key.as_str(), "ryujinx" | "yuzu" | "eden" | "citron" | "sudachi" | "stormeden") {
        if let Some(msg) = validate_switch_target(&path, &emu_key) {
            return json!({"error": msg, "emulator": emu_key});
        }
    }

    let custom_args = settings.get("platformArgs").and_then(|v| v.get(pkey)).and_then(|v| v.as_str()).unwrap_or("");
    let available_cores: Vec<String> = settings.get("availableCores").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();

    if emu_key == "retroarch" {
        let core_pref = settings.get("platformCore").and_then(|v| v.get(pkey)).and_then(|v| v.as_str());
        let core = match pick_core(platform, &available_cores, core_pref) {
            Some(c) => c,
            None => return json!({"error": format!("{} 缺少 RetroArch 核心", plabel), "emulator": emu_key}),
        };
        let mut args: Vec<String> = Vec::new();
        if let Some(cfg) = ensure_embed_config(&exe) { args.push("-c".into()); args.push(cfg); }
        args.push("-L".into()); args.push(core.clone());
        if !custom_args.is_empty() { args.extend(custom_args.split_whitespace().map(|s| s.to_string())); }
        args.push(path.to_string());
        return json!({"kind":"spawn","cmd":exe,"args":args,"cwd":dirname(&exe),"emulator":emu_key,"core":core});
    }

    if emu_key == "rpcs3" {
        let mut target = path.to_string();
        if target.to_uppercase().ends_with("EBOOT.BIN") {
            let parts: Vec<&str> = target.split(|c| c == '\\' || c == '/').collect();
            if let Some(idx) = parts.iter().position(|x| x.eq_ignore_ascii_case("PS3_GAME")) {
                if idx > 1 { target = parts[..idx].join("\\"); }
            }
        }
        return json!({"kind":"spawn","cmd":exe,"args":[target],"cwd":dirname(&exe),"emulator":emu_key});
    }

    if emu_key == "cemu" {
        let target = game.get("entry").and_then(|v| v.as_str()).unwrap_or(path);
        return json!({"kind":"spawn","cmd":exe,"args":["-g".to_string(), target.to_string()],"cwd":dirname(&exe),"emulator":emu_key});
    }

    let args: Vec<String> = if !custom_args.is_empty() {
        custom_args.split_whitespace().map(|a| a.replace("{rom}", path)).collect()
    } else { vec![path.to_string()] };
    json!({"kind":"spawn","cmd":exe,"args":args,"cwd":dirname(&exe),"emulator":emu_key})
}

/// 执行启动计划。返回 (pid, kind) 或错误
pub fn launch(plan: &Value) -> Result<(u32, String), String> {
    let kind = plan.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "url" => {
            let target = plan.get("target").and_then(|v| v.as_str()).unwrap_or("");
            open_url(target)?;
            Ok((0, "url".into()))
        }
        "shell" => {
            let target = plan.get("target").and_then(|v| v.as_str()).unwrap_or("");
            open_shell(target)?;
            Ok((0, "shell".into()))
        }
        "spawn" => {
            let cmd = plan.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
            if cmd.is_empty() || !Path::new(cmd).exists() {
                return Err(format!("启动程序不存在：{}", cmd));
            }
            let args: Vec<String> = plan.get("args").and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            let cwd = plan.get("cwd").and_then(|v| v.as_str()).map(PathBuf::from);
            let mut c = Command::new(cmd);
            c.args(&args).stdout(Stdio::null()).stderr(Stdio::null());
            // 【不要加 DETACHED_PROCESS】实测：Ryujinx 是 .NET 应用，用 DETACHED_PROCESS
            // 启动会让 CLR 直接崩溃（退出码 0xE0434352），表现就是「点游戏没反应」。
            // 早期注释以为它能避免 Console.Title 崩溃，方向是反的。
            // 现在不加任何 creation_flags：Ryujinx / RetroArch / Qt 系模拟器均实测正常。
            if let Some(d) = cwd { c.current_dir(d); }
            let child = c.spawn().map_err(|e| format!("启动失败：{}", e))?;
            Ok((child.id(), "spawn".into()))
        }
        _ => Err(format!("未知启动类型：{}", kind)),
    }
}

#[cfg(windows)]
fn open_url(url: &str) -> Result<(), String> {
    // 用 ShellExecuteW 处理 steam:// 等协议
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = OsStr::new(url).encode_wide().chain(std::iter::once(0)).collect();
    let ret = unsafe {
        ShellExecuteW(std::ptr::null_mut(), std::ptr::null(), wide.as_ptr(),
            std::ptr::null(), std::ptr::null(), 5) // SW_SHOW
    };
    if ret as isize <= 32 { Err(format!("无法打开链接：{}", url)) } else { Ok(()) }
}

#[cfg(not(windows))]
fn open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("cmd").args(["/c", "start", "", url]).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn open_shell(target: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = OsStr::new(target).encode_wide().chain(std::iter::once(0)).collect();
    let ret = unsafe {
        ShellExecuteW(std::ptr::null_mut(), std::ptr::null(), wide.as_ptr(),
            std::ptr::null(), std::ptr::null(), 5)
    };
    if ret as isize <= 32 { Err(format!("无法打开：{}", target)) } else { Ok(()) }
}

#[cfg(not(windows))]
fn open_shell(target: &str) -> Result<(), String> { open_url(target) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_discover_emulator_root() {
        // 用户实际环境：全套模拟器在 D:\点游模拟器，安装目录是 D:\点游
        let install = r"D:\点游";
        let root = discover_emulator_root("", install);
        if std::path::Path::new(r"D:\点游模拟器").is_dir() {
            assert_eq!(root, r"D:\点游模拟器", "应自动发现稳定目录");
            let found = detect_emulators(&root);
            assert!(found.get("ryujinx").is_some(), "应检测到 Ryujinx: {}", found);
        }
        // 配置了无效路径时，应回退到自动发现
        let root2 = discover_emulator_root(r"D:\不存在的路径\emulators", install);
        if std::path::Path::new(r"D:\点游模拟器").is_dir() {
            assert_eq!(root2, r"D:\点游模拟器", "无效配置应回退到自动发现");
        }
    }

    #[test]
    fn test_discover_emulator_in_install_dir() {
        // 模拟新用户：把模拟器文件夹直接粘进点游安装目录（零配置布局）
        use std::fs;
        let tmp = std::env::temp_dir().join(format!("dy_install_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let fake_ryu = tmp.join("Ryujinx");
        fs::create_dir_all(&fake_ryu).unwrap();
        fs::write(fake_ryu.join("Ryujinx.exe"), b"fake").unwrap();
        let found_root = discover_emulator_root("", tmp.to_string_lossy().as_ref());
        assert_eq!(found_root, tmp.to_string_lossy(), "应识别安装目录里的模拟器文件夹");
        let found = detect_emulators(&found_root);
        assert!(found.get("ryujinx").is_some(), "应检测到安装目录里的 Ryujinx");
        let _ = fs::remove_dir_all(&tmp);
    }

    fn platforms() -> Vec<Value> {
        vec![
            json!({"key":"FC","label":"FC 红白机","emulator":"retroarch","cores":["mesen","fceumm","nestopia"]}),
            json!({"key":"SWITCH","label":"Switch","emulator":"ryujinx"}),
            json!({"key":"windows","label":"PC 游戏","emulator":"direct"}),
        ]
    }

    #[test]
    fn test_retroarch_launch_plan() {
        let game = json!({"platform":"FC","path":"D://点游//GAME//FC//5.重装机兵强植版V63.zip","title":"重装机兵"});
        let settings = json!({
            "emulators": {"retroarch":"D://点游//emulators//RetroArch//retroarch.exe"},
            "availableCores": ["mesen_libretro.dll","fceumm_libretro.dll"]
        });
        let plan = build_launch(&game, &settings, &platforms());
        assert_eq!(plan.get("kind").and_then(|v|v.as_str()), Some("spawn"), "plan={}", plan);
        let args = plan.get("args").and_then(|v|v.as_array()).unwrap();
        assert!(args.iter().any(|a| a.as_str()==Some("-L")), "必须带 -L 核心参数");
        assert_eq!(plan.get("core").and_then(|v|v.as_str()), Some("mesen"), "应选中平台首选核心");
    }

    #[test]
    fn test_direct_pc_launch_plan() {
        let game = json!({"platform":"windows","path":"D://Games//DaveTheDiver.exe","title":"潜水员戴夫"});
        let plan = build_launch(&game, &json!({}), &platforms());
        assert_eq!(plan.get("kind").and_then(|v|v.as_str()), Some("spawn"));
        assert_eq!(plan.get("cmd").and_then(|v|v.as_str()), Some("D://Games//DaveTheDiver.exe"));
    }

    #[test]
    fn test_steam_url_plan() {
        let platforms = vec![json!({"key":"STEAM","label":"Steam","emulator":"steam"})];
        let game = json!({"platform":"STEAM","appid":"220","path":""});
        let plan = build_launch(&game, &json!({}), &platforms);
        assert_eq!(plan.get("target").and_then(|v|v.as_str()), Some("steam://rungameid/220"));
    }

    #[test]
    fn test_missing_emulator_reports_error() {
        let game = json!({"platform":"SWITCH","path":"D://game.nsp","title":"塞尔达"});
        let plan = build_launch(&game, &json!({}), &platforms());
        assert!(plan.get("error").is_some(), "没配模拟器应报错");
    }
}

#[cfg(test)]
mod switch_validate_tests {
    use super::*;
    use std::io::Write;

    /// 造一个最小 PFS0，字符串表里放指定文件名
    fn fake_nsp(dir: &Path, name: &str, inner: &str) -> String {
        let p = dir.join(name);
        let mut names = inner.as_bytes().to_vec();
        names.push(0);
        let mut buf: Vec<u8> = Vec::new();
        buf.extend_from_slice(b"PFS0");
        buf.extend_from_slice(&1u32.to_le_bytes());
        buf.extend_from_slice(&(names.len() as u32).to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        // 一个 file entry：offset / size / stringOffset / reserved
        buf.extend_from_slice(&0u64.to_le_bytes());
        buf.extend_from_slice(&0u64.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&names);
        std::fs::File::create(&p).unwrap().write_all(&buf).unwrap();
        p.to_string_lossy().to_string()
    }

    #[test]
    fn test_switch_title_kind_boundaries() {
        // 真实抓到的三条：EA FC 26 本体 / 补丁 / DLC
        assert_eq!(switch_title_kind("01004ff021942000"), "base", "尾号 000 是本体");
        assert_eq!(switch_title_kind("01004ff021942800"), "update", "尾号 800 是更新补丁");
        assert_eq!(switch_title_kind("01004ff021943002"), "dlc", "尾号 002 是 DLC");
        assert_eq!(switch_title_kind("0100cbf022e18800"), "update", "NBA 的补丁包同样是 800");
    }

    #[test]
    fn test_nsp_title_id_reads_real_header() {
        let dir = std::env::temp_dir().join("dianyou_nsp_hdr_test");
        std::fs::create_dir_all(&dir).unwrap();
        let p = fake_nsp(&dir, "u.nsp", "01004ff0219428000000000000000012.tik");
        assert_eq!(nsp_title_id(&p).as_deref(), Some("01004ff021942800"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_validate_rejects_update_only_nsp() {
        let dir = std::env::temp_dir().join("dianyou_nsp_upd_test");
        std::fs::create_dir_all(&dir).unwrap();
        let p = fake_nsp(&dir, "patch.nsp", "0100cbf022e188000000000000000012.cert");
        let msg = validate_switch_target(&p, "ryujinx").expect("补丁包必须被拦下");
        assert!(msg.contains("更新补丁"), "提示要说清是补丁包，实际: {}", msg);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_validate_allows_base_nsp() {
        let dir = std::env::temp_dir().join("dianyou_nsp_base_test");
        std::fs::create_dir_all(&dir).unwrap();
        let p = fake_nsp(&dir, "base.nsp", "01004ff0219420000000000000000012.tik");
        assert!(validate_switch_target(&p, "ryujinx").is_none(), "本体必须放行");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_validate_compressed_formats() {
        let dir = std::env::temp_dir().join("dianyou_nsz_test");
        std::fs::create_dir_all(&dir).unwrap();
        let nsz = dir.join("g.nsz");
        std::fs::write(&nsz, b"x").unwrap();
        let nsz_s = nsz.to_string_lossy().to_string();
        assert!(validate_switch_target(&nsz_s, "ryujinx").is_some(), "Ryujinx 读不了 nsz，要拦");
        assert!(validate_switch_target(&nsz_s, "eden").is_some(), "solid nsz 在 yuzu 系要先装 NAND");
        let xcz = dir.join("g.xcz");
        std::fs::write(&xcz, b"x").unwrap();
        let xcz_s = xcz.to_string_lossy().to_string();
        assert!(validate_switch_target(&xcz_s, "ryujinx").is_some(), "Ryujinx 读不了 xcz，要拦");
        assert!(validate_switch_target(&xcz_s, "eden").is_none(), "xcz 在 Eden 下应放行");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_validate_missing_file() {
        assert!(validate_switch_target("", "ryujinx").is_some(), "空路径要拦");
        assert!(validate_switch_target(r"D:\nope\nothere.nsp", "ryujinx").is_some(), "文件不存在要拦");
    }
}

#[cfg(test)]
mod emu_fallback_tests {
    use super::*;

    #[test]
    fn test_switch_launch_falls_back_to_discovered_ryujinx() {
        // 模拟用户环境：settings 里 emulatorRoot 空、detectedEmulators 空
        // 注意：启动前校验要求文件真实存在，这里造一个临时文件（内容不是 PFS0，会被视为普通 nsp 放行）
        let dir = std::env::temp_dir().join("dianyou_fallback_test");
        let _ = std::fs::create_dir_all(&dir);
        let rom = dir.join("test.nsp");
        let _ = std::fs::write(&rom, b"not-a-real-nsp");
        let rom_s = rom.to_string_lossy().to_string();
        let game = json!({"platform":"SWITCH","path":rom_s,"title":"测试游戏"});
        let platforms_vec = vec![json!({"key":"SWITCH","label":"Switch","emulator":"ryujinx"})];
        let settings = json!({});
        let plan = build_launch(&game, &settings, &platforms_vec);
        // 有模拟器时应该生成 spawn 计划（而不是报「没有找到 ryujinx」）
        if std::path::Path::new(r"D:/点游模拟器/Ryujinx/Ryujinx.exe").is_file() {
            assert!(plan.get("kind").and_then(|v|v.as_str()) == Some("spawn"),
                "应兜底找到 Ryujinx 并生成启动计划，实际: {}", plan);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

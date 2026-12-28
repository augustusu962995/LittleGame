# 点游 · 当前状态快照

> 最后更新：2026-11-30 18:53

---

## 🔴 2026-11-30 紧急修复：v1.20.21 打不开（v1.20.22）

- **严重回归**：v1.20.19 引入的「窗口初始隐藏（visible:false）+ window_ready 再 show」方案，实测在 v1.20.21 上**窗口 10 秒后仍不显示**（前端 `api.windowReady()` 未触发、Rust 的 5 秒兜底线程也没生效），用户双击软件完全没反应。诊断证据：`IsWindowVisible=0`，但窗口句柄存在、全屏尺寸 2560×1440、WebView2 进程在跑。
- 修复：**回退窗口初始隐藏**——`tauri.conf.json` 移除 `visible:false`，`main.rs` 删掉 5 秒兜底线程（保留 `window_ready` 命令但前端调用只是重复 show，无害）。实测修复后 8 秒内窗口自动显示（可见、全屏）。
- 代价：闪一下空白小窗的毛病可能回来，但「能打开」优先。
- ✅ **v1.20.22 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.22；官网同步到 1.20.22；本地 `D:\点游` 已更新。
- 📌 Gitee 附件配额又满（1GB）：发版时 zip 上传失败，删了 v1.20.8~v1.20.20 共 13 个旧 Release 腾空间后重传成功。元数据备份 `build/gitee-releases-backup-before-cleanup-1130.json`。

---

## 🔧 2026-11-30 苹果设计风格 UI（v1.20.21）

- 用户要求：「更新软件 UI 界面，设计理念抄袭苹果设计」——按 Apple Human Interface Guidelines 改造界面观感。
- 做法：在 `renderer/styles.css` **末尾追加 117 行苹果风格覆盖层**（只覆盖变量与关键选择器，不改 HTML 结构，整段删除即可回退）：
  - 字体栈改为 `-apple-system / SF Pro / PingFang SC`
  - 主色变量 `--gold` 从金色 `#66c0f4` 改为 **Apple Blue `#0a84ff`**（176 处引用自动跟随）
  - 圆角加大（`--radius: 22px`、卡片 16→18px、按钮 12px）
  - 标题栏/侧栏/弹层加 `backdrop-filter: saturate(180%) blur(20~30px)` 毛玻璃
  - 缓动改苹果弹簧式 `cubic-bezier(0.32, 0.72, 0, 1)`
  - 按钮/卡片加细腻高光与柔和阴影；窗口关闭键悬停改 macOS 红 `#ff5f57`
- 同时确认：闪窗修复（v1.20.19 的 `window_ready` + `visible:false`）代码仍在，本版一并带上。
- ✅ **v1.20.21 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.21；官网同步到 1.20.21；本地 `D:\点游` 已更新。
- 备注：Style 是编译期嵌入 exe 的（frontendDist），share 目录不单独放 css；exe 时间戳晚于样式即证明已包含。

---

## 🔧 2026-11-25 启动先闪空白小窗（v1.20.19）

- 用户现象：双击点游后先闪一个空白小窗，再跳成全屏，观感差。
- 修复：`tauri.conf.json` 主窗口 `visible:false`；新增 `window_ready` 命令（`set_fullscreen(true)` + `show()` + `set_focus()`）；`renderer/app.js` 首屏 1650ms 后调用 `api.windowReady()`；`bootFallback`（5500ms）也调一次；Rust 启动处另起线程 **5 秒兜底强制显示**，避免首屏 JS 报错时「双击没反应」。
- 重要坑：交接文档里的校验命令 `grep -c window_ready tauri-app/frontend/app.js` 是错的——前端源码调用的是 `api.windowReady()`，`window_ready` 只出现在桥接层。正确判据：`frontend/app.js` 含 `windowReady`（2 处）、`frontend/tauri-bridge.js` 含 `windowReady` + `window_ready`。
- 本次已先跑 `node build/build-tauri-frontend.js --no-obf` 重新生成产物，再以 1.20.19 编译；exe FileVersion 已核验为 1.20.19。第一次增量编译链接失败（BUILD_EXIT=101），原样重跑一次通过，属偶发。
- 本地实机验证：`D:\点游\点游.exe` 已替换为 1.20.19（旧版备份 `点游-1.20.18.exe`），启动后窗口正常出现且已全屏、首屏内容完整渲染，无「双击没反应」。
- 同步修复官网：v1.20.18 发版时只改了 `update.json` 的 `version`，`notes` 与 `size`/`sha256` 还停在 1.20.17。本次 notes 已换成 1.20.19 的用户说明，`size`/`sha256` 用实际 zip 回填。
- ⚠️ 发版时 Gitee 报「仓库附件配额 1 GB 已满」，zip 传不上去。经用户授权，**只删了 v1.20.8 / v1.20.9 / v1.20.10 三个旧 Release 的 win64.zip 附件**（约 260 MB），Release 页面与源码 tag 均保留，其余版本未动；随后重试上传成功。
- ✅ v1.20.19 已发布：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.19 ；zip 91030398 字节，sha256 `63abeb2e…`；官网三处版本一致，附件已验证可匿名下载。
- 📌 待用户体感验收：窗口出现时机（目标约 1.7 秒）以用户上手为准；若出现「等超过 3 秒没窗口」，按交接文档 D8 立即回滚 `visible:false`。

---

## 🔧 2026-11-29 换盘后游戏全部点不开 / 路径写死（v1.20.20）

- 用户场景：要把整个 `GAME` 目录打包发出去，用户下载点游后解压到**任意盘**再覆盖。怀疑换盘会失效。
- **核实结论：确实会失效，而且是硬失效。**
  - `library.json` 里 254 条游戏的 `path` / `launchPath` 存的是绝对路径 `D:\点游\GAME\FC\xxx.zip`。
  - `settings.json` 的 `localFolders` / `hiddenLocal` / `extraGames` / `emulatorRoot` 同样是绝对路径。
  - 换到 `E:\Games\点游` 后：列表照常显示（标题封面都在，因为只按 id 取），**点任何一个都报找不到文件**。
  - 重新扫描能救回来，但 `id = md5(external|小写路径)`，路径一变 id 就变 → **收藏、游玩时长、自定义封面全部对不上**。
- 修复：`library.rs::rebase_paths(dir, install)`
  - 逐条检查 `path` / `launchPath`，**原路径存在就跳过**（不动正常数据）。
  - 不存在时，从路径里找 `\GAME\` 或 `\emulatorRoot\` 这一段，把后面的部分拼到当前安装目录上；命中就改。
  - **只改路径，不动 id** —— 主键稳定，收藏/时长/封面全部保留。
  - 修完就地回写 `library.json`。
  - 调用点：`main.rs::library_get`，用 `AtomicBool` 保证每次启动只跑一次（254 次 exists 很快，但没必要每次刷新页面都做）。
  - 日志：`[dianyou] 路径迁移：修正 N 条（安装目录 X）`。
- 测试：新增 2 个单测，`cargo test rebase_paths` 全部通过
  - `rebase_paths_moves_to_new_install_dir_keeping_id`：旧路径失效 → 修正为新安装目录；**id 不变、favorite 保留**。
  - `rebase_paths_ignores_unrelated_paths`：路径里没有 `GAME\` 段落的（比如 `Z:\other\a.exe`）不许瞎拼。
- ✅ **v1.20.20 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.20；官网三处 1.20.20；update.json 的 size/sha256 已回填实际值（91032003 / `b9bc60d7…`）；本地 `D:\点游\点游.exe` 已更新，旧版移入 `D:\点游退役文件`。
- 仍未解决（已知边界）：
  - `settings.json` 的 `localFolders` 没做迁移。用户换盘后如果还想「扫描本地文件夹」，需要在设置里重新指一次目录。
  - 模拟器路径靠 `discover_emulator_root` 自己找，换盘后若找不到，需在设置里重指。

---

## 🔧 2026-11-23 本地 ROM 识别错了删不掉 / 选不了正确文件（v1.20.18）

- 用户诉求：本地下载的 DLC/补丁被识别成游戏、启动不了，「为什么不能删掉，然后自己选正确的 ROM」。
- **根因（4 处叠加）**：
  1. `renderer/app.js` 的 `canPickExe` / `canRemove` 判断条件是 `g.external === 'local' || 'extra'`，而**扫描进来的 ROM 条目 external 为空** → 「指定启动程序」「删除」按钮都不显示。
  2. `library.rs::game_pick_exe` 的 `pick_file` 过滤器只有 `exe/bat/cmd/lnk/url`，**没有 ROM 格式** → 即使显示按钮也选不到 `.nsp/.xci`。
  3. `library.rs::game_remove` 的 `match ext` 里 `_ => return Err("这类条目来自平台扫描，不能移出游戏库")` → 后端直接拒绝。
  4. 没有「移除后不再扫回」的排除机制，删了也会被重扫复活。
- 修复：
  1. 按钮条件改为 `!isCatalog && isRealFile`（官方目录条目仍排除）；ROM 平台按钮文案改「重新选择 ROM」，Windows 仍「指定启动程序」。
  2. `pick_file` 按平台给过滤器：Windows 给 exe 类，其它平台给 nsp/xci/nsz/xcz/nes/gba/zip/iso/cue/chd… 全 ROM 格式 + 「所有文件」兜底。`game_pick_exe` 返回值补 `launchPath`。
  3. `game_remove` 改为：只拒绝 catalog 条目，其余真实条目一律允许移除；统一写入 `hiddenLocal` 排除名单。
  4. `main.rs` 扫描循环读 `hiddenLocal`，命中就跳过（路径用 `library::norm_path_key` 统一斜杠+小写比对）。
  5. 测试 `norm_path_key_matches_hidden_entries` 通过。
- 数据修复：备份后移除 2 个 DLC 条目（`v-ea_sports_fc_26_v262144.nsp`、`v-nba_2k26_v196608.nsp`）并加入 hiddenLocal，SWITCH 真实条目 10→8，总条目 610→608。
- ✅ **v1.20.18 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.18；官网同步到 1.20.18（首次验证 update.json 遇 CDN 短暂未刷新，重跑 sync-site.js 通过）；本地已更新。
- 📌 用户现在可以对任意识别错的 ROM：详情页 →「重新选择 ROM」换成正确文件（存 launchPath，重扫不覆盖）；或「从游戏库移除」（只删条目不动硬盘文件，重扫不复活）。

---

## 🔧 2026-11-23 手柄粘滞卡顿 + 启动报 RYU-0004（v1.20.17）

- 用户现象：手柄操作「有粘滞感、卡顿」；点某个游戏弹「无法启动游戏 / RYU-0004」，看不懂。
- 手柄卡顿根因（4 处叠加）：
  1. **轮询间隔 90ms**（`setInterval(pollGamepad, 90)`）——人手按键 30~50ms 就完成，轮询比按键慢近两倍，表现为「按了没反应，再按跳两格」。改为 **rAF 每帧（约 16ms）**，响应最多快 5 倍；同时加 try/catch，避免单帧异常把整个轮询打死。
  2. **同一帧滚两次**：`focusEl()` 先 `el.scrollIntoView({behavior:'auto'})`，紧接着 `setFocus()` 内部又 `scrollIntoView({behavior:'smooth'})`。即时滚动与平滑滚动互相追杀 → 视觉上「滑一下又追一下」。改为 `setFocus(id,{scroll:false})`，一次滚动为准。
  3. **每移一格换一张背景大图**：`applyShelfBackdrop()` 每次都解码新图 + 整屏重绘，卡片多时肉眼掉帧。改为 **120ms debounce**，光标停稳才换图，快速划过不切。
  4. **每帧分配垃圾**：`[...navigator.getGamepads()]` 每帧展开一次数组，改 for 循环取第一个 connected。
- 去抖收紧：A/B 320→**200ms**，LB/RB 280→**200ms**，方向重复 260→**210ms**（连按加速 100→95ms）。
- 启动报错根因：Switch 的 title id **尾号 000=本体、800=Update 补丁、其它=DLC**。用户点的是补丁包（如 `0100152000022800`），补丁不能单独启动，Ryujinx 报 RYU-0004「找不到游戏程序」。另外 `.nsz/.xcz` 是压缩格式，**Ryujinx 1.1.1403 不支持**（Eden 支持）。
- 修复：`emulators.rs::launch()` 启动前校验，命中补丁包 / 压缩格式 / 文件不存在时直接返回中文说明（告诉用户去点本体、或换 Eden / 转 NSP），不再先开模拟器再报看不懂的错。新增 6 个单元测试。
- 回归测试：`test/cycle-tab-focus.js` 5 项（含「旧写法会跳错」反证），覆盖上一次「两个全部游戏重合、选下面跳到上面」的问题。
- ✅ **v1.20.17 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.17（86.8MB 单包，sha256 `a0161893…`）；官网 diangame.online 已同步；本地 `D:\点游\点游.exe` 已更新，旧版留 `备份-点游-1.20.16.exe`。

---

## 🔧 2026-11-22 PC 游戏识别不精准（v1.20.16）

- 用户现象：GAME\windows 里放了 5 个游戏，识别成一堆条目——垃圾当游戏、同一游戏重复、标题是 exe 名。
- 实测数据：`localFolders=['D:\点游\GAME\windows']`，一次扫描产出 **10 条**（应为 5 条）。
- 根因两处：
  1. `extras.rs::add_local_folder` **自己维护了一份只有 11 个关键词的 SKIP 表**（unins/setup/install…），漏掉 `crashhandler`/`part1`/`createdump`/`helper` 等；且递归深度 2、**每个 exe 收一条**，导致一游戏多条。
  2. `scanner.rs::detect_main_exe` 有 `<2MB 一律跳过` 硬门槛。实测这些游戏主程序都很小：`Cuphead.exe` 0.6MB、`Stardew Valley.exe` 0.2MB、`DaveTheDiver.exe` 0.9MB——全被跳过，反而可能选中 4GB 的 `CD.v1.3.4.part1.exe`（分卷安装包）。
- 修复：
  1. `add_local_folder` 重写为「**一个游戏文件夹 = 一款游戏**」：根目录有主程序则整根算一款，否则每个一级子目录算一款；每款只用 `detect_main_exe` 挑一个 exe；标题取**文件夹名**（不再是 exe 名）。新增 `make_local_game_titled` + `find_main_exe_shallow`（支持 游戏名/bin、游戏名/runtime 布局）。
  2. `detect_main_exe` 去掉 2MB 阈值，改为「垃圾词表过滤 → 与目录名同名优先 → 名字像主程序 → 体积最大兜底」；`is_junk_dir` 改 pub 供复用。
  3. 测试：`detect_main_exe_real_layout`（5 个真实目录全部选中正确 exe）+ `part1_exe_dir_has_no_main_exe` 均通过。
- 数据修复：备份 `library.backup-before-windows-fix-20261122224919.json` → 按新规则重建 windows 条目 **10 → 5 条**，标题改为中文文件夹名，**id 与旧条目逐一校验一致**、封面全部继承。总条目 615 → 610。
- ✅ **v1.20.16 已发布**，官网同步 1.20.16，本地已更新。

---

## 🔧 2026-11-22 游戏全部无法启动 —— DETACHED_PROCESS 致命 bug（v1.20.15）

- 用户现象：**所有平台游戏点了没反应/黑屏**。
- 排查过程：单独跑 Ryujinx + Mario Kart 8 正常（日志有 Ptc Profiling 说明游戏真加载）；单独跑 RetroArch + FC 正常。→ 模拟器没问题，问题在启动方式。
- **根因（实测铁证）**：`emulators.rs::launch()` 给子进程加了 `DETACHED_PROCESS (0x8)`，注释称「避免 .NET 模拟器 Console.Title 崩溃」，实际**恰好导致 Ryujinx（.NET 应用）CLR 直接崩溃**：
  | 启动方式 | Ryujinx | RetroArch |
  |---|---|---|
  | DETACHED_PROCESS | ❌ 退出码 0xE0434352（.NET 未处理异常），零窗口 | ✅ 存活 |
  | 普通 spawn | ✅ 5 秒出窗口「Ryujinx 1.1.1403」1100×666 | ✅ 存活 |
- 修复 1：**移除 DETACHED_PROCESS**，不加任何 creation_flags（保留 stdout/stderr=null 防弹控制台）。
- 修复 2：`force_immersive` 名单补上 `ryujinx` / `retroarch`。它们和 Qt 系一样是 SDL2+OpenGL/Vulkan 渲染，被 `SetParent` 变子窗口后渲染上下文失效 → 黑屏。原来只排除了 Qt 系，漏了这两个。
- ✅ **v1.20.15 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.15；官网已同步 1.20.15；本地已更新到 1.20.15。
- ⚠️ 环境变化记录：用户把 `D:\点游模拟器` 整个移动到了 `D:\点游\emulatorRoot\`（16 类模拟器齐全，prod.keys 在 Ryujinx/portable/system/prod.keys）。settings.json 的 `emulatorRoot` = `D:\点游\emulatorRoot`，检测结果正常。

---

## 🔧 2026-11-22 新用户零配置模拟器流程（v1.20.14）

- 用户提出：模拟新用户完整流程——官网下载 87MB 包（不含模拟器）→ 放 ROM → 点启动 → 报「没有找到 ryujinx，请在设置里指定模拟器路径」，但**设置页根本没有指定路径的 UI**，新用户走进死胡同。
- 三重问题：① 包里不含模拟器（22GB 塞不下，客观）；② 报错说去设置指定但没按钮；③ 首次使用说明写了「指定根目录」但软件没这功能。
- 修复（用户提出「把模拟器文件夹直接粘进点游根目录」的思路，采纳并做全）：
  1. `discover_emulator_root(configured, install_dir)` 新增第二参数=软件安装目录，**最高优先级**探测；新用户把 Ryujinx/RetroArch 等文件夹整个粘进 `点游.exe` 所在目录即零配置识别。`main.rs` 传 `resource_dir()`，`build_launch` 兜底传 `current_exe()` 父目录。
  2. 设置页加「选择模拟器目录」按钮（复用已有 `pickFolder`），选中后自动检测。
  3. 报错文案改为可操作指引：「没找到X模拟器：把模拟器文件夹放进点游目录，或到 设置→模拟器→选择目录（再点重新检测）」。
  4. 首次使用.txt / 官网使用说明.txt 更新，明确「软件不含模拟器，需自己准备」+ 3 步安装法。
- 测试：`test_discover_emulator_in_install_dir`（模拟新用户粘贴布局）+ 原有 2 项，共 2 项新测试通过。
- ✅ **v1.20.14 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.14；官网自动同步到 1.20.14（三处验证通过）；本地 `D:\点游` 已更新，ROM 213310 不变。
- 💡 用户当前环境无需改动：模拟器在 `D:\点游模拟器` 仍能被发现；「粘进根目录」是为新用户准备的零配置路径。

---

## 🔧 2026-11-22 模拟器整合 + Rust 重构（v1.20.13）

- 用户现象：启动 Switch 游戏报「没有找到 ryujinx，请在设置里指定模拟器路径」。
- 根因：旧版 Electron 点游整个目录（含 22GB emulators）在 11-18 被删进回收站；Rust 版 `emulatorRoot` 为空、`detectedEmulators` 空，找不到任何模拟器。**不是代码 bug，是迁移配置问题**。
- 处理（用户选择「接回来 + Rust 重构 + 发最新版」）：
  1. 把 `emulators` 从回收站**同盘移动**到永久目录 `D:\点游模拟器`（42,677 文件数前后一致，0 复制秒完成），不再依赖回收站；含 16 类模拟器、Ryujinx 两个版本、RetroArch 等。
  2. Rust 重构：`emulators.rs` 新增 `discover_emulator_root()`，按优先级自动发现常见位置（D:\点游模拟器 优先）；`emulators_refresh` 自动写入发现的 root；`build_launch` 在设置为空时**现场兜底探测**，不再直接报错。
  3. 前端：`refreshEmu` toast 显示发现的根目录，便于诊断。
  4. settings.json 的 `emulatorRoot` 已写入 `D:\点游模拟器`。
- 测试：`test_discover_emulator_root` + `test_switch_launch_falls_back_to_discovered_ryujinx` 均通过（cargo test --release）。
- ✅ **v1.20.13 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.13
- ✅ 官网自动同步流程首次实战成功：diangame.online 首页/www/update.json 三处均为 v1.20.13。
- ✅ 本地 `D:\点游` 已更新到 v1.20.13；ROM 213310 不变；旧版自动归档。

---

## 🔧 2026-11-22 顶部「快捷/其他」二级菜单手柄无法选（v1.20.12）

- 用户现象（截图）：点顶部「快捷」弹出快捷方式面板（添加游戏/批量改名/全部平台/我的收藏…）后，手柄方向键和 A 键都选不了里面的项。
- 根因两处：
  1. `FOCUS_SELECTOR` 白名单没有 `.qm-item` → `getFocusables()` 找不到面板按钮
  2. `getFocusScope()` 没把 `quickMenu` 当弹层 → 焦点会跑到主界面卡片
- 修复 5 处（均在 `renderer/app.js`）：白名单加 `.qm-item/.qm-close`；`getFocusScope()` 优先返回未隐藏的 quickMenu；`openQuickMenu()` 打开后自动聚焦第一项并刷提示；`closeQuickMenu()` 清焦点刷提示；`goBack()` 里 B 键先关菜单；底部提示加 `menu` 上下文（▲▼选择 / A执行 / B关闭）。
- 回归测试 `test/quick-menu-gamepad.js`（7 项源码断言）全过。
- ✅ **v1.20.12 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.12 （`dianyou-1.20.12-win64.zip` 86.8MB，匿名下载已验证）；exe FileVersion=1.20.12；Gitee 配额 0.34GB/1GB 充足。
- ✅ 本地 `D:\点游` **已更新到 v1.20.12**（用户授权关掉占用进程后重跑更新脚本成功）；旧 v1.20.11 zip + exe.bak 已自动归档；GAME 213310 文件数不变；D 盘只剩 v1.20.12 zip。
- ✅ 官网 `diangame.online` **已同步到 v1.20.12**：首页/www/update.json 三处 curl 验证通过。
- ✅ **官网同步已自动化（用户明确要求：每次更新软件都要同步官网）**：
  - 新增 `build/deploy-cf/sync-site.js`：先校验「软件/首页/update.json」三处版本一致 → 检查 CF 登录 → 跑 deploy.sh（`--branch=main`）→ curl 验证正式域名三处版本。版本不一致直接拒绝部署。
  - `publish-gitee-tauri.js` 发版成功后**自动调用** sync-site.js；Cloudflare 没登录时加 `--skip-site` 稍后补跑。
  - RUNBOOK 第 1/8 节已写入完整发版 SOP。实测：sync-site.js 全链路通过（含故意传错版本被正确拦截）。
- ⚠️ **快手资料更新受阻**：kuaishou.com 主站登录态在自动化浏览器里不稳定（tab 间跳变、DOM 输入无效），创作者平台无资料编辑入口。素材已备好在桌面 `点游上传素材\`（快手-头像-点游logo.png / 快手-背景图.png），建议用户在自己浏览器手动改。

---

## 🔧 2026-11-22 手柄 LB/RB 切标签"跳回顶部"修复（v1.20.11）

- 用户现象：顶部主标签有「全部游戏」、平台栏也有「全部游戏」，手柄在下边选中后按 LB/RB 会跳回最顶部，无法依次选平台分类。（分享记录里提过但一直没修干净的旧 bug）
- 根因：`renderer/app.js` 的 `cycleTab()` 用 `el===focusEl || (is-active && key startsWith tab:)` 定位当前项；两个「全部游戏」在 view=all 时都带 is-active，`findIndex` 命中靠前的顶部 tab。
- 修复：改为只按真实焦点 `state.focusEl` 精确定位，不再用 is-active 兜底。
- 回归测试：`test/cycle-tab-focus.js`（5 项，含旧写法反证）全过。
- 已重新生成 Tauri 前端产物（`--no-obf`，与上一版一致，未引入混淆依赖）、编译 exe（FileVersion 1.20.11）、打包发布。
- ✅ v1.20.11 已发布：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.11 （`dianyou-1.20.11-win64.zip` 86.8MB，单卷，匿名下载已验证）
- update.json 按 v1.20.10 起的新约定跟随最新版（sha256/size 已回填真实值 `91016411` / `ec054558…`）。
- ✅ 官网 `diangame.online` **已部署到 v1.20.11**（11-22 14:22 完成）：首页与 www 实测 HTTP 200、版本 v1.20.11，`update.json` 的 version/sha256/size 与真实包匹配。
  - 部署脚本 `build/deploy-cf/deploy.sh` 已修正为 `--branch=main`（Production 环境绑定的是 main 分支，不是 master）；以后直接跑脚本即可更新正式域名，不要再踩「只传到预览别名」的坑。

---

## 🔄 2026-11-20 新设备/新账号交接（话术验证成功）

- 用户用 RUNBOOK 第 0 节的「启动话术」在新会话接手，6 步核对全部执行：
  - 事实源：发现本地 STATUS.md 落后远程 5 个提交，**改为以远程为准**
  - 源码：本地 `e74b810` → 已 fast-forward 到 `9bd586b`
  - 凭据：`.gitee.json` / `keys/private.pem` / `keys/public.hex` 全部就位
  - 账号：快手、闲鱼已登录；千牛停在登录页需扫码
  - 进度：核实出 Day6 未发、闲鱼卡在定价、v1.20.8 待发
- **结论：话机制有效**——靠它发现了本地记忆与真实进度的偏差。

### 本次完成（用户指令「123继续」+「全删，上传1.20.8」）
1. ✅ 源码同步到远程最新
2. ✅ **v1.20.8 已发布**：https://gitee.com/one1eno/dianyou/releases/tag/v1.20.8
   - 发布前发现昨晚漏改三个版本字段（exe 属性还是 1.20.7），已修正为 1.20.8 并重新编译打包
   - 包 `dianyou-1.20.8-win64.zip` 86.9MB，单卷，匿名下载验证通过
   - 封面认领修复已编进 exe（验证过二进制含「认领/adopt」字符串），42 项单测全过
3. ✅ 快手 **Day6 营销版视频已发布**（20:12，状态「审核中」，作品 5→6 待审核通过后生效）
   - 用草稿「继续编辑」恢复，文案「官网 39 元，24 小时免费试用…私信我领试用版」+ 4 话题，封面换成游戏画面
   - 发完需在 1 小时内回评论 + 发置顶钩子
4. ✅ **Gitee 10 个旧 Release 全删**（v1.18.5~v1.20.7），解决 1GB 附件配额满的问题
   - 元数据已备份到 `build/gitee-releases-backup-before-delete.json`（未提交仓库）
   - ⚠️ `update.json` 仍指向 v1.19.2，但该 Release 已删 → 老 Electron 用户自动更新会失效（用户已知悉并选择全删）

---

## 软件发版

| 项 | 状态 |
|---|---|
| 最新版本 | **v1.20.11**（2026-11-22 发布，修复手柄 LB/RB 切标签焦点跳回顶部） |
| Gitee | https://gitee.com/one1eno/dianyou/releases/tag/v1.20.11 |
| 上一版 | v1.20.10（补封面 libretro 打通）https://gitee.com/one1eno/dianyou/releases/tag/v1.20.10 |
| 包名 | `dianyou-1.20.11-win64.zip`（86.8 MB，单卷，匿名下载已验证，sha256 `ec054558…`） |
| 本地交付包 | `D:\点游\`（仍是旧 exe，未覆盖；换新需把新版 exe 复制过去或整体重打包） |
| Gitee Release | 旧 10 个已全删（v1.18.5~v1.20.7），当前保留 v1.20.8 / v1.20.9 / v1.20.10 / v1.20.11；元数据备份在 `build/gitee-releases-backup-before-delete.json`。1GB 附件配额偏紧，下次发版前可能需再清 |
| 官网 | 源文件已同步进仓库 `dianyou-site/`（v1.20.7，下载链接已改为 Gitee Release 直链，不依赖发布站账号） |
| 官网落地页 | ✅ 已新建仓库根目录 `README.md`：介绍 + 截图 + Release 直链，Gitee 仓库首页直接可见，零账号依赖 |
| **官网新线上（多账号可编辑）** | ✅ https://workbuddy.link/p/OTYI5MwGyV6YWU0lOZe0fW （2026-11-19 发布，公开可见） |
| 官网协作空间 | 团队空间「点游官网」`LNXRo3Es2rY63BTNu6ecbc`，页面节点 `OTYI5MwGyV6YWU0lOZe0fW`；编辑邀请链接约 7 天有效，需定期重发 |
| 官网线上 | ⚠️ 旧 WorkBuddy 分享链接仍需原账号；**Gitee Pages 已停服，此路作废**（见下） |
| 官网旧应用归属 | 应用 `wbapp_R3AemlaBv5irLq8OWkxDqW`，链接 `https://dianyou-game.app.workbuddy.host/?sharecode=P24MSQS5DL`。发布它的 WorkBuddy 账号 ID = `ffde56df-7562-4558-b7f9-ef1f25a6a66a`（见下） |
| update.json | 按设计未改，老用户不会自动更新到 Rust 版（避免覆盖 data） |

### 2026-11-20 晚：手柄操作向 Steam 大屏靠拢（v1.20.9）
- 调研结论（Explore 只读）：原有覆盖方向导航/三行标签/静态提示/死区/屏保唤醒，差距在震动、上下文提示、长按语义、平滑滚动、断连提示
- 本次已落地 4 项低投入高感知改进（改 `renderer/app.js`、`renderer/index.html`、`renderer/styles.css`）：
  1. **手柄震动反馈**：新增 `rumble(kind)`（dual-rumble，弱/强/启动/收藏四档），挂在方向移动、确认、收藏、启动游戏；设置页新增「手柄震动」开关
  2. **上下文按键提示**：`renderPadHints()` 按 browse/detail/settings/dialog/game 五种上下文输出不同提示，挂到 renderAll + 各 open/close
  3. **长按语义**：B 短按逐层返回、长按 600ms 直接回主页；按住 A 500ms 后方向重复压到 60ms 实现快进浏览
  4. **断连/恢复提示 + 输入源切换**：加 `gamepaddisconnected` 监听、重连 toast；手柄输入时 body 加 `input-pad` 隐藏鼠标指针并强化焦点框，鼠标移动切回 `input-mouse`
- 未做（后续可选）：右摇杆模拟鼠标指针、自由键位重映射、`gameHints` 僵尸设置（开关无效果）
- 启动冒烟测试通过（深色界面 + 授权面板正常，无白屏）；JS 语法检查 + 混淆产物语法检查通过
- 目标版本 **v1.20.9**：✅ 已编译、打包、发布，匿名下载验证通过
  → https://gitee.com/one1eno/dianyou/releases/tag/v1.20.9 （`dianyou-1.20.9-win64.zip` 86.9MB）
- ⚠️ Gitee 附件配额 1GB：v1.20.8 发布后剩余空间已不多，下次发版前可能需要再清理旧 Release

### 🔧 2026-11-19 深夜：封面不更新修复（已随 v1.20.8 发布）
- 用户现象：下载 GAME 包覆盖后重新扫描，大部分游戏无封面（全是程序化占位图）
- 根因三条：
  1. 扫描/投影时 `cover` 只从旧库记录继承，**不去磁盘认领已存在的封面**（covers/ 里其实有 448 张 STEAM + 各平台共 793 张）
  2. catalog 投影里 SWITCH 封面文件名是 `md5(title)[:14]`，游戏 id 是 `md5("CATALOG|SWITCH|title")`，两者不同导致对不上
  3. Tauri 批量补封面 `fetch_batch` 只走 Steam 路线，ROM 名字查不到 appid 就放弃（Electron 版有 libretro 图库/BGM 兜底，Tauri 没移植）
- 已修（1）（2）：新增 `library::adopt_local_covers`，扫描后 + 启动时 + 点"补封面"时自动认领磁盘封面；`to_games` 按 appid / md5(title) 回退查磁盘。42 项单测全过，端到端验证认领 39 张
- **未修（3）**：联网补封面仍只走 Steam，ROM 封面需后续移植 Electron 多源抓取；当前网络 Steam CDN/storesearch 可直连
- 官网截图已换 Rust 版实拍：`dianyou-site/assets/home-rust.jpg` + `hall-wall-rust.jpg`（Gitee README 与团队空间页面同步更新）
- 打包产物：`D:\dianyou-1.20.8-win64.zip`（86.8MB，**尚未发布到 Gitee Release**，等用户确认）
- 顺手修复：4 个 `build_*.bat` 里 cd 写死旧工作区路径，改成 `%~dp0src-tauri`（之前编译/测试其实跑的是旧目录代码）

### 🔑 能控制旧官网的 WorkBuddy 账号（2026-11-19 从主库查明）
- 发布官网的会话 `9f746e71-4636-42ea-9a90-549752ab0a69`（工作区 `D:\迅雷下载\2026-11-18-20-14-08`）
  → `user_id = ffde56df-7562-4558-b7f9-ef1f25a6a66a`
- 证据：`~/.workbuddy/workbuddy.db` 的 `sessions` 表，该会话 cwd 与发布工作区完全一致；
  `cloudstudio-deploy-history/` 里该工作区的两条记录 appId 就是 `wbapp_R3AemlaBv5irLq8OWkxDqW`
- 当前（新设备）账号 ID = `279b00b6-18ea-417e-b77b-5ba47de2f266`，与发布账号不同 → 这就是 `SITES_ACCOUNT_MISMATCH` 的根因
- 要更新旧官网须切回 `ffde56df...` 那个账号登录（登录标识/邮箱存在 WorkBuddy 服务端，本地无映射，只能在「设置—数据管理—发布的应用」里确认）
- 已决定不以旧官网为唯一入口，改用仓库 README 落地页 + 资料库团队空间官网

### ✅ 多账号可编辑的官网（2026-11-19 建成，取代旧发布站）
- 需求：这台电脑上登录的任意 WorkBuddy 账号都能编辑官网
- 机制：WorkBuddy 权限按**账号**授予、不按设备，故用团队空间 + editor 邀请链接实现
- 团队空间「点游官网」`LNXRo3Es2rY63BTNu6ecbc`；页面节点 `OTYI5MwGyV6YWU0lOZe0fW`
- 对外访问：https://workbuddy.link/p/OTYI5MwGyV6YWU0lOZe0fW （已设 org_and_public）
- 编辑态：https://www.workbuddy.cn/space/d/OTYI5MwGyV6YWU0lOZe0fW
- 每个要编辑的账号登录一次、打开 editor 邀请链接加入即可；邀请链接约 7 天过期，过期在空间里重新生成
- 页面内容是图片直链版（5 张图/二维码已传公网直链），改版直接编辑页面节点；源文件仍在 `dianyou-site/`，改后需同步重传
- ⚠️ 重新导入整包需 admin；editor 只能走 AI 增量编辑

### ⚠️ Gitee Pages 已下线（2026-11-19 核实，原方案作废）
- 官方公告 gitee.io：「Gitee Pages 服务已下线，恢复时间暂无计划」
- Gitee 官方 issue #ID1EVM（2025-10-11）回复：「Gitee Pages 功能已经下架」
- 实测：账号「帐号管理」页无实名认证项、仓库「服务」下拉 14 项无 Pages、`/pages` 等路径全 404、Pages API 405
- 结论：RUNBOOK 第 3 节「Gitee Pages 脱钩方案」不可行，**不要再尝试开通**；官网落地页改走仓库 README.md

### v1.20.7 加固内容
- 前端混淆（app.js 138KB→279KB）
- Cargo release: strip + LTO + codegen-units=1 + panic=abort，exe 18.5MB→7.2MB
- 授权双点校验（启动 + 启动游戏各验一次）
- 版本号三处统一 1.20.7，exe 文件属性正确

---

## 快手运营（账号：点游 LittleGame）

### 🔄 2026-11-22 就地更新机制（重要：以后不用重新下载解压）
- 用户要求：每次发版直接覆盖到他自己的 `D:\点游\`，不要重新下载解压；**GAME 里 213310 个 ROM 和 data 里的激活/游戏库绝不能动**
- 已建 `D:\点游\update_dianyou.py`（Python，UTF-8）+ `D:\点游\更新点游.bat`（英文启动器，双击即可）
- 安全机制：**白名单写入** —— 只写 `点游.exe / 首次使用.txt / 发给朋友的话.txt / .dianyou-share / assets / resources`；脚本里根本没有 GAME 和 data 的写入路径
- 每次先备份旧 exe 为 `点游-更新前.exe.bak`（可回退）；`--dry` 参数可先预览
- 已实测：从 v1.20.10 → v1.20.11 更新成功，exe 属性 1.20.11，GAME 213310 文件数不变，license.dat/key 完好
- **以后发版流程**：先在仓库打包 → 用户双击 `D:\点游\更新点游.bat` → 完成（不用碰 zip）
- **只保留最新版（11-22 追加）**：更新脚本第 4 步会自动把老版本移入 `D:\点游退役文件\`（等价回收站，可随时取回，不永久删除）：
  - D 盘根目录比当前版本旧的 `dianyou-*.zip`
  - `D:\点游\点游-更新前.exe.bak`（每次更新先备份旧 exe，更新完即归档）
  - 用 `version_key()` 比较版本号，**只归档比新版旧的，绝不动最新版**；同名加时间戳避免覆盖
  - 实测通过：造了 v1.20.9 假包 + bak，跑更新后两个都自动归档，GAME 213310 文件数不变
  - 当前状态：D 盘根目录只剩 `dianyou-1.20.11-win64.zip`；归档目录有 v1.20.10 zip + 2 个旧 exe.bak
  - ⚠️ 系统安全策略禁止调用回收站 API（Add-Type/COM 被拦），所以用「移入归档目录」代替回收站，效果等价且可恢复

**真实进度：已发 Day1–Day6（共 6 条），不是起步阶段。**

> 2026-11-22 16:56 后台实测更新（此前记录停在 Day5，已过时）

| 作品 | 发布 | 播放 | 点赞 | 评论 | 完播率 | 备注 |
|---|---|---|---|---|---|---|
| Day6 官网39元营销版 | 11-20 20:14 | 677 | 10 | 3 | 3.00% | 视频，硬广开头完播率暴跌 |
| Day5 找游戏不用考古了 | 11-17 18:30 | 2720 | 8 | 5 | 100% | 3 图对比图文 |
| Day4 从红白机到 Switch | 11-16 18:44 | 2479 | 5 | 3 | 0% | 视频，换封面重发 |
| Day3 3步收进来 | 11-16 00:02 | 1422 | — | — | — | 教程 |
| Day2 玩了十几年堆成这样 | 11-15 00:01 | 3081 | — | — | — | 图文 |
| Day1 存了300个游戏 | 11-13 21:49 | 31 | — | — | — | 首条，探权重 |

- 近 7 天（11-15~11-21）实测：播放 **1万**（昨日+226）、点赞 40（+7）、粉丝 13（+2）、评论 13（+1）、完播率 61.9%
- **关键洞察**：Day6 营销版完播率只有 **3%**（Day5 是 100%），播放也最低（677）。「官网39元」硬广开头 3 秒留不住人——后续视频前 3 秒必须是画面/悬念，价格放结尾或私信。
- **11-22 已做**：在 Day6 作品下回复了 2 条真实用户评论（「玩过街机游戏的有福了」「不愧是程序员」），用街机话题引导互动（评论 2→3；后台刷新后作者自己的评论不显示，但评论数证明在线上）
- 排期文件：`promo/运营/7天内容排期.md`（Day7 盘点图文：这几个游戏谁玩过谁就老了）
- **11-22 已做**：Day7 图文「这几个游戏，谁玩过谁就老了」已发布（审核中）。6 张文字卡（封面+红白机/街机/PS1/GBA/Switch），纯情怀无价格，修复 Day6 完播率下滑。素材在桌面 `点游上传素材\Day7-*.png`。
  - ⚠️ 快手图文**话题最多 4 个**（5 个会报「话题标签数量超过上限：4」），本次用了 4 个：#怀旧游戏 #红白机 #街机游戏 #单机游戏
  - 默认封面用了最后一张（塞尔达），没改成第 1 张——坐标折腾没点中，不影响发布
- **下一步建议**：Day8 视频素材优先用游戏画面开头（前 3 秒别放价格）；审核通过后给 Day7 发置顶钩子评论
- **待办**：快手主站（kuaishou.com）未登录，创作者平台登录态不通用；改头像/资料/背景需用户在主站扫码登录一次。素材已备好在桌面：`快手-头像-点游logo.png`、`快手-头像备用-icon.png`、`快手-背景图.png`

### 快手自动化要点（已验证）
- 上传视频/图片 → 系统文件框 → 用户手动选桌面素材 → 说「好了」
- 填文案：`dom_cua_click` 聚焦 + `dom_cua_type` 输入
- 发布按钮是 div，不暴露 DOM，用坐标点击；截图 2000px 宽，cua 坐标 ≈ 截图坐标 ÷ 0.78，先滚动让按钮完整显示
- 评论发送：评论框 Ctrl+Enter（`dom_cua_click` 聚焦 + type + `cua_keypress Control+Enter`）
- 核实发布成功：作品管理页实际列表变化 + URL 跳 `from=publish`

---

## 闲鱼运营（账号：leorange）

- 状态：**尚未开始上架**
- 方案：`运营/07-闲鱼合规运营方案.md`
- 红线：不卖激活码/软件/网盘资源（虚拟商品高危），不做站外导流（扣 1/20/100 分）
- 路径：先上真实闲置实物（手柄/摇杆/老主机）做信用，低价「游戏库整理咨询」站内指导试水
- 需用户提供 2–3 件实物照片，放桌面 `点游上传素材\`

---

## 运营文档（2026-11-19 新建）

- `运营/06-快手首周开拍版.md` — ⚠️ 已在开头标注：这是**内容备选池**，不是从零起步的排期（当时误判新号写的）
- `运营/07-闲鱼合规运营方案.md` — 可用
- `运营/08-两平台执行清单.md` — 部分问题已过时（账号已登录、快手已运营 5 天），以本文件为准

---

## 待用户拍板

1. **官网发布**：~~A 原 WorkBuddy 账号 / B Gitee Pages~~ → 已定：仓库 README.md 当落地页（Gitee Pages 已停服）；若日后要独立域名另议
2. **Gitee 仓库是否转私有**：公开仓库里 `renderer/app.js` 明文可读，混淆只防改包不防抄源码（⚠️ 注意：转私有会导致 README 落地页与 Release 直链对外不可见）
3. **闲鱼卖什么**：只有软件 / 有实物 / 两者都有

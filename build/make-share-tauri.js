'use strict';

/**
 * 生成 Rust(Tauri) 版的免安装分享包：build/share/点游-Tauri/
 *
 *   node build/make-share-tauri.js [版本号]
 *
 * 与 Electron 版 make-share.js 的区别：
 * - 程序只有一个 exe（前端已经编译进二进制），不再需要 resources/app 那一堆文件
 * - data/ 只带官方目录 + 目录封面的缩略图，绝不带个人游戏库 / 设置 / 截图
 * - 缩略图在这里现生成（Python + Pillow），因为发布包里没有 covers_thumb 的话
 *   首屏 297 个目录条目会全部退化成程序化封面
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RELEASE = 'D:/点游';                       // 正在运行的正式版数据（含最新目录与封面）
const OUT = path.join(__dirname, 'share', '点游-Tauri');
const EXE = path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe');
const MARK = '.dianyou-share-tauri';
const version = (process.argv[2] || require(path.join(ROOT, 'package.json')).version).trim();

function die(msg) { console.error('✖ ' + msg); process.exit(1); }
function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }

if (!fs.existsSync(EXE)) die('找不到 release 版 exe，先跑 tauri-app/build_release.bat：' + EXE);

function copyTree(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(src)) copyTree(path.join(src, name), path.join(dest, name));
    return;
  }
  let done = false;
  for (let i = 0; i < 5 && !done; i += 1) {
    try { fs.copyFileSync(src, dest); done = true; }
    catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); }
  }
  if (!done) throw new Error('复制失败：' + src);
}

if (fs.existsSync(OUT) && fs.existsSync(path.join(OUT, MARK))) {
  fs.rmSync(OUT, { recursive: true, force: true });
}
fs.mkdirSync(OUT, { recursive: true });

// 1. 程序
copyTree(EXE, path.join(OUT, '点游-Tauri.exe'));
const resSrc = path.join(ROOT, 'tauri-app', 'src-tauri', 'resources');
if (fs.existsSync(resSrc)) copyTree(resSrc, path.join(OUT, 'resources'));
const applist = path.join(ROOT, 'assets', 'steam-applist.json.gz');
if (fs.existsSync(applist)) {
  fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
  copyTree(applist, path.join(OUT, 'assets', 'steam-applist.json.gz'));
}

// 2. data：官方目录 + 只有目录真正引用到的封面
const dataDir = path.join(OUT, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const catalogSrc = path.join(RELEASE, 'data', 'catalog.json');
if (!fs.existsSync(catalogSrc)) die('找不到官方目录：' + catalogSrc);
fs.copyFileSync(catalogSrc, path.join(dataDir, 'catalog.json'));

const catalog = JSON.parse(fs.readFileSync(catalogSrc, 'utf8'));
let coverBytes = 0;
let coverFiles = 0;
for (const item of [...(catalog.steam || []), ...(catalog.switch || [])]) {
  const rel = String(item.cover || '').replace(/\\/g, '/');
  if (!rel) continue;
  const src = path.join(RELEASE, 'data', 'covers', rel);
  if (!fs.existsSync(src)) { console.warn('  ⚠ 目录引用了不存在的封面：' + rel); continue; }
  const dest = path.join(dataDir, 'covers', rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  coverBytes += fs.statSync(dest).size;
  coverFiles += 1;
}

// 3. 缩略图（首屏只加载这个，几十 KB → 几 KB）
const thumbPy = `
import io, os, sys
from PIL import Image
src_root, dst_root, maxw = sys.argv[1], sys.argv[2], int(sys.argv[3])
n = 0
for cur, dirs, files in os.walk(src_root):
    for name in sorted(files):
        if not name.lower().endswith(('.jpg', '.jpeg', '.png', '.webp')): continue
        src = os.path.join(cur, name)
        rel = os.path.relpath(src, src_root)
        dst = os.path.join(dst_root, os.path.splitext(rel)[0] + '.jpg')
        try:
            im = Image.open(src)
            im = im.convert('RGB')
            w, h = im.size
            if w > maxw:
                im = im.resize((maxw, max(1, round(h * maxw / w))), Image.LANCZOS)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            im.save(dst, 'JPEG', quality=78, optimize=True)
            n += 1
        except Exception as e:
            print('  跳过 %s: %s' % (rel, e))
print('缩略图 %d 张' % n)
`;
const thumbDir = path.join(dataDir, 'covers_thumb');
execFileSync('python', ['-c', thumbPy, path.join(dataDir, 'covers'), thumbDir, '300'], {
  stdio: 'inherit', cwd: ROOT
});

// 4. 干净设置：清空个人路径，首次启动是窗口模式
const settings = {
  version: 1,
  gameRoots: [],
  emulatorRoot: '',
  emulators: {},
  detectedEmulators: {},
  availableCores: [],
  platformEmulator: {},
  platformCore: {},
  platformArgs: {},
  accent: '#66c0f4',
  backdropBlur: true,
  startFullscreen: false,
  soundEnabled: true,
  extraGames: [],
  localFolders: [],
  hiddenLocal: [],
  importSteam: true,
  launchMode: 'embed',
  sources: {},
  customLibrary: [],
  livingRoom: false,
  gamepadDeadzone: 0.55,
  metadataAuto: true,
  catalogEnabled: true,
  gamepadNav: true,
  gameHints: true,
  libraryLayout: 'hall'
};
fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8');

// 5. 说明
fs.writeFileSync(path.join(OUT, MARK), 'dianyou tauri share build', 'utf8');

fs.writeFileSync(path.join(OUT, '首次使用.txt'), `点游 LittleGame v${version}（Rust 重构版 · 免安装）

【第一步】解压到一个普通目录（例如 D:\\点游-Tauri），双击「点游-Tauri.exe」。
          不要只把 exe 拖出来，resources / assets / data 必须和 exe 放在同一层。

【第一次打开看到什么】
· 首页是「官方游戏目录」里的 ${(catalog.steam || []).length} 款 PC 与 ${(catalog.switch || []).length} 款 Switch 条目，
  只有名称、资料和官方封面，不含任何游戏文件。点 PC 条目会打开 Steam 官方商店页。
· 想玩自己的游戏，按下面两步添加。

【添加游戏】
1. 把游戏按平台分好文件夹，例如：
     D:\\我的游戏\\FC\\xxx.nes
     D:\\我的游戏\\GBA\\xxx.gba
     D:\\我的游戏\\PS1\\xxx.cue
2. 打开 设置 → 游戏库 → 添加游戏目录，选中 D:\\我的游戏，然后点「重新扫描」。

【添加电脑游戏（不用整理目录）】
· 设置里点「添加本地游戏文件夹」，选一个游戏目录，程序会自动找出真正的启动程序。
· 识别错了：进游戏详情页 →「指定启动程序」手动选；不想要的 →「移出游戏库」。

【设置模拟器】
· 设置 → 模拟器 → 指定模拟器根目录（例如 RetroArch 所在文件夹），程序会自动识别。

【手柄与按键】
· 界面里：Y 回主页面、A 确认、B 返回、LB/RB 切标签、Start 设置。
· 游戏中：整个手柄交给模拟器；按 Alt + Q 返回点游。

【注意】
· 本分享包不含任何游戏 ROM、BIOS 或存档，请使用你自己的文件。
· Windows 提示「未知发布者」时，点「更多信息 → 仍要运行」。
· 所有数据都在 data\\ 里，整个文件夹可以搬走；不要单独删除 data。
· 与 Electron 版（点游.exe）数据格式相同，可以把旧版的 data 目录整个搬过来。
`, 'utf8');

fs.writeFileSync(path.join(OUT, '发给朋友的话.txt'), `点游 LittleGame（免安装游戏前端 · Rust 版）
解压后双击「点游-Tauri.exe」就能打开，不用安装。
第一次打开只有官方游戏目录，自己的游戏这样加：
设置 → 游戏库 → 添加游戏目录，选你放 ROM 的文件夹，再点「重新扫描」。
Windows 要是提示「未知发布者」，点「更多信息 → 仍要运行」。
`, 'utf8');

let bytes = 0;
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else bytes += fs.statSync(p).size;
  }
};
walk(OUT);
console.log(`分享目录：${OUT}`);
console.log(`  目录条目 ${(catalog.steam || []).length} PC + ${(catalog.switch || []).length} Switch`);
console.log(`  封面 ${coverFiles} 张 / ${mb(coverBytes)}`);
console.log(`  合计 ${mb(bytes)}`);

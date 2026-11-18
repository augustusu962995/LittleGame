'use strict';

/**
 * 生成 Rust 版的免安装分享包：build/share/点游/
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
// 官方目录数据取仓库内 data/（受 git 管理、最稳妥）；D:/点游 正式版目录在部分机器上不存在。
const RELEASE = ROOT;
// 现成的封面缩略图：优先从正式版目录复用（这些机器通常没装 Pillow，无法现生成）。
// 旧路径 D:/新建文件夹/点游-Tauri 已被清理，改指向现行正式版 D:/点游。
const THUMB_SOURCE = 'D:/点游/data/covers_thumb';
const OUT = path.join(__dirname, 'share', '点游');
const EXE = path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe');
const MARK = '.dianyou-share';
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
copyTree(EXE, path.join(OUT, '点游.exe'));
const resSrc = path.join(ROOT, 'tauri-app', 'src-tauri', 'resources');
if (fs.existsSync(resSrc)) copyTree(resSrc, path.join(OUT, 'resources'));
const applist = path.join(ROOT, 'assets', 'steam-applist.json.gz');
if (fs.existsSync(applist)) {
  fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
  copyTree(applist, path.join(OUT, 'assets', 'steam-applist.json.gz'));
}

// 1.5 GAME/ 按平台建好空文件夹：用户下载后直接把 ROM 丢进对应目录，
//     再到「设置 → 游戏库 → 添加游戏目录」选中这个 GAME 文件夹扫描即可。
//     只建扫描器真正识别的本地目录；Steam/EPIC 等是平台账号，不是本地文件夹。
const GAME_DIRS = ['3DS','DC','FC','GBA','JIEJI','MD','Naomi','PS1','PS2','PS3',
                   'PSP','Saturn','SFC','SWITCH','WIIU','windows'];
const gameRoot = path.join(OUT, 'GAME');
for (const d of GAME_DIRS) fs.mkdirSync(path.join(gameRoot, d), { recursive: true });
console.log(`  已建 GAME/ 空目录 ${GAME_DIRS.length} 个（放 ROM 用）`);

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
// 优先复用现成的缩略图（无需 Pillow）；只复制官方目录引用到的那些
const liveThumb = THUMB_SOURCE;
let reused = 0;
let missingThumb = 0;
for (const item of [...(catalog.steam || []), ...(catalog.switch || [])]) {
  const rel = String(item.cover || '').replace(/\\/g, '/');
  if (!rel) continue;
  const stem = rel.replace(/\.[^.]+$/, '') + '.jpg';
  const src = path.join(liveThumb, stem);
  if (!fs.existsSync(src)) { missingThumb += 1; continue; }
  const dest = path.join(thumbDir, stem);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  reused += 1;
}
console.log(`  复用现成缩略图 ${reused} 张，缺失 ${missingThumb} 张`);
// 兜底：若一张都没复用成功（全新环境没有现成缩略图），才调用 Python 现生成
if (reused === 0 && coverFiles > 0) {
  execFileSync('python', ['-c', thumbPy, path.join(dataDir, 'covers'), thumbDir, '300'], {
    stdio: 'inherit', cwd: ROOT
  });
}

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
fs.writeFileSync(path.join(OUT, MARK), 'dianyou share build', 'utf8');

fs.writeFileSync(path.join(OUT, '首次使用.txt'), `点游 LittleGame v${version}（免安装）

【第一步】解压到一个普通目录（例如 D:\\点游），双击「点游.exe」。
          不要只把 exe 拖出来，resources / assets / data 必须和 exe 放在同一层。

【第一次打开看到什么】
· 首页是「官方游戏目录」里的 ${(catalog.steam || []).length} 款 PC 与 ${(catalog.switch || []).length} 款 Switch 条目，
  只有名称、资料和官方封面，不含任何游戏文件。点 PC 条目会打开 Steam 官方商店页。
· 想玩自己的游戏，按下面两步添加。

【添加游戏】最省事的办法（已帮你建好目录）
1. 本包里有一个 GAME 文件夹，里面按平台分好了空目录：
     GAME\\FC\\      放红白机 .nes / .zip
     GAME\\GBA\\     放 GBA .gba / .zip
     GAME\\JIEJI\\   放街机 .zip
     GAME\\SWITCH\\  放 .nsp / .xci
     GAME\\PS1\\     放 .cue / .chd / .iso   ……以此类推
   把你的 ROM 直接丢进对应平台的文件夹即可（不用自己建目录）。
2. 回到点游，点顶部「重新扫描」（或首页的「重新扫描游戏」）——
   新放进去的游戏会自动识别，列表和平台分类数量会立刻更新，不用重启。
   · 包里的 GAME 目录是默认扫描位置，不用手动添加就能识别。
   · 只有 ROM 文件名规则的平台才认，放错目录不会识别。
   · 想用别处的文件（例如 D:\\我的游戏），到 设置 → 游戏库 → 添加游戏目录 选中它即可。

【添加电脑游戏（不用整理目录）】
· 设置里点「添加本地游戏文件夹」，选一个游戏目录，程序会自动找出真正的启动程序。
· 识别错了：进游戏详情页 →「指定启动程序」手动选；不想要的 →「移出游戏库」。

【设置模拟器】
· 设置 → 模拟器 → 指定模拟器根目录（例如 RetroArch 所在文件夹），程序会自动识别。

【手柄与按键】
· 界面里：十字键/左摇杆移动光标、A 确认、B 返回、Y 回主页面、Start 设置。
· LB/RB：在三行标签之间循环——顶部「首页/全部游戏/最近/收藏」、平台分类
  （全部平台/Switch 等）、大厅里的「本地游戏/收藏/最近启动」；按一下即时切换到该项。
· 游戏中：整个手柄交给模拟器；按 Alt + Q 返回点游。

【海报漫游（屏保）】
· 在大厅静止 60 秒，会自动全屏轮播游戏海报；优先放你已经下载的游戏封面。
· 动一下鼠标、按任意键或手柄任意键，立刻回到大厅。

【注意】
· 本分享包不含任何游戏 ROM、BIOS 或存档，请使用你自己的文件。
· Windows 提示「未知发布者」时，点「更多信息 → 仍要运行」。
· 所有数据都在 data\\ 里，整个文件夹可以搬走；不要单独删除 data。
· 与旧版数据格式相同，可以把旧版的 data 目录整个搬过来。
`, 'utf8');

fs.writeFileSync(path.join(OUT, '发给朋友的话.txt'), `点游 LittleGame（免安装游戏前端）
解压到一个文件夹，双击「点游.exe」就能打开，不用安装。
注意：exe 要和 GAME、data、resources 保持同一层，别只把 exe 拖出来。

第一次打开只有官方游戏目录（PC + Switch 的名称和封面，不含游戏文件）。
想玩自己的游戏，两步搞定：
1. 把 ROM 丢进包里现成的 GAME 文件夹，例如：
     GAME\\FC\\xxx.nes      GAME\\GBA\\xxx.gba
     GAME\\JIEJI\\xxx.zip（街机）   GAME\\SWITCH\\xxx.nsp
   （文件夹已经按平台分好了，不用自己建；用不上的空着就行）
2. 回到点游点「重新扫描」，新游戏会自动识别，列表和分类数量立刻更新。

手柄：十字键移动、A 确认、B 返回、Y 回主页、LB/RB 三行标签一键切换、Start 设置。
Windows 提示「未知发布者」时，点「更多信息 → 仍要运行」。
下载/使用有问题发邮件到 whywsmzj@qq.com。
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

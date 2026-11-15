'use strict';

/**
 * 生成可发给别人的免安装分享包：
 * - 程序文件原样复制
 * - data 只保留官方目录与目录封面，去掉个人游戏库、设置、截图、缓存
 * - 写入干净的 settings.json 与首次使用说明
 */

const fs = require('fs');
const path = require('path');

const RELEASE = 'D:/点游';
const OUT = path.join(__dirname, 'share', '点游');
const MARK = '.dianyou-share';

if (fs.existsSync(OUT) && fs.existsSync(path.join(OUT, MARK))) {
  fs.rmSync(OUT, { recursive: true, force: true });
}
fs.mkdirSync(OUT, { recursive: true });

// 自己遍历复制：fs.cpSync 在部分环境下覆盖已有文件会报 EPERM/未知错误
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
    catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); }
  }
  if (!done) throw new Error('复制失败：' + src);
}

// 1. 程序文件（跳过数据目录与用户自己的游戏/模拟器）
//    D://点游 现在也可能装着 emulators / GAME（几十 GB），绝不能进发布包
const SKIP_DIRS = new Set(['data', 'emulators', 'GAME', 'games', 'roms', 'rom']);
const SKIP_FILES = /^(shot-.*\.png|_.*\.tmp)$/i;
for (const name of fs.readdirSync(RELEASE)) {
  if (SKIP_DIRS.has(name) || SKIP_FILES.test(name)) continue;
  const src = path.join(RELEASE, name);
  const dst = path.join(OUT, name);
  copyTree(src, dst);
}

// 2. data：只带官方目录与它的封面
const dataDir = path.join(OUT, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.copyFileSync(path.join(RELEASE, 'data', 'catalog.json'), path.join(dataDir, 'catalog.json'));
for (const p of ['STEAM', 'SWITCH']) {
  const from = path.join(RELEASE, 'data', 'covers', p);
  if (!fs.existsSync(from)) continue;
  copyTree(from, path.join(dataDir, 'covers', p));
}

// 3. 干净设置：清空个人路径，首次启动是窗口模式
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
  accent: '#e8c37a',
  backdropBlur: true,
  startFullscreen: false,
  windowBounds: null,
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

// 4. 说明
fs.writeFileSync(path.join(OUT, MARK), 'dianyou share build', 'utf8');

fs.writeFileSync(path.join(OUT, '首次使用.txt'), `点游 LittleGame  分享版

【第一步】解压到一个普通目录（例如 D:\\点游），双击 点游.exe。
          不要只把 exe 拖出来，resources 和 data 必须和 exe 放在一起。

【第一次打开看到什么】
· 首页是空的，只有「官方游戏目录」里的 260 款 PC 与 97 款 Switch 条目。
  这些只是名称、资料和官方封面，不含任何游戏文件，点了会提示获取方式。
· 想玩自己的游戏，按下面两步添加。

【添加游戏】
1. 把你的游戏按平台分好文件夹，例如：
     D:\\我的游戏\\FC\\xxx.nes
     D:\\我的游戏\\GBA\\xxx.gba
     D:\\我的游戏\\PS1\\xxx.cue
2. 打开 设置 → 游戏库 → 添加游戏目录，选中 D:\\我的游戏，然后点「重新扫描」。

【添加电脑游戏（不用整理目录）】
· 首页 / 设置里点「添加本地游戏文件夹」，选一个游戏目录即可，程序会自动
  找出真正的启动程序（.exe），安装器、运行库、说明文件不会被当成游戏。
· 一个游戏目录只算一款；如果选的是合集目录（里面还有多个游戏文件夹），
  会一款一款识别；里面是 FC / Switch 之类平台目录时，每个 ROM 算一款。
· 识别错了：进游戏详情页 →「指定启动程序」手动选；不想要的条目 →
  「移出游戏库」，重新扫描也不会再出现。

【设置模拟器】
· 设置 → 模拟器 → 指定模拟器根目录（例如 RetroArch 所在文件夹），程序会自动识别。
· RetroArch 需要 cores 文件夹里有对应核心；PS1 默认用 RetroArch 的 swanstation 核心。
· 识别不到时，可以在同一页手动填某个模拟器的 exe 路径。

【手柄与按键】
· 界面里：Y 回主页面、A 确认、B 返回、LB/RB 切标签、Start 设置。
· 游戏中：整个手柄交给模拟器；按 Alt + Q 返回点游。
· 游戏顶部条有「主页 / 重开 / 金手指 / 按键」；点「按键」看完整键盘与手柄教程。

【注意】
· 本分享包不含任何游戏 ROM、BIOS 或存档，请使用你自己的文件。
· Windows 提示「未知发布者」时，点「更多信息 → 仍要运行」。
· 所有数据都在 data\\ 里，整个文件夹可以搬走；不要单独删除 data。
`, 'utf8');

fs.writeFileSync(path.join(OUT, '发给朋友的话.txt'), `点游 LittleGame（免安装游戏前端）
解压后双击「点游.exe」就能打开，不用安装。
第一次打开只有官方游戏目录，自己的游戏这样加：
设置 → 游戏库 → 添加游戏目录，选你放 ROM 的文件夹，再点「重新扫描」。
模拟器在 设置 → 模拟器 里指定根目录即可。
Windows 要是提示「未知发布者」，点「更多信息 → 仍要运行」。
`, 'utf8');

console.log('分享目录已生成：' + OUT);
let bytes = 0;
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else bytes += fs.statSync(p).size;
  }
};
walk(OUT);
console.log('大小：' + (bytes / 1024 / 1024).toFixed(1) + ' MB');

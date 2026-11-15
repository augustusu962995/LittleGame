'use strict';

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'share', '点游');
const dataDir = path.join(OUT, 'data');

if (!fs.existsSync(OUT)) {
  throw new Error('分享目录不存在，请先复制发行版：' + OUT);
}

// 1. 清掉个人数据、截图、缓存，只留官方目录与目录封面
for (const name of fs.readdirSync(dataDir)) {
  if (name === 'catalog.json' || name === 'covers') continue;
  fs.rmSync(path.join(dataDir, name), { recursive: true, force: true });
}
const coversDir = path.join(dataDir, 'covers');
if (fs.existsSync(coversDir)) {
  for (const name of fs.readdirSync(coversDir)) {
    if (name === 'STEAM' || name === 'SWITCH') continue;
    fs.rmSync(path.join(coversDir, name), { recursive: true, force: true });
  }
}

// 2. 干净设置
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

// 3. 首次使用说明
fs.writeFileSync(path.join(OUT, '首次使用.txt'), `点游 LittleGame  分享版

【第一步】解压到一个普通目录（例如 D:\\点游），双击 点游.exe。
          不要只把 exe 拖出来，resources 和 data 必须和 exe 放在一起。

【账号与试用】
· 首次启动需注册一个邮箱账号，注册后自动获得 24 小时免费试用，无需付款。
· 试用结束会锁定，付款后把软件里显示的「机器码」和付款截图发到
  whywsmzj@qq.com，收到激活码粘贴进软件即可永久解锁。

【第一次打开看到什么】
· 首页只有「官方游戏目录」里的 260 款 PC 与 97 款 Switch 条目。
  这些只是名称、资料和官方封面，不含任何游戏文件，点了会提示获取方式。
· 想玩自己的游戏，按下面两步添加。

【添加游戏】
1. 把游戏按平台分好文件夹，例如：
     D:\\我的游戏\\FC\\xxx.nes
     D:\\我的游戏\\GBA\\xxx.gba
     D:\\我的游戏\\PS1\\xxx.cue
2. 打开 设置 → 游戏库 → 添加游戏目录，选中 D:\\我的游戏，再点「重新扫描」。
· 只想加某个文件夹里的游戏：首页快捷入口「添加本地游戏」→ 选文件夹即可，
  游戏会出现在大厅第一个分类「本地游戏」里。

【设置模拟器】
· 设置 → 模拟器 → 指定模拟器根目录（例如 RetroArch 所在文件夹），程序会自动识别。
· RetroArch 需要 cores 里有对应核心；PS1 默认用 RetroArch 的 swanstation。
· 识别不到时，可以在同一页手动填某个模拟器的 exe 路径。

【手柄与按键】
· 界面里：Y 回主页面、A 确认、B 返回、LB/RB 切标签、Start 设置。
· 游戏中：整个手柄交给模拟器；按 Alt + Q 返回点游。
· 游戏顶部条有「主页 / 重开 / 金手指 / 按键」；点「按键」看完整键盘与手柄教程。

【启动体验】
· 点「开始游戏」后先显示整屏启动页，模拟器窗口不会弹出来；
  等画面接进客户端后自动切到游戏，全程看不到模拟器自己的窗口。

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
首次打开要注册邮箱账号，有 24 小时免费试用；付款后发机器码到 whywsmzj@qq.com 换激活码。
`, 'utf8');

fs.writeFileSync(path.join(OUT, '.dianyou-share'), 'dianyou share build', 'utf8');

// 4. 统计
let bytes = 0;
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else bytes += fs.statSync(p).size;
  }
};
walk(OUT);
console.log('分享目录已整理：' + OUT);
console.log('大小：' + (bytes / 1024 / 1024).toFixed(1) + ' MB');
console.log('data 剩余：' + fs.readdirSync(dataDir).join(', '));

'use strict';

/**
 * 把当前项目打包成便携版：D:\点游\点游.exe
 * 直接复用 Electron 运行时，不依赖网络与安装器。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const TARGET = process.argv[2] || 'D:\\点游';
const APP_NAME = '点游';
const PKG = require(path.join(ROOT, 'package.json'));

function rmIfExists(p) {
  if (!fs.existsSync(p)) return;
  const st = fs.lstatSync(p);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(p)) rmIfExists(path.join(p, name));
    fs.rmdirSync(p);
  } else {
    fs.unlinkSync(p);
  }
}

function copyDir(src, dest, skip = () => false) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (skip(from, ent.name)) continue;
    if (ent.isDirectory()) copyDir(from, to, skip);
    else if (ent.isFile()) fs.copyFileSync(from, to);
  }
}

function main() {
  if (!fs.existsSync(path.join(DIST, 'electron.exe'))) {
    throw new Error('未找到 Electron 运行时，请先 npm install');
  }

  console.log('▶ 目标目录：' + TARGET);
  fs.mkdirSync(TARGET, { recursive: true });

  // 1. 复制运行时（跳过默认示例应用）
  console.log('▶ 复制 Electron 运行时…');
  copyDir(DIST, TARGET, (from, name) => name === 'default_app.asar' || from.endsWith('resources\\default_app.asar'));

  // 2. 复制应用代码
  console.log('▶ 写入应用代码…');
  const appDir = path.join(TARGET, 'resources', 'app');
  rmIfExists(appDir);
  fs.mkdirSync(appDir, { recursive: true });
  copyDir(path.join(ROOT, 'main'), path.join(appDir, 'main'));
  copyDir(path.join(ROOT, 'renderer'), path.join(appDir, 'renderer'));
  // assets：Steam 名称索引（1.8MB gzip），PC 游戏按名字找封面靠它，离线可用
  if (fs.existsSync(path.join(ROOT, 'assets'))) {
    copyDir(path.join(ROOT, 'assets'), path.join(appDir, 'assets'));
  }
  fs.mkdirSync(path.join(appDir, 'build'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'build', 'icon.ico'), path.join(appDir, 'build', 'icon.ico'));
  fs.copyFileSync(path.join(ROOT, 'build', 'icon.png'), path.join(appDir, 'build', 'icon.png'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(appDir, 'package.json'));

  // 运行时依赖：koffi 原生窗口接管；bytenode 字节码加载；pinyin-pro 搜索用拼音索引
  for (const rel of ['koffi', '@koromix', 'bytenode', 'pinyin-pro', 'tweetnacl']) {
    const src = path.join(ROOT, 'node_modules', rel);
    if (fs.existsSync(src)) copyDir(src, path.join(appDir, 'node_modules', rel));
  }

  // 3. 重命名主程序
  console.log('▶ 生成主程序…');
  const srcExe = path.join(TARGET, 'electron.exe');
  const outExe = path.join(TARGET, `${APP_NAME}.exe`);
  fs.copyFileSync(srcExe, outExe);
  let removed = false;
  for (let i = 0; i < 8 && !removed; i++) {
    try { fs.unlinkSync(srcExe); removed = true; }
    catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700); }
  }
  if (!removed) console.warn('! 未能删除 electron.exe（不影响运行，可手动删除）');

  // 4. 写入图标与版本信息
  try {
    const ResEdit = require('resedit');
    const data = fs.readFileSync(outExe);
    const exeFile = ResEdit.NtExecutable.from(data, { ignoreCert: true });
    const res = ResEdit.NtExecutableResource.from(exeFile);

    const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(ROOT, 'build', 'icon.ico')));
    const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
    const iconData = iconFile.icons.map((i) => i.data);
    if (groups.length) {
      for (const g of groups) {
        ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
          res.entries, g.id, g.lang || 1033, iconData
        );
      }
      console.log(`▶ 已替换 ${groups.length} 组图标`);
    } else {
      ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, iconData);
      console.log('▶ 已新增图标组');
    }

    const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
    if (vis.length) {
      const vi = vis[0];
      vi.setStringValues({ lang: 1033, codepage: 1200 }, {
        ProductName: `${APP_NAME} LittleGame`,
        FileDescription: `${APP_NAME} LittleGame - 一站式游戏前端`,
        CompanyName: APP_NAME,
        LegalCopyright: 'MIT',
        OriginalFilename: `${APP_NAME}.exe`,
        InternalName: 'LittleGame'
      });
      vi.setFileVersion(`${PKG.version}.0`);
      vi.setProductVersion(`${PKG.version}.0`);
      vi.outputToResourceEntries(res.entries);
    }
    res.outputResource(exeFile);
    // 直接覆写 180MB+ 的 exe 偶发 UNKNOWN 错误（Windows 文件锁 / 杀软扫描）：
    // 先写临时文件，再带重试地覆盖回去，避免图标与版本信息丢失。
    const tmpExe = outExe + '.new';
    fs.writeFileSync(tmpExe, Buffer.from(exeFile.generate()));
    let written = false;
    for (let i = 0; i < 5 && !written; i++) {
      try { fs.copyFileSync(tmpExe, outExe); written = true; }
      catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200); }
    }
    fs.rmSync(tmpExe, { force: true });
    if (!written) throw new Error('无法写回 点游.exe');
    console.log('▶ 已写入图标与版本信息');
  } catch (err) {
    console.warn('! 图标写入失败（不影响运行）：' + err.message);
  }

  // 4.5 字节码加密：main/*.js 编译成 .jsc 并删除明文（preload.js 与 loader 除外）
  console.log('▶ 编译核心模块为 V8 字节码…');
  const loaderSrc = `'use strict';
const bytenode = require('bytenode');
require('./main/main.jsc');
`;
  fs.writeFileSync(path.join(appDir, 'loader.js'), loaderSrc, 'utf8');
  const res = execFileSync(
    path.join(TARGET, '点游.exe'),
    [path.join(__dirname, 'compile-bytecode.js'), appDir],
    { env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }), encoding: 'utf8', timeout: 120000 }
  );
  console.log(res.trim());
  // 入口改为 loader.js
  const pkgPath = path.join(appDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.main = 'loader.js';
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');
  console.log('▶ 已启用字节码入口 loader.js');

  // 4.6 完整性清单：对 resources/app 下每个文件算 sha256，用私钥签名。
  //     运行时由 main/guard.js 验签 + 逐文件比对，改任何一行都会被发现。
  console.log('▶ 生成完整性签名清单…');
  const manifestFiles = {};
  (function walk(dir, base) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      const rel = base ? base + '/' + ent.name : ent.name;
      if (ent.isDirectory()) walk(abs, rel);
      else manifestFiles[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    }
  })(appDir, '');
  const manifestPayload = Buffer.from(JSON.stringify({
    v: 1, at: new Date().toISOString(), files: manifestFiles
  }), 'utf8');
  // 开源版：私钥仅用于商业版历史完整性清单，缺省时跳过，不影响免费版打包
  const privPath = path.join(ROOT, 'keys', 'private.pem');
  if (fs.existsSync(privPath)) {
    const privKey = crypto.createPrivateKey(fs.readFileSync(privPath));
    const manifestSig = crypto.sign(null, manifestPayload, privKey);
    fs.writeFileSync(path.join(TARGET, 'resources', 'integrity.json'), JSON.stringify({
      p: manifestPayload.toString('base64'),
      s: manifestSig.toString('base64')
    }), 'utf8');
    console.log(`  ${Object.keys(manifestFiles).length} 个文件已签名`);
  } else {
    console.log(`  开源版打包：跳过 integrity.json 签名（${Object.keys(manifestFiles).length} 个文件）`);
  }

  // 5. 清理不必要的运行时文件
  for (const f of ['resources/default_app.asar']) {
    rmIfExists(path.join(TARGET, f));
  }

  // 6. 说明文件
  const readme = `点游 LittleGame  v1.18.2
========================================

一站式游戏前端：把模拟器游戏与 PC 游戏收进一个界面，选中即玩。

【免费开源 · 自愿赞助】
· 点游完全免费开源，无需注册账号、无需激活码、无试用期限、无功能限制。
· 不赞助也能使用全部功能；如果觉得点游好用，欢迎在官网「赞助」区随意支持：
  https://diangame.online/#sponsor

【快速开始】
1. 双击「点游.exe」启动即可使用。
2. 首次启动会自动扫描 设置 → 游戏库 中指定的游戏目录。
3. 首页为三列面板：左边「继续游玩」大封面、中间「游戏库统计 + 最近加入 8 张封面」、
   右边「快捷入口」；下方是四张快速开始横卡 + 推荐封面墙。点平台进列表，选游戏回车即玩。

【封面】
· 游戏封面统一缓存在 data\\covers\\，首页、列表与详情页都会常驻显示。
· 少数没匹配上的游戏显示「平台配色 + 标题」海报，不是坏图；
  设置 → 游戏库 → 补封面 可继续从网络补。
· 想手动换封面：游戏详情页 → 更换封面。

【首页与侧栏】
· 首页顶部是 HOME 标题条：右侧圆形按钮依次为重新扫描、全屏、音效、收藏、设置，
  旁边显示时间与状态；背景带细网格与紫色光晕。
· 左卡显示上次玩过或推荐的游戏（竖版封面、平台/体积/游玩次数、继续游玩/详情/换一个）。
· 中卡显示游戏总数、平台数与收藏数，下面 8 张「最近加入」封面，点开可看详情。
· 右卡 5 条快捷入口：添加游戏、全部平台、我的收藏、补齐封面、启动与显示。
· 底部四张横卡：继续游玩 / 我的收藏 / 全部平台 / 随便逛逛，右侧「我要推荐」换一批。
· 左侧栏按「主机世代」分成 8 项，全部是中文名 + 数量，不再是一屏英文缩写：
    全部平台、全部游戏、PC 游戏、Switch、
    任天堂怀旧（FC / SFC / GBA / 3DS / WiiU）、
    索尼怀旧（PS1 / PS2 / PS3 / PSP）、
    世嘉怀旧（MD / DC / Saturn / Naomi）、街机。
  具体是哪个平台仍写在每张卡片的名字下面（如 FC、SFC、GBA）。

【游戏大厅（v1.11 新版）】
点顶部「全部游戏」进入游戏大厅，版式与旧的封面墙不同：
· 顶部是标题条：左边是页面标题、游戏数量与当前平台，右边是排序（名称 / 最近 / 时长）、
  「网格」视图切换与「换一个」按钮。
· 下面是分类标签条：全部游戏、收藏、最近启动，再按主机世代列出中文分类
  （PC 游戏、Switch、任天堂怀旧、索尼怀旧、世嘉怀旧、街机），都带数量角标。
· 中间是主视觉：左边一张竖版海报，右边是平台标签、游戏名、类型 / 开发商 / 年份 /
  游玩时长、简介，以及「开始游戏 / 游戏详情 / 收藏」按钮；背景是这款游戏封面的
  模糊氛围色，随焦点切换。底部有一条四格规格条（平台 / 类型 / 年份 / 已玩时长）。
· 底部是横排卡片，可用鼠标横向滚动，也可用手柄 LT / RT 或右摇杆翻页；
  光标移到哪张卡，上面的主视觉就跟着换成那款游戏。
· 每个分类里，本机已有（能直接开玩）的游戏排在「目录 / 未安装」条目前面。
· 卡片改成「标题压在封面里」：封面底部有渐变遮罩，标题与平台 / 年份显示在封面内，
  底部一条平台色细边；不再是图下另起一行标题，和常见前端明显区分开。
· 点右上角「网格」可随时切回整屏封面墙，切换结果会记住；
  横排只显示前 48 个，点「查看全部」直接展开整面墙。

【平台连接 · 统一游戏库（v1.9 新增）】
设置 → 连接，可看到 Steam、Epic Games、GOG、EA / Origin、Battle.net、
Ubisoft Connect 六张卡片，外加「自定义清单」。每张卡片可单独开关。
· 已安装游戏：程序只读取本机的安装清单与常见游戏目录（ACF / VDF、Epic
  .item 清单、各平台安装目录等），不登录账号、不读取账号密码、不改平台文件。
· 未安装游戏（两种来源）：
    1) Steam：在卡片里填你自己的官方 API Key 与 SteamID64，点「保存并同步」，
       程序调用 Steam 官方 GetOwnedGames 接口读取你已拥有的游戏，结果缓存本机；
    2) 其他平台 / 主机 / 想玩清单：点「下载清单模板」得到 CSV，按
       title,platform,source,path,installed,appid,year,developer,genre,description
       填好后用「导入 CSV / JSON 清单」导入，未安装游戏也会进入统一库。
· 模拟器游戏、PC 游戏、平台游戏、主机清单条目共用一个库与一套封面墙，
  不用为每个平台单独配置或切换软件。未安装的游戏启动时会提示先到对应
  客户端下载，不会误报错误。
· 扫描在后台独立线程进行并落盘缓存，启动与按 F10 都不会卡顿。

【官方游戏目录（v1.10 新增）】
设置 → 连接 最上方的「官方游戏目录」卡片，可一键扩充 PC 与 Switch 的游戏数量：
· PC 条目来自 Steam 官方公开商店接口（热门 / 新品 / 特惠 / 免费开玩 / 即将推出），
  封面取 Steam 官方 CDN 竖版图；Switch 目录是内置的公开作品资料，
  带发行年份、开发商与类型，能在官方商店找到同名作品的也会补官方封面。
· 这些条目都标为「未安装」，卡片左下角有「目录」角标，只含名称、资料与封面，
  不含任何游戏文件。点 PC 条目会打开该游戏的 Steam 官方商店页；
  点 Switch 条目会提示把游戏文件放进对应平台目录后重新扫描。
· 点「刷新官方目录与封面」可更新列表并补齐官方封面；卡片开关可随时把这些条目
  移出统一库，本机已有游戏不受影响。目录数据存在 data\\catalog.json，
  封面在 data\\covers\\；断网时仍有离线目录可用，不会清空游戏库。

【客厅 / 电视全屏模式（v1.9 新增）】
· 按 F10 或点首页右上角圆形按钮，也可在 设置 → 外观 → 启用客厅模式 打开。
· 开启后自动全屏、界面元素放大、隐藏底部状态栏、焦点环加粗，
  三列主卡片与推荐封面墙仍完整显示，适合远距离看电视 / 用手柄操作。
· 手柄完整映射：十字键 / 左摇杆移动，A 确认、B 返回、Start 设置、
  LB / RB 切标签、LT / RT 翻页、右摇杆滚动、按下左摇杆聚焦搜索框、
  按下右摇杆收藏，长按方向键会加速连发；摇杆死区可在设置里调。
· 游戏中所有按键（含 F10 / F11）交给模拟器，避免误触；Esc / Alt+Q 返回。

【游戏资料自动补全（v1.9 新增）】
· 启动后后台为少量游戏补简介、发行年份、开发商、类型与官方竖版封面，
  来源为 Steam 官方公开接口；结果缓存在 data\\metadata\\，失败 7 天不重试。
· 详情页新增「资料」区，可点「刷新资料」重新获取，或点「编辑资料」
  手动填写简介 / 年份 / 开发商 / 类型，自定义游戏也能有完整展示信息。
· 可在 设置 → 外观 关闭自动补全；网络慢或断网都不影响启动游戏。

【创建桌面快捷方式】
在「点游」文件夹里右键「点游.exe」→ 发送到 → 桌面快捷方式。

【游戏在客户端内启动】
· 默认「嵌入客户端」：选中游戏后，模拟器窗口会被接进点游，画面直接显示在
  客户端里，顶部保留一条返回栏，不再弹出独立的模拟器窗口。
· 游戏中按 Alt + Q、按 Esc 或点顶部「返回游戏库」，即可退出游戏回到点游。
· 批量改名与联网海报（v1.18.2）：
  - 新增「批量改名」：一个弹层列出全部游戏，每行一个输入框，可以直接改完所有名字；
    支持按游戏名 / 平台 / 拼音筛选，只看没封面的，右上角实时显示「已改几个」。
    入口：设置 → 游戏库 → 批量改名 / 配海报，或首页快捷列表。
  - 保存后可选「自动联网搜海报」：只给这次改过名、且还没有封面的游戏找图，不覆盖已有封面。
  - 海报来源扩充：主机游戏用 libretro 图库；本地 PC 游戏（exe / Epic / GOG 等）
    会按游戏名去 Steam 商店搜索，搜不到再查 Bangumi。中文名也能搜。
  - 匹配做了相似度门槛：宁可没有封面，也不会贴一张不相干的图。
· 添加游戏程序（v1.18.1）：
  - 设置 → 游戏库 新增「添加游戏程序（.exe）」：直接点选 exe / 快捷方式，一次可选多个，
    每个文件算一款游戏，不用再先建文件夹。
  - 首页快捷列表里也有「添加游戏程序」入口。
  - 名字默认取文件名（去掉扩展名和「快捷方式」字样），进游戏库后可以重命名、联网找封面。
· 汉化与搜索（v1.18.0）：
  - 自动汉化：扫描到英文名的游戏会换成中文（只在词典有把握时才改，原名保留）。
    设置 → 游戏库 有开关，还有「一键汉化现有游戏」按钮，会告诉你改了几个、还剩几个没匹配。
  - 搜索支持中英文和拼音：搜「魂斗罗」「hundouluo」「hdl」「contra」都能命中同一个游戏。
  - 游戏名改成中文后，排序和封面抓取不受影响；手动改过的名字（重命名）不会被汉化覆盖。
· 列表分级（v1.18.0）：
  - 排序依次是：本机已有 → 目录里带平台的（装模拟器就能玩）→ 其余。
  - 没本地文件的卡片会缩小、压灰，带「未就绪」角标；目录可玩的带「可玩」角标。
· 重命名与联网封面（v1.17.6）：
  - 详情页新增「重命名」：改完名字，会自动按新名字去图库找一次封面。
  - 详情页新增「联网找封面」：手动触发一次，不受后台冷却和本次会话上限限制。
  - 图库按英文原名匹配，中文名容易找不到；改成官方英文名（例如
    Pokemon - Emerald Version (USA, Europe)）命中率最高。
  - 重命名不会动游戏文件，只改显示名；删除、启动、路径都不受影响。
· 手柄全流程（v1.17.5）：
  - 设置面板里手柄能用了：焦点可以落到每个开关和下拉框上，A 键切换，
    ← → 直接改下拉项（不再弹出需要鼠标点的系统菜单）。
  - 游戏中长按 Back 约 1.5 秒重开当前游戏。
  - 删除等确认弹窗打开时，焦点默认停在「取消」，误按 A 不会执行危险操作。
  - 快捷键说明里补齐手柄条目。
· 更新下载修复（v1.17.4）：
  - 断点续传：网络中断后再点下载，会从断开的地方接着下，不用从头再来。
  - 连不上更新地址时 8 秒内给出提示，不再一直卡在「检查中…」。
  - 下载超过 30 秒没有新数据会自动停止并提示，不会永远停在某个百分比。
· 在线更新（v1.17.3）：
  - 设置 → 关于 新增「检查更新」：读到新版会列出更新说明，点一下就能下载到「下载」文件夹。
  - 关于页的版本号改为读程序真实版本（之前写死成 v1.16.2，一直没跟着变）。
  - 更新清单是一份小 JSON：填 url 就是客户端内直接下载，只填 page 会开浏览器打开网盘页；
    两个都空时只提示有新版本，不给下载按钮，不会出现点了没反应的按钮。
· 手柄返回（v1.17.2）：
  - 新增「同时按住 LT + RT 约一秒回主页面」，纯手柄 / 客厅模式不用再摸键盘。
  - 只读手柄状态，不拦截模拟器按键；可在 设置 → 外观 → 手柄返回 关掉。
· 本地游戏修复（v1.17.1）：
  - 修复自己添加的 PC 游戏点开黑屏：这类游戏（Unity / Unreal）被接进客户端后
    画面无法呈现，只有声音。现在自动改成「沉浸全屏」，画面正常，Alt + Q 返回。
  - 说明文件补上 PC 游戏的启动说明。
· 授权加固（v1.17.0）：
  - 发布时对程序目录下每个文件做 sha256 并用私钥签名，程序启动后逐文件比对；
    改过任何一个文件（包括字节码）都会进入锁定状态，并提示重新下载安装包。
  - 已激活状态不再依赖内存里的开关，每次校验都重新验签激活码；改标志位无效。
  - 禁止用同名 .js 文件顶掉编译后的模块；禁用 F12 / Ctrl+Shift+I 等开发者工具入口。
  - 拒绝 --inspect、--remote-debugging-port 等调试启动参数。
  - 试用期记录多存一份到公共目录，只清用户缓存重置不了试用。
  - 后台随机抽检程序文件，运行中被替换也会被发现。
· 界面按钮重做（v1.16.6）：
  - 顶部导航改成胶囊分段控件：玻璃底槽 + 金色金属药丸 + 图标，选中项带高光与投影。
  - 首页右上角圆形按钮改成玻璃质感：极细描边、顶部高光、悬停金环并轻微上浮。
  - 时钟与「就绪」状态条重做分隔线和呼吸灯，设置分页与主按钮同步同款金色质感。
  - 修复标题栏齿轮图标点开设置后面板空白的问题（点击事件对象被当成了标签名）。
· 添加的游戏可以删除了（v1.16.5）：
  - 详情页新增「删除这个游戏」，卡片右上角也有删除按钮（鼠标移上去才出现）。
  - 删除前会弹二次确认，显示游戏名和启动程序路径，默认焦点在「取消」，回车不会误删。
  - 确认框里可勾选「重新扫描这个文件夹时，也不要再加回来」，不勾则只删本次条目。
  - 设置 → 游戏库 新增「已添加的游戏文件夹」列表，显示每个文件夹带进来多少款，
    点右侧 × 可整组移除，同样会二次确认。
  - 以上删除只清理游戏库条目，磁盘上的游戏文件不会被动。
· 本地游戏只识别「启动程序」，不再把文件夹里每个文件都加进来（v1.16.4）：
  - 选一个游戏目录 → 自动挑出真正的主程序（按名字相似度、位置深度、文件体积打分），
    unins000.exe、setup.exe、UnityCrashHandler64.exe、vcredist 之类一律跳过。
  - 一个游戏目录只会生成一条记录；合集目录（里面还有多个游戏文件夹）才逐款展开。
  - 平台 ROM 目录（FC / Switch / PS1…）依然每个 ROM 算一款；.cue 的伴生 .bin 不重复计数。
  - 游戏详情页新增「指定启动程序」：识别错了可以手动选，选完重新扫描也不会被覆盖。
· 账号与授权加固（v1.16.3）：
  - 主进程统一拦截所有功能接口，未激活时哪怕直接调接口也会被拒绝，不只是遮罩挡鼠标。
  - 注册必须邮箱 + 密码；改密码无法重复注册，重装后用原邮箱 + 密码可继续使用。
  - 试用起点与最后使用时间同时写在本机 6 处和注册表 3 处，取最早起点 + 最晚使用时间，
    删除 data、删配置文件、把系统时间调回去都无法重置或延长试用。
  - 复核授权状态失败时按「锁定」处理，不静默放行。
  - 激活码用 Ed25519 签名，公钥内置、私钥不随软件发布，无法自行伪造。
· 修复首页快捷入口「添加本地游戏」点了没反应（v1.16.2）：函数原本定义在
  事件绑定函数内部，顶层 handleHomeAction 访问不到；现改为顶层函数，
  首页与设置页共用，添加后自动跳到「本地游戏」分类并显示结果。
· 本地游戏标题自动去掉 .nsp / .exe 等扩展名（v1.16.2）。
· 启动游戏彻底看不到模拟器窗口（v1.16.1 强化）：点「开始游戏」后整屏显示
  启动页；模拟器自己的窗口一冒出来就立刻被隐藏，直到画面接进客户端才撤掉
  启动页，所以从点击到进游戏全程没有「模拟器窗口弹一下」的过程。
· 账号与授权（v1.16 新增）：首次启动需要注册邮箱账号，注册后自动获得 24 小时
  免费试用；试用结束未激活会锁定功能，输入激活码即可永久解锁。
· 激活流程：软件里复制「机器码」→ 微信/支付宝付款 → 把机器码和付款截图发到
  whywsmzj@qq.com → 收到激活码 → 在软件「激活」界面粘贴激活。
· 本地游戏（v1.16 新增）：首页快捷入口新增「添加本地游戏」，手动选择任意
  文件夹即可把里面的游戏加入游戏库，分类标签第一个就是「本地游戏」。
  从 v1.16.4 起只识别启动程序：一个游戏目录只算一款，安装器/运行库/说明文件
  不会混进游戏列表；详情页可「指定启动程序」手动纠正，不想要的条目可以
  「删除这个游戏」（v1.16.5，带二次确认，磁盘文件不动）。
· 启动游戏时不再露出模拟器自己的窗口（v1.15 新增）：点「开始游戏」后会先显示一张
  启动页（游戏名 + 进度动画），等模拟器窗口接入客户端后才切到游戏画面，
  所以看不到「模拟器窗口闪一下再被吸进来」的过程。
· 顶部条现在有：返回游戏库、主页、重开、金手指、独立窗口。
  「主页」会退出游戏直接回首页；「重开」用同一款游戏重新启动（改了金手指用它生效）。
· 接管完成后会把输入焦点交给模拟器窗口，并在 0.7 秒后再确认一次，
  避免 RetroArch 这类「失焦即暂停」的模拟器把按键吞掉。
· 若某个模拟器黑屏 / 无声 / 鼠标错位，点右上角「独立窗口」一键还原成普通
  窗口（游戏继续运行，不会中断）。
· 设置 → 外观 → 游戏启动方式 可改默认：
    嵌入客户端（推荐）   画面在点游窗口内，RetroArch、DuckStation 等效果最好
    沉浸覆盖（兼容模式） 游戏无边框铺满点游窗口所在区域，点游暂时隐藏
    独立窗口（原样）     不接管，模拟器以自己的独立窗口运行
· Steam 游戏由 Steam 客户端启动、快捷方式导入的游戏由系统启动，这两类无法
  接管窗口，仍以独立窗口运行；其余模拟器与直接启动的 PC 游戏都可接管。
· Qt 系模拟器（DuckStation / PCSX2 / PPSSPP / RPCS3）的画面由 Qt 自己管理，
  硬嵌进客户端会只剩黑屏，程序会自动改用「沉浸模式」全屏运行，按 Alt + Q 返回。
· 模拟器自己弹出的错误框（缺 BIOS、游戏文件打不开等）会自动提到最前，
  不会再出现「画面黑着、其实后面藏着一个错误框」的情况。
· 用 Windows 原生窗口接管实现，只调整窗口的父子关系与边框，
  不修改、不替换任何模拟器文件。

【金手指（v1.12 新增）】
· 游戏运行时点顶部条「金手指」打开面板。程序会按游戏名在 RetroArch 的 cheats
  目录里找同名 .cht（例如 cheats/Nestopia/038 三只小猪.cht），面板顶部可切换文件。
· 勾选需要开的条目 → 点「保存并重开」。程序会先退出模拟器，再把勾选结果写成
  cheats\\<当前核心>\\<ROM 名>.cht，然后重新启动游戏，加载时自动生效。
· 原来的 .cht 不会被修改；面板里的「打开金手指目录」可以直接查看或补充文件。
· 目前支持 RetroArch 系模拟器；DuckStation / PCSX2 等暂不支持这个面板。

【游戏中按键提示（v1.11 新增）】
· 游戏画面接入成功后，屏幕下方会浮出一条提示：当前游戏名、
  「手柄与键盘已交给模拟器」、Alt + Q 退出、F11 全屏、Start 模拟器菜单。
· 提示常驻在屏幕右下角，不抢焦点、不挡操作；退出游戏时自动隐藏。
· 点游戏顶部条「按键」，或首页右上角的「?」，可以打开完整的键盘 / 手柄教程，
  里面列了界面与游戏中的全部按键，还有一张手柄示意图。
· 可在 设置 → 外观 → 游戏中显示按键提示 关闭常驻提示。
· 游戏运行期间，点游不再响应手柄的 A / B / Start，按键全部归模拟器，
  不会出现「按 A 又启动一个游戏」或「弹出设置把游戏暂停」的情况。
· 想用手柄退出：同时按住 LT + RT 约一秒，直接回主页面。
  这样设计是为了不和游戏里的 L2 / R2 撞车——单按任一扳机不会触发。
  可在 设置 → 外观 → 手柄返回 关掉。
· 手柄全流程（v1.17.5 补齐）：
    界面：十字键 / 左摇杆移动焦点，A 确认、B 返回、Y 回主页、Start 设置，
          LB / RB 切标签，LT / RT 翻页。
    设置里：焦点能落到开关和下拉框上；A 切换开关 / 切换选项，
          ← → 直接改下拉框的值，不用弹出系统菜单。
    游戏中：LT + RT 退到主页面；长按 Back 约 1.5 秒重开当前游戏。
    弹窗：确认框打开时焦点默认停在「取消」，A 不会误删。

【启动游戏报错怎么办】
· 若某个模拟器启动失败：设置 → 外观 → 游戏启动方式 改成「独立窗口」再试；
  也可直接双击该模拟器的 exe，确认它自身是否缺少运行库或固件。
· 模拟器启动后立即退出时，点游会直接提示「模拟器启动失败」并返回游戏库，
  不会再让「游戏中」舞台空等。

【按键 / 手柄】
↑↓←→ 或 十字键/左摇杆   在整屏任意位置移动焦点
      （顶部标签页、左侧平台栏、首页三列卡片里的按钮与封面、横卡、游戏卡片、
       平台条、设置项都能走到）
Enter 或 A             确认：启动游戏 / 进入平台 / 切换标签
Alt + Q                游戏中退出游戏并返回点游
Esc 或 B               返回上一层
F 收藏   I 详情   / 搜索   F10 客厅模式   F11 全屏   Start 打开设置
手柄：Y 随时返回主页面，LB / RB 切标签，LT / RT 翻页，右摇杆滚动，
      L3 聚焦搜索框，R3 收藏，长按方向键加速；死区可在设置调整。
游戏中：手柄与键盘整体交给模拟器，点游不再抢按键（v1.11 修复）。
      若某个模拟器仍读不到手柄，到 设置 → 外观 → 手柄 关闭「手柄导航」，
      让系统把手柄完全交给模拟器；需要界面操作时再打开即可。

【目录结构】
data\\library.json        游戏库（扫描结果、游玩时长、收藏）
data\\settings.json       设置（游戏目录、模拟器路径、平台连接、客厅模式）
data\\sources-status.json 平台扫描缓存（后台 Worker 生成，30 分钟有效）
data\\catalog.json        官方游戏目录缓存（PC / Switch 未安装条目）
data\\covers\\            封面缓存
data\\metadata\\          游戏资料缓存（简介 / 年份 / 开发商 / 类型）
<游戏目录>\\<平台名>\\     游戏文件（路径可在设置里修改，无需搬动）

【导入端游】
· Steam：设置 → 游戏库 → 导入 Steam 库，程序只读取 steamapps 里的清单，不修改 Steam；
  导入后游戏用 steam:// 协议启动，封面取 Steam 官方竖版图。
· 想一次接入六大平台、把未安装游戏也纳入统一库，请改用 设置 → 连接（见上文）。
· 其他平台（Epic、GOG、独立游戏）：用「从快捷方式导入」，多选桌面/开始菜单里的游戏快捷方式即可。

【添加游戏】
把 ROM 放到 设置 → 游戏库 中指定的游戏目录下的 <平台> 子目录，
例如 FC、SFC、GBA、PS1、PS2、PSP、SWITCH、JIEJI …
然后点首页右上角「重新扫描」即可，也可在设置里添加更多游戏目录。

【自己的 PC 游戏（v1.17.1）】
· 首页快捷入口「添加本地游戏」选一个文件夹即可：程序只认真正的启动程序，
  安装包、说明文件、运行库不会被当成游戏。
· 点开 PC 游戏时，客户端先隐藏自己，游戏以「沉浸全屏」运行——这类游戏（Unity /
  虚幻引擎做的）接进客户端窗口会只剩黑屏，所以不再嵌入。按 Alt + Q 返回点游。
· 个别游戏仍然黑屏，多半是它自己要求独占全屏：先进游戏设置改成「窗口化」再试；
  或在 设置 → 外观 → 启动模式 里选「独立窗口」。

【模拟器】
在 设置 → 模拟器 里指定模拟器根目录，程序会自动识别：
RetroArch 及核心、DuckStation、PCSX2、PPSSPP、RPCS3、
Cemu、Ryujinx、Azahar、Citra、yuzu 等。
也可以单独为某个模拟器指定 exe 路径与启动参数。
· PS1 默认用 RetroArch（swanstation 核心）。部分机器上 DuckStation 打不开 .cue
  （报「文件不存在」）会表现为黑屏；想用 DuckStation 可在设置里切换，它会以沉浸模式运行。

【Switch 游戏卡顿（v1.14 新增）】
设置 → 模拟器 →「Switch 游戏性能（Ryujinx）」，一张卡片对应一台 Ryujinx。
· 三个档位：
    流畅优先   原生分辨率渲染，帧数最高，画面略软（推荐配置一般的机器）
    均衡       2 倍分辨率，画面清晰，主流显卡够用
    高清优先   3 倍分辨率，最清晰，对显卡要求最高
· 三个档位都会顺手关掉 Ryujinx 的「逐条写文件日志」「Guest 调用日志」「Stub 日志」
  和多余的控制台窗口——这几项玩久了会周期性卡一下，关掉不影响游戏。
· 第一次修改前会把原配置备份成 Config.json.dianyou.bak，点「恢复原配置」即可还原；
  手柄、按键、存档、图形后端这些一概不改。
· 改完要重新启动游戏（顶部条「重开」）才生效。
· 另外几件已经做掉的事：
    嵌入游戏时只改一次窗口尺寸，不再连续触发交换链重建；
    游戏进程优先级提到 Above Normal，避免被客户端和系统抢走 CPU；
    游戏刚启动时的卡顿多数是首次编译着色器，第二次启动会明显变顺。

【发给其他人 / 分享版】
· 点游是免安装的：把整个文件夹打包发给对方，解压后双击 点游.exe 即可。
· 分享版不带任何游戏 ROM、BIOS 和你的个人游戏库；对方第一次打开只有
  「官方游戏目录」里的条目，需要自己添加游戏目录与模拟器路径。
· 如果 Windows 弹出「未知发布者 / SmartScreen」，点「更多信息 → 仍要运行」。
· 文件较大（约 300MB），建议用阿里云盘 / 夸克 / 百度网盘分享链接，
  微信直接发可能超出大小限制。

【说明】
- 点游是免安装的独立游戏前端，游戏与模拟器均使用你本机已有的文件。
- 平台连接只读取本机的安装清单与你在设置里填写的官方接口信息，
  不修改任何平台文件；游戏库、设置与封面都保存在本文件夹的 data\\ 内。
- 封面可从 libretro 图库与 Steam 官方 CDN 后台补齐，
  网络慢或断网不影响游玩；没封面的游戏会用「平台配色 + 标题」
  自动生成海报，不会留空。
- 整个文件夹可以随时搬走或备份，不需要安装或写注册表。
- 为了让 RetroArch 以普通窗口嵌入，点游会在 RetroArch 目录生成一份
  retroarch.dianyou.cfg（每次启动重建）；原来的 retroarch.cfg 不会被修改。
`;
  fs.writeFileSync(path.join(TARGET, '使用说明.txt'), readme, 'utf8');

  const refreshBat = [
    '@echo off',
    'echo 正在刷新图标缓存...',
    'del /f /q "%LocalAppData%\\Microsoft\\Windows\\Explorer\\iconcache*.db" >nul 2>&1',
    'del /f /q "%LocalAppData%\\Microsoft\\Windows\\Explorer\\thumbcache*.db" >nul 2>&1',
    'ie4uinit.exe -show >nul 2>&1',
    'echo 完成。若仍显示旧图标，请运行「重启资源管理器.bat」或注销后重新登录。',
    'pause'
  ].join('\r\n');
  const iconv = require('iconv-lite');
  fs.writeFileSync(path.join(TARGET, '刷新图标缓存.bat'), iconv.encode(refreshBat, 'cp936'));

  const restartBat = [
    '@echo off',
    'echo 正在重启资源管理器...',
    'taskkill /f /im explorer.exe >nul 2>&1',
    'timeout /t 2 /nobreak >nul',
    'start explorer.exe',
    'echo 完成。',
    'pause'
  ].join('\r\n');
  fs.writeFileSync(path.join(TARGET, '重启资源管理器.bat'), iconv.encode(restartBat, 'cp936'));

  console.log('✔ 完成：' + outExe);
}

main();

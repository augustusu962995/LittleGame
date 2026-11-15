'use strict';
/**
 * 本地游戏扫描自检：构造几种真实目录结构，检查「一个游戏只加一条、且指向主程序」。
 * 运行：node build/test-scan-local.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { scanLocalFolder } = require('../main/scanner');

const ROOT = path.join(os.tmpdir(), 'dy-scan-test');
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });

function touch(p, size = 4096) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(size));
}

// 1. 普通 PC 游戏目录：主程序 + 安装器 + 崩溃上报 + 资源目录
const g1 = path.join(ROOT, 'Hollow Knight');
touch(path.join(g1, 'hollow_knight.exe'), 4 * 1024 * 1024);
touch(path.join(g1, 'unins000.exe'), 900 * 1024);
touch(path.join(g1, 'UnityCrashHandler64.exe'), 700 * 1024);
touch(path.join(g1, 'hollow_knight_Data', 'resources.assets'), 2048);
touch(path.join(g1, 'readme.txt'), 100);
touch(path.join(g1, 'cover.png'), 800);

// 2. UE 结构：主程序在 Binaries/Win64 里，另外有一堆组件
const g2 = path.join(ROOT, 'Silksong');
touch(path.join(g2, 'Binaries', 'Win64', 'Silksong-Win64-Shipping.exe'), 6 * 1024 * 1024);
touch(path.join(g2, 'Engine', 'Binaries', 'Win64', 'CrashReportClient.exe'), 900 * 1024);
touch(path.join(g2, 'Engine', 'Extras', 'Redist', 'en-us', 'UE4PrereqSetup_x64.exe'), 1024 * 1024);

// 3. 多程序目录：一款游戏 + 一个配置工具（顶层两个 exe，但差距明显）
const g3 = path.join(ROOT, 'Stardew Valley');
touch(path.join(g3, 'Stardew Valley.exe'), 5 * 1024 * 1024);
touch(path.join(g3, 'StardewModdingAPI.exe'), 400 * 1024);

// 4. 合集目录：里面 3 个游戏文件夹
const g4 = path.join(ROOT, '我的PC游戏');
touch(path.join(g4, 'Elden Ring', 'eldenring.exe'), 8 * 1024 * 1024);
touch(path.join(g4, 'Elden Ring', 'start_protected_game.exe'), 3 * 1024 * 1024);
touch(path.join(g4, 'Hades', 'Hades.exe'), 4 * 1024 * 1024);
touch(path.join(g4, 'Terraria', 'Terraria.exe'), 3 * 1024 * 1024);
touch(path.join(g4, 'Terraria', 'TerrariaServer.exe'), 900 * 1024);

// 5. 平台 ROM 目录：FC 下 3 个 rom + 一个说明
const g5 = path.join(ROOT, 'FC');
touch(path.join(g5, '超级马里奥.nes'), 40960);
touch(path.join(g5, '魂斗罗.nes'), 40960);
touch(path.join(g5, '坦克大战.nes'), 40960);
touch(path.join(g5, '说明.txt'), 100);

// 6. Switch 单游戏目录：一个 nsp
const g6 = path.join(ROOT, '塞尔达传说 王国之泪');
touch(path.join(g6, 'zelda.nsp'), 1024 * 1024);

// 7. 桌面快捷方式合集
const g7 = path.join(ROOT, '快捷方式');
touch(path.join(g7, '原神.lnk'), 900);
touch(path.join(g7, '崩坏.lnk'), 900);

// 8. 安装包目录（只有 setup + 分卷，不该产出游戏）
const g8 = path.join(ROOT, '某游戏安装包');
touch(path.join(g8, 'setup.exe'), 2 * 1024 * 1024);
touch(path.join(g8, 'setup-1.bin'), 4 * 1024 * 1024);
touch(path.join(g8, 'unins000.exe'), 700 * 1024);

// 9. 中文目录名 + 主程序 + 启动器（目录名和 exe 名对不上，也不能拆成两款）
const g9 = path.join(ROOT, '星露谷物语');
touch(path.join(g9, 'Stardew Valley.exe'), 5 * 1024 * 1024);
touch(path.join(g9, 'StardewModdingAPI.exe'), 380 * 1024);
touch(path.join(g9, 'config.json'), 60);

// 10. 便携游戏合集（根目录两个体量相近、名字无关的大程序）
const g10 = path.join(ROOT, '便携游戏');
touch(path.join(g10, 'Celeste.exe'), 6 * 1024 * 1024);
touch(path.join(g10, 'Undertale.exe'), 5 * 1024 * 1024);

const cases = [
  ['普通 PC 游戏目录', g1],
  ['UE 结构目录', g2],
  ['游戏+配置工具', g3],
  ['PC 合集目录', g4],
  ['FC ROM 目录', g5],
  ['单 nsp 目录', g6],
  ['快捷方式目录', g7],
  ['安装包目录', g8],
  ['中文名+启动器', g9],
  ['便携合集', g10]
];

let fail = 0;
for (const [label, dir] of cases) {
  const games = scanLocalFolder(dir);
  console.log(`\n【${label}】${path.basename(dir)} → ${games.length} 款`);
  for (const g of games) {
    console.log(`   · ${g.title}  |  ${g.platform}  |  ${path.relative(dir, g.path) || g.path}`);
  }
  if (!games.length && dir !== g8) fail += 1;
}

// 断言
const assert = (cond, msg) => { if (!cond) { console.log('  ✗ ' + msg); fail += 1; } };
const names = (dir) => scanLocalFolder(dir).map((g) => path.basename(g.path).toLowerCase());

assert(names(g1).length === 1 && names(g1)[0] === 'hollow_knight.exe', '普通目录应只识别 hollow_knight.exe');
assert(names(g2).length === 1 && names(g2)[0] === 'silksong-win64-shipping.exe', 'UE 目录应识别 Shipping 主程序');
assert(names(g3).length === 1 && names(g3)[0] === 'stardew valley.exe', '应挑主程序而不是 SMAPI');
const c4 = names(g4);
assert(c4.length === 3, '合集目录应识别 3 款，实际 ' + c4.length + '：' + c4.join(', '));
assert(names(g5).length === 3, 'FC 目录应识别 3 个 ROM');
assert(names(g6).length === 1, '单 nsp 目录应识别 1 款');
assert(names(g7).length === 2, '快捷方式目录应识别 2 款');
assert(names(g8).length === 0, '安装包目录不应产出游戏');
assert(names(g9).length === 1 && names(g9)[0] === 'stardew valley.exe', '中文目录名+启动器应只识别主程序');
assert(names(g10).length === 2, '便携合集应识别 2 款，实际 ' + names(g10).length);

console.log(fail ? `\n✗ 有 ${fail} 项未通过` : '\n✓ 全部通过');
process.exit(fail ? 1 : 0);

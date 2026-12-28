'use strict';

/**
 * Tauri 版冒烟测试（零外部依赖）
 *
 *   node test/tauri-smoke.js                 # 检查源码、版本、分享目录契约
 *   node test/tauri-smoke.js D:/xxx.zip      # 追加检查发布 zip 的空目录与说明一致性
 *
 * 覆盖三件事：
 *   1. 启动无门禁（前端 / Rust / 桥接层均无注册、登录、激活、完整性锁定）
 *   2. 空库扫描入口存在且可用（library_get / rescan 命令已注册）
 *   3. 游戏启动入口不被授权逻辑拦截（game_launch 无 licenseBlocked）
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));
let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    const msg = fn();
    if (msg) throw new Error(msg);
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    failures.push(name + '：' + err.message);
    console.log('  ✗ ' + name + ' — ' + err.message);
  }
}

function assertNo(text, patterns, label) {
  for (const p of patterns) {
    if (p.test(text)) throw new Error(`${label} 仍含 ${p}`);
  }
}

const NO_GATE = [
  /licGate/, /licRegBtn/, /licActBtn/, /licChip/, /showGate/, /bindLicense/,
  /api\.license/, /licenseBlocked/, /license_status/, /license_register/,
  /license_activate/, /license::/, /guard::/, /试用已结束/, /激活完整版/, /注册账号/
];

console.log('=== 1. 启动无门禁 ===');
check('renderer/ 前端源码无授权门禁', () => {
  assertNo(read('renderer/index.html'), NO_GATE, 'renderer/index.html');
  assertNo(read('renderer/app.js'), NO_GATE, 'renderer/app.js');
});
check('tauri-app/frontend/ 生成产物无授权门禁', () => {
  assertNo(read('tauri-app/frontend/index.html'), NO_GATE, 'frontend/index.html');
  assertNo(read('tauri-app/frontend/app.js'), NO_GATE, 'frontend/app.js');
});
check('Rust 主进程无授权/守卫模块与命令', () => {
  assertNo(read('tauri-app/src-tauri/src/main.rs'), NO_GATE, 'main.rs');
  for (const f of ['license.rs', 'guard.rs']) {
    if (exists('tauri-app/src-tauri/src/' + f)) throw new Error('仍存在 ' + f);
  }
});
check('仓库不含开码台服务端与私钥', () => {
  for (const p of ['server', 'keys', 'main/license.js', 'main/guard.js', 'build/keygen.js']) {
    if (exists(p)) throw new Error('仍存在 ' + p);
  }
});

console.log('=== 2. 空库扫描入口 ===');
check('Rust 已注册 library_get / 扫描 / 检测命令', () => {
  const rs = read('tauri-app/src-tauri/src/main.rs');
  for (const cmd of ['library_get', 'library_scan', 'settings_save', 'app_info']) {
    if (!rs.includes(cmd)) throw new Error('缺少命令 ' + cmd);
  }
});
check('桥接层暴露 library 与 game 命名空间', () => {
  const br = read('tauri-app/frontend/tauri-bridge.js');
  for (const key of ['library:', 'game:', 'app:']) {
    if (!br.includes(key)) throw new Error('桥接层缺少 ' + key);
  }
});
check('官方目录 JSON 可解析（若本地存在）', () => {
  if (!exists('data/catalog.json')) return;
  const cat = JSON.parse(read('data/catalog.json'));
  if (!Array.isArray(cat.steam) || !Array.isArray(cat.switch)) {
    throw new Error('catalog.json 缺少 steam / switch 数组');
  }
});

console.log('=== 3. 游戏启动入口不被拦 ===');
check('game_launch 无授权二次校验', () => {
  const rs = read('tauri-app/src-tauri/src/main.rs');
  const start = rs.indexOf('fn game_launch(');
  if (start < 0) throw new Error('找不到 game_launch');
  const end = rs.indexOf('\n#[tauri::command]', start);
  const body = rs.slice(start, end > 0 ? end : start + 6000);
  assertNo(body, [/license/i, /locked/i, /试用/, /激活/], 'game_launch');
});
check('桥接层 game.launch 指向 game_launch', () => {
  const br = read('tauri-app/frontend/tauri-bridge.js');
  if (!/launch:\s*\(id\)\s*=>\s*call\('game_launch'/.test(br)) {
    throw new Error('game.launch 未绑定 game_launch');
  }
});

console.log('=== 3.5 瘦身与首启引导 ===');
check('首启三步引导 UI 与事件齐全', () => {
  const html = read('renderer/index.html');
  const js = read('renderer/app.js');
  for (const id of ['homeEmpty', 'homeOpenGame', 'homeScan', 'homeDetectEmu', 'homeSkip']) {
    if (!html.includes('id="' + id + '"')) throw new Error('缺少元素 ' + id);
  }
  if (!js.includes('onboarded === false')) throw new Error('renderHome 未按 onboarded 判定');
});
check('封面按需加载与 CSP 白名单', () => {
  const rs = read('tauri-app/src-tauri/src/library.rs');
  if (!rs.includes('cdn.cloudflare.steamstatic.com')) throw new Error('cover_url 缺少 Steam CDN 回退');
  if (!read('tauri-app/src-tauri/src/main.rs').includes('"onboarded"')) {
    throw new Error('SETTINGS_ALLOW 缺少 onboarded');
  }
  if (!read('tauri-app/src-tauri/tauri.conf.json').includes('https://cdn.cloudflare.steamstatic.com')) {
    throw new Error('tauri.conf.json CSP 未放行 Steam CDN');
  }
  if (!read('renderer/index.html').includes('https://cdn.cloudflare.steamstatic.com')) {
    throw new Error('renderer/index.html CSP 未放行 Steam CDN');
  }
});

console.log('=== 4. 版本与分享包契约 ===');
check('package.json / tauri.conf.json / Cargo.toml / update.json 版本一致', () => {
  const pkg = JSON.parse(read('package.json')).version;
  const conf = JSON.parse(read('tauri-app/src-tauri/tauri.conf.json')).version;
  const cargo = /version\s*=\s*"([^"]+)"/.exec(read('tauri-app/src-tauri/Cargo.toml'))[1];
  const up = JSON.parse(read('update.json')).version;
  if (new Set([pkg, conf, cargo, up]).size !== 1) {
    throw new Error(`版本不一致：pkg=${pkg} conf=${conf} cargo=${cargo} update=${up}`);
  }
  const siteUp = JSON.parse(read('dianyou-site/update.json')).version;
  if (siteUp !== up) throw new Error(`官网清单版本不一致：${siteUp} != ${up}`);
});
check('分享目录 GAME/ 平台空目录与首次使用.txt 一致', () => {
  const share = path.join(ROOT, 'build', 'share', '点游');
  if (!exists('build/share/点游')) return;
  const gameDir = path.join(share, 'GAME');
  if (!fs.existsSync(gameDir)) throw new Error('分享目录缺少 GAME/');
  const dirs = fs.readdirSync(gameDir).filter((d) =>
    fs.statSync(path.join(gameDir, d)).isDirectory());
  if (dirs.length < 10) throw new Error(`GAME/ 平台目录只有 ${dirs.length} 个`);
  const txt = fs.readFileSync(path.join(share, '首次使用.txt'), 'utf8');
  if (!txt.includes('GAME\\FC\\')) throw new Error('首次使用.txt 未提及 GAME\\FC\\');
});

if (process.argv[2]) {
  const zipPath = path.resolve(process.argv[2]);
  console.log('=== 5. 发布包校验 ===');
  check('zip 含 GAME/ 空目录条目与 首次使用.txt', () => {
    // 用系统 python 读 zip（仓库测试脚本不引入 npm 依赖）
    const out = require('child_process').execFileSync('py', ['-c', `
import sys, zipfile, json, os
z = zipfile.ZipFile(sys.argv[1])
names = z.namelist()
games = [n for n in names if n.startswith('点游/GAME/') and n.endswith('/')]
txt = z.read('点游/首次使用.txt').decode('utf-8', 'replace')
cover_imgs = [n for n in names if n.startswith('点游/data/covers/') and not n.endswith('/')]
settings = json.loads(z.read('点游/data/settings.json').decode('utf-8'))
print(len(games), 1 if 'GAME\\\\FC\\\\' in txt else 0, 1 if '点游/点游.exe' in names else 0,
      len(cover_imgs), 1 if '点游/data/catalog.json' in names else 0,
      1 if settings.get('onboarded') is False else 0, os.path.getsize(sys.argv[1]))
`, zipPath], { encoding: 'utf8' }).trim().split(/\s+/).map(Number);
    if (out[0] < 10) throw new Error(`zip 内 GAME 空目录只有 ${out[0]} 个（压缩脚本可能漏写空目录）`);
    if (!out[1]) throw new Error('zip 内 首次使用.txt 与 GAME 目录不一致');
    if (!out[2]) throw new Error('zip 内缺少 点游.exe');
    if (out[3] !== 0) throw new Error(`zip 内仍打包了 ${out[3]} 张封面图`);
    if (!out[4]) throw new Error('zip 内缺少 data/catalog.json');
    if (!out[5]) throw new Error('zip 内 settings.json 未标记 onboarded:false');
    if (out[6] > 20 * 1048576) throw new Error(`zip 体积 ${(out[6] / 1048576).toFixed(1)} MB，瘦身未生效`);
  });
}

console.log(`\n结果：${passed} 通过，${failures.length} 失败`);
if (failures.length) {
  console.error(failures.map((f) => '  - ' + f).join('\n'));
  process.exit(1);
}

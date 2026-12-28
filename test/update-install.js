'use strict';
/**
 * 自动更新安装测试（node test/update-install.js）
 * 1) extractZip：解真实安装包，校验只剩程序文件（GAME/data 被跳过）
 * 2) 覆盖测试：假安装目录里放 GAME/rom 和 data/用户数据，用 robocopy /E 覆盖后
 *    程序文件应被更新，GAME 和 data 必须原样不动
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { extractZip, buildInstallPs } = require('../main/update');

const ZIP = process.argv[2] || 'D:/点游退役文件/dianyou-1.20.20-win64.zip';
const tmp = path.join(os.tmpdir(), 'dy-update-test-' + Date.now());
const staging = path.join(tmp, 'staging');
const dst = path.join(tmp, 'install');
fs.mkdirSync(staging, { recursive: true });

function sha(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 12); }
function walk(dir, base) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(full, rel));
    else out.push(rel);
  }
  return out;
}
function assert(cond, msg) {
  console.log((cond ? '  [PASS] ' : '  [FAIL] ') + msg);
  if (!cond) process.exitCode = 1;
}

console.log('== 1) extractZip 解压', path.basename(ZIP), '==');
const r = extractZip(ZIP, staging);
const extracted = walk(staging);
const exeIn = path.join(staging, '点游.exe');
console.log('   files=' + r.files + ' skipped=' + r.skipped + ' 实际文件=' + extracted.length);
assert(fs.existsSync(exeIn), '解出了 点游.exe');
assert(!fs.existsSync(path.join(staging, 'GAME')), 'staging 里没有 GAME/');
assert(!fs.existsSync(path.join(staging, 'data')), 'staging 里没有 data/');
assert(extracted.some((p) => p.startsWith('assets/')), '解出了 assets/');
assert(extracted.some((p) => p.startsWith('resources/')), '解出了 resources/');
assert(!extracted.some((p) => /(^|\/)(GAME|data)\//i.test(p)), '没有任何 GAME/data 文件混进 staging');

console.log('== 2) 假安装目录 + robocopy 覆盖 ==');
fs.mkdirSync(path.join(dst, 'GAME', 'FC'), { recursive: true });
fs.mkdirSync(path.join(dst, 'data'), { recursive: true });
fs.mkdirSync(path.join(dst, 'assets'), { recursive: true });
fs.writeFileSync(path.join(dst, 'GAME', 'FC', 'rom.nes'), 'ROM-BYTES-DO-NOT-TOUCH');
fs.writeFileSync(path.join(dst, 'data', 'library.json'), '{"games":"user-data"}');
fs.writeFileSync(path.join(dst, 'data', 'save1'), 'SAVE');
fs.writeFileSync(path.join(dst, 'assets', 'old.txt'), 'OLD-ASSET');
fs.writeFileSync(path.join(dst, '点游.exe'), 'OLD-EXE');

const before = {
  rom: sha(path.join(dst, 'GAME', 'FC', 'rom.nes')),
  lib: sha(path.join(dst, 'data', 'library.json')),
  save: sha(path.join(dst, 'data', 'save1')),
  oldAsset: sha(path.join(dst, 'assets', 'old.txt')),
  newExe: sha(exeIn),
};

// 和 PowerShell 脚本里一样的 robocopy /E（不是 /MIR）
try {
  execFileSync('robocopy', [staging, dst, '/E', '/R:2', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { stdio: 'ignore' });
} catch (e) { /* robocopy 退出码 1-7 是正常 */ }

assert(sha(path.join(dst, 'GAME', 'FC', 'rom.nes')) === before.rom, 'GAME/FC/rom.nes 没被动过');
assert(sha(path.join(dst, 'data', 'library.json')) === before.lib, 'data/library.json 没被动过');
assert(sha(path.join(dst, 'data', 'save1')) === before.save, 'data/save1 没被动过');
assert(!fs.existsSync(path.join(dst, 'GAME', 'GBA')), '没有凭空造出 GAME/GBA（包里的空平台目录没带过来）');
assert(sha(path.join(dst, '点游.exe')) === before.newExe, '点游.exe 已更新为新版');
assert(fs.readFileSync(path.join(dst, 'assets', 'old.txt'), 'utf8') === 'OLD-ASSET', '目标里多出的旧文件没被删除（robocopy /E 只增改）');

console.log('== 3) 安装脚本生成 ==');
const ps = buildInstallPs(staging, dst, '点游.exe');
assert(ps.includes('robocopy') && !/\/MIR/i.test(ps), '脚本用 robocopy /E（无 /MIR，不删东西）');
assert(ps.includes("Task") === false, '（无额外任务）');
assert(ps.includes('Start-Process') && ps.includes('Remove-Item'), '脚本包含重启与清理');
console.log('\n' + ps.split('\n').map((l) => '  | ' + l).join('\n'));

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\n完成。');

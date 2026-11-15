'use strict';
/**
 * 把点游的数据根从 wingamepros 切到自己的目录（先备份 settings.json）。
 * 用法：node build/switch-data-root.js            # 只预演
 *       node build/switch-data-root.js --apply    # 真正写入
 */
const fs = require('fs');
const path = require('path');

const DATA = 'D://点游//data';
const settingsFile = path.join(DATA, 'settings.json');
const apply = process.argv.includes('--apply');

const NEW_GAME = path.win32.join('D:', '点游', 'GAME');
const NEW_EMU = path.win32.join('D:', '点游', 'emulators');

if (!fs.existsSync(settingsFile)) {
  console.error('找不到 settings.json：' + settingsFile);
  process.exit(1);
}

const raw = fs.readFileSync(settingsFile, 'utf8');
const s = JSON.parse(raw);

console.log('当前 gameRoots   :', JSON.stringify(s.gameRoots || []));
console.log('当前 emulatorRoot:', s.emulatorRoot || '(空)');
console.log('新 gameRoots     :', JSON.stringify([NEW_GAME]));
console.log('新 emulatorRoot  :', NEW_EMU);

if (!fs.existsSync(NEW_GAME)) { console.error('新游戏目录不存在，先等复制完成'); process.exit(1); }
if (!fs.existsSync(NEW_EMU)) { console.error('新模拟器目录不存在，先等复制完成'); process.exit(1); }

let emuCount = 0;
for (const n of fs.readdirSync(NEW_EMU)) {
  if (fs.statSync(path.join(NEW_EMU, n)).isDirectory()) emuCount += 1;
}
console.log('新模拟器目录子项:', emuCount, '个');

if (!apply) {
  console.log('\n[预演] 加 --apply 才会写入');
  process.exit(0);
}

const backup = path.join(DATA, `settings.backup-${Date.now()}.json`);
fs.writeFileSync(backup, raw, 'utf8');
console.log('已备份 →', backup);

s.gameRoots = [NEW_GAME];
s.emulatorRoot = NEW_EMU;
// 模拟器绝对路径全部重指到新根
const OLD_EMU = path.win32.join('D:', 'wingamepros', 'emulators');
const rebase = (p) => (typeof p === 'string' && p.toLowerCase().startsWith(OLD_EMU.toLowerCase()))
  ? path.win32.join(NEW_EMU, p.slice(OLD_EMU.length).replace(/^[\\/]+/, ''))
  : p;
if (s.detectedEmulators) {
  for (const k of Object.keys(s.detectedEmulators)) s.detectedEmulators[k] = rebase(s.detectedEmulators[k]);
}
if (Array.isArray(s.availableCores)) s.availableCores = s.availableCores.map(rebase);
if (s.emulators) {
  for (const k of Object.keys(s.emulators)) s.emulators[k] = rebase(s.emulators[k]);
}

fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2), 'utf8');
console.log('\n已写入。新的 detectedEmulators：');
console.log(JSON.stringify(s.detectedEmulators || {}, null, 2));

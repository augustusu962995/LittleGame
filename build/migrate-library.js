'use strict';
/**
 * 把库里的游戏路径从 wingamepros 迁到 D:/点游，并重算 id（保住收藏/时长/封面）。
 * 用法：node build/migrate-library.js           # 只预演
 *       node build/migrate-library.js --apply   # 备份后写入
 */
const fs = require('fs');
const path = require('path');

const OLD = path.win32.join('D:', 'wingamepros');
const NEW = path.win32.join('D:', '点游');
const LIB = path.win32.join('D:', '点游', 'data', 'library.json');
const apply = process.argv.includes('--apply');

const { hashId } = require(path.join(__dirname, '..', 'main', 'scanner.js'));

const lib = JSON.parse(fs.readFileSync(LIB, 'utf8'));
const games = lib.games || [];

let touched = 0;
let missing = 0;
const samples = [];

for (const g of games) {
  const fields = ['path', 'entry'];
  let hit = false;
  for (const f of fields) {
    const v = g[f];
    if (typeof v === 'string' && v.toLowerCase().startsWith(OLD.toLowerCase())) {
      g[f] = NEW + v.slice(OLD.length);
      hit = true;
    }
  }
  if (g.launch && typeof g.launch.cmd === 'string' && g.launch.cmd.toLowerCase().startsWith(OLD.toLowerCase())) {
    g.launch.cmd = NEW + g.launch.cmd.slice(OLD.length);
    hit = true;
  }
  if (!hit) continue;

  // 目标不存在（没复制的 Switch 游戏）就退回原路径，保证只要源目录还在就能继续玩
  const target = g.entry || g.path;
  if (target && !fs.existsSync(target)) {
    for (const f of fields) {
      const v = g[f];
      if (typeof v === 'string' && v.toLowerCase().startsWith(NEW.toLowerCase())) g[f] = OLD + v.slice(NEW.length);
    }
    if (g.launch && typeof g.launch.cmd === 'string' && g.launch.cmd.toLowerCase().startsWith(NEW.toLowerCase())) {
      g.launch.cmd = OLD + g.launch.cmd.slice(NEW.length);
    }
    missing += 1;
    if (samples.length < 5) samples.push(target);
    continue;
  }

  touched += 1;
  g.id = hashId(g.platform + '|' + g.path);
}

console.log('库内条目', games.length);
console.log('需要迁移', touched);
console.log('迁移后目标文件缺失', missing);
if (samples.length) console.log('缺失示例：\n  ' + samples.join('\n  '));

if (!apply) { console.log('\n[预演] 加 --apply 才会写入'); process.exit(0); }

const backup = LIB.replace(/library\.json$/, `library.backup-${Date.now()}.json`);
fs.writeFileSync(backup, JSON.stringify(lib, null, 2), 'utf8');
console.log('已备份 →', backup);

fs.writeFileSync(LIB, JSON.stringify(lib, null, 2), 'utf8');
console.log('已写入 library.json');

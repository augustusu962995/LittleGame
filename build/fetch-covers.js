'use strict';

/**
 * 批量补齐封面（命令行版）
 * 用法：node build/fetch-covers.js [数据目录]
 * 默认 D:\点游\data
 */

const fs = require('fs');
const path = require('path');
const covers = require('../main/covers');

const dataDir = process.argv[2] || 'D:\\点游\\data';
const libFile = path.join(dataDir, 'library.json');
const coverDir = path.join(dataDir, 'covers');

if (!fs.existsSync(libFile)) {
  console.error('找不到库文件：' + libFile);
  process.exit(1);
}

const lib = JSON.parse(fs.readFileSync(libFile, 'utf8'));
const all = lib.games || [];
const WEEK = 7 * 24 * 3600 * 1000;
const todo = all.filter((g) => !g.cover && !(g.coverTried && Date.now() - g.coverTried < WEEK));

console.log(`总游戏 ${all.length}，待补封面 ${todo.length}`);

const byPlatform = new Map();
for (const g of todo) byPlatform.set(g.platform, (byPlatform.get(g.platform) || 0) + 1);
console.log('分布：' + [...byPlatform.entries()].map(([k, v]) => `${k}×${v}`).join('  '));

let hit = 0;
let miss = 0;
let cursor = 0;
const t0 = Date.now();

function save() {
  fs.writeFileSync(libFile, JSON.stringify(lib, null, 2), 'utf8');
}

async function worker() {
  while (cursor < todo.length) {
    const game = todo[cursor++];
    let rel = null;
    try { rel = await covers.fetchCover(game, coverDir, dataDir); } catch { rel = null; }
    if (rel) {
      hit += 1;
      const target = all.find((g) => g.id === game.id);
      if (target) target.cover = rel;
      if (hit % 3 === 0) save();
    } else {
      miss += 1;
      const target = all.find((g) => g.id === game.id);
      if (target) target.coverTried = Date.now();
    }
    const done = hit + miss;
    if (done % 10 === 0 || done === todo.length) {
      const sec = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`进度 ${done}/${todo.length}  命中 ${hit}  未命中 ${miss}  用时 ${sec}s`);
    }
  }
}

(async () => {
  await Promise.all(Array.from({ length: 4 }, worker));
  save();
  console.log(`完成：命中 ${hit} / ${todo.length}，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
})();

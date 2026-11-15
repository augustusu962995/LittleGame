'use strict';

/**
 * Steam 名称索引匹配自测：node test/applist-match.js
 * 用例全部来自线上库里真实的「脏文件名」，改匹配逻辑时先跑这个。
 */

const path = require('path');
const assert = require('assert');
const applist = require('../main/applist');

const INDEX = path.join(__dirname, '..', 'assets', 'steam-applist.json.gz');

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('PASS ' + name);
  } catch (err) {
    fail += 1;
    console.log('FAIL ' + name);
    console.log('     ' + err.message);
  }
}

const idx = applist.load([INDEX]);
if (!idx.size) {
  console.error('✖ 索引没加载起来，先跑 node build/make-applist.js');
  process.exit(1);
}
console.log(`索引 ${idx.size} 条（${path.basename(idx.file)}）\n`);

const hit = (t) => applist.findByName(t);

check('驼峰连写：MonsterHunterWorld → Monster Hunter: World', () => {
  const r = hit('MonsterHunterWorld');
  assert(r, '没匹配到');
  assert.strictEqual(r.id, 582010);
});

check('缩写 + 版本后缀：AC4BFSP → 刺客信条4黑旗', () => {
  const r = hit('AC4BFSP');
  assert(r, '没匹配到');
  assert.strictEqual(r.id, 242050);
});

check('全小写连写 + 续作数字：forzahorizon6 → 地平线 5（最接近的一代）', () => {
  const r = hit('forzahorizon6');
  assert(r, '没匹配到');
  assert.strictEqual(r.id, 1551360);
});

check('三字母缩写：csgo → CS:GO', () => {
  const r = hit('csgo');
  assert(r, '没匹配到');
  assert.strictEqual(r.id, 730);
});

check('连写名字：stardewvalley → Stardew Valley', () => {
  const r = hit('stardewvalley');
  assert(r, '没匹配到');
  assert.strictEqual(r.id, 413150);
});

check('引擎产物名不该硬凑（SB-Win64-Shipping）', () => {
  const r = hit('SB-Win64-Shipping');
  assert(!r || r.score < 1, '不该给出确定匹配：' + JSON.stringify(r));
});

check('完全不认识的名字返回 null', () => {
  assert.strictEqual(hit('zzzzqqqqxxxx'), null);
});

check('候选生成会剥掉引擎后缀和版本号', () => {
  const c = applist.candidates('GameName-Win64-Shipping.exe');
  assert(c.includes('GameName'), '没剥出 GameName：' + JSON.stringify(c));
});

console.log(`\n通过 ${pass}，失败 ${fail}`);
if (fail) process.exit(1);

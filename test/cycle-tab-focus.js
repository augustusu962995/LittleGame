'use strict';

/**
 * 手柄 LB/RB 切标签的焦点定位自测：node test/cycle-tab-focus.js
 *
 * 回归场景（用户实测 bug）：顶部主标签有个「全部游戏」(.tab[data-view=all])，
 * 平台栏也有个「全部游戏」(.pb-item[data-platform=all])。当 view=all 时两者都带
 * is-active。旧写法用 `el === focusEl || (is-active && key 以 tab: 开头)` 定位，
 * findIndex 会命中靠前的顶部 tab，导致焦点明明在下边平台栏，按一下 RB 却跳回顶部。
 *
 * 这里不依赖浏览器 DOM，只把两种定位写法做成纯函数，验证修复后的语义。
 */

const assert = require('assert');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass += 1; console.log('PASS ' + name); }
  catch (err) { fail += 1; console.log('FAIL ' + name + '\n     ' + err.message); }
}

// 复刻 cycleTab 的序列：三行标签合成一条可循环序列，key = `${prefix}:${id}`
const list = [
  { id: 'tab:home', isActive: false },
  { id: 'tab:all', isActive: true },   // 顶部「全部游戏」：view=all 时 active
  { id: 'tab:recent', isActive: false },
  { id: 'tab:favorite', isActive: false },
  { id: 'pb:platforms', isActive: false },
  { id: 'pb:all', isActive: true },    // 下边「全部游戏」：同样 active ← bug 根源
  { id: 'pb:switch', isActive: false },
];

// 旧写法：|| 里混入 is-active 兜底
function oldCur(list, focusId) {
  return list.findIndex((it) => it.id === focusId || (it.isActive && it.id.startsWith('tab:')));
}
// 新写法：只认真实焦点，找不到才由调用方从头/尾起
function newCur(list, focusId) {
  return focusId ? list.findIndex((it) => it.id === focusId) : -1;
}

check('旧写法确实有 bug：焦点在下边 pb:all 却被定位到顶部 tab:all', () => {
  assert.strictEqual(oldCur(list, 'pb:all'), 1, '预期旧写法错误命中 index 1(tab:all)');
});

check('修复后：焦点在下边 pb:all 精确定位到自身 index 5', () => {
  assert.strictEqual(newCur(list, 'pb:all'), 5);
});

check('修复后 RB(+1) 从 pb:all 走到 pb:switch，不再跳顶部', () => {
  const cur = newCur(list, 'pb:all');
  const next = (cur + 1 + list.length) % list.length;
  assert.strictEqual(list[next].id, 'pb:switch');
});

check('修复后 LB(-1) 从 pb:all 走到 pb:platforms，不再跳顶部', () => {
  const cur = newCur(list, 'pb:all');
  const next = (cur - 1 + list.length) % list.length;
  assert.strictEqual(list[next].id, 'pb:platforms');
});

check('焦点不在标签序列内(cur=-1)时从两端起，不误命中 active tab', () => {
  assert.strictEqual(newCur(list, 'card:some-id'), -1);
  // 调用方：dir>0 → 0，dir<0 → 末尾，符合 cycleTab 逻辑
  assert.strictEqual(list[0].id, 'tab:home');
  assert.strictEqual(list[list.length - 1].id, 'pb:switch');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

'use strict';

/**
 * 手柄操作顶部「快捷 / 其他」二级菜单的自测：node test/quick-menu-gamepad.js
 *
 * 用户实测 bug：点顶部「快捷」弹出快捷方式面板后，手柄方向键和 A 键
 * 选不了面板里的「添加游戏 / 批量改名 / 全部平台 ...」。
 * 根因两处：
 *   1) FOCUS_SELECTOR 白名单没有 .qm-item → getFocusables() 找不到面板按钮
 *   2) getFocusScope() 没把 quickMenu 当弹层 → 焦点会跑到主界面卡片
 * 修复还包含：打开时自动聚焦第一项、B 键关闭、底部提示切换为菜单上下文。
 *
 * 这里用源码断言验证每处修复都落地（DOM 交互无法在纯 node 里模拟）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass += 1; console.log('PASS ' + name); }
  catch (err) { fail += 1; console.log('FAIL ' + name + '\n     ' + err.message); }
}

check('焦点白名单包含 .qm-item', () => {
  assert(/\.qm-item/.test(src), 'FOCUS_SELECTOR 里应有 .qm-item');
});

check('getFocusScope 把 quickMenu 当弹层', () => {
  const m = src.match(/function getFocusScope\(\)\s*\{([\s\S]*?)\n\}/);
  assert(m, '找不到 getFocusScope');
  assert(/quickMenu/.test(m[1]) && /!quick\.hidden/.test(m[1]),
    'getFocusScope 应在 quickMenu 未隐藏时返回它，且优先级在其它弹层之前');
});

check('打开菜单时自动聚焦第一项', () => {
  const m = src.match(/function openQuickMenu\(kind\)\s*\{([\s\S]*?)\n\}/);
  assert(m, '找不到 openQuickMenu');
  assert(/querySelector\('\.qm-item'\)/.test(m[1]), '应查找第一个 qm-item');
  assert(/focusEl\(first\)/.test(m[1]), '应对第一项调用 focusEl');
});

check('关闭菜单时清空焦点并刷新提示', () => {
  const m = src.match(/function closeQuickMenu\(\)\s*\{([\s\S]*?)\n\}/);
  assert(m, '找不到 closeQuickMenu');
  assert(/state\.focusEl = null/.test(m[1]), '应清空焦点');
  assert(/renderPadHints\(\)/.test(m[1]), '应刷新底部提示');
});

check('B 键(goBack) 能关闭快捷菜单', () => {
  const m = src.match(/const goBack = \(\) => \{([\s\S]*?)\n  \};/);
  assert(m, '找不到 goBack');
  assert(/quickMenu[\s\S]*closeQuickMenu\(\)/.test(m[1]),
    'goBack 应在打开 quickMenu 时先关掉它');
});

check('A 键点击机制适用于 qm-item（activateFocus 用 el.click）', () => {
  const m = src.match(/function activateFocus\(\)\s*\{([\s\S]*?)\n\}/);
  assert(m, '找不到 activateFocus');
  assert(/el\.click\(\)/.test(m[1]), 'activateFocus 应对焦点元素触发 click');
});

check('底部提示有菜单上下文', () => {
  assert(/ctx = 'menu'/.test(src), '应有 menu 上下文分支');
  assert(/ctx === 'menu'/.test(src), '应渲染菜单上下文的提示项');
});

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

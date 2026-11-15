'use strict';

/**
 * 验证「打开游戏时不弹出模拟器窗口」：
 *  1. 启动点游并自动打开 Kirby；
 *  2. 等宿主接管日志（attached）；
 *  3. 直接查 Win32：模拟器顶层窗口是否可见；
 *  4. 收尾杀掉进程。
 */
const { spawn } = require('child_process');
const path = require('path');
const win32 = require('../main/win32');

const EXE = 'D:\\点游\\点游.exe';
const env = Object.assign({}, process.env, {
  AUTO_LAUNCH: process.env.AUTO_LAUNCH || 'kirby',
  AUTO_LAUNCH_DELAY: '4500',
  DY_DEBUG: '1'
});
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(EXE, [], { cwd: path.dirname(EXE), env });
let buf = '';
let done = false;

const kill = () => {
  try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F']); } catch (e) { /* ignore */ }
  try { spawn('taskkill', ['/IM', 'Ryujinx.exe', '/F']); } catch (e) { /* ignore */ }
};

const finish = (code) => {
  if (done) return;
  done = true;
  kill();
  setTimeout(() => process.exit(code), 800);
};

const timer = setTimeout(() => { console.log('超时：未收到 attached'); finish(2); }, 75000);

child.stdout.on('data', (d) => {
  buf += d.toString();
  for (const line of buf.split('\n')) {
    if (!line.includes('[host')) continue;
    if (line.includes('"phase":"attached"')) {
      const m = line.match(/"hwnd":(\d+)/);
      const pid = (line.match(/"pid":(\d+)/) || [])[1];
      const hwnd = Number(m && m[1]);
      setTimeout(() => {
        const wins = win32.enumWindows().filter((w) => String(w.pid) === String(pid));
        const visibleWins = wins.filter((w) => w.visible);
        console.log('=== 接管后 2000ms 检查 ===');
        console.log('模拟器 pid:', pid, '| 顶层窗口数:', wins.length, '| 其中可见:', visibleWins.length);
        for (const w of wins) console.log('  ·', JSON.stringify({ title: w.title, visible: w.visible, w: w.rect && w.rect.w, h: w.rect && w.rect.h }));
        console.log('宿主窗口 IsWindowVisible(', hwnd, ') =', win32.isWindow(hwnd) ? '窗口存在' : '窗口不存在');
        console.log('结论:', visibleWins.length === 0 ? '没有任何可见的模拟器窗口（已隐藏/嵌入）' : '仍有可见模拟器窗口');
        clearTimeout(timer);
        finish(visibleWins.length === 0 ? 0 : 1);
      }, 2000);
    }
  }
});

child.stderr.on('data', (d) => {
  const s = d.toString();
  if (/error|fail/i.test(s) && !/NODE_OPTION/i.test(s)) process.stderr.write(s);
});

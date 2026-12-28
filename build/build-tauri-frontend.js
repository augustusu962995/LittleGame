'use strict';

/**
 * 生成 Tauri 版前端（tauri-app/frontend）
 *
 *   node build/build-tauri-frontend.js            # 复制 + 注入桥接（默认不混淆）
 *   node build/build-tauri-frontend.js --obf      # 可选混淆（需安装 javascript-obfuscator）
 *
 * 单一真身：renderer/ 是唯一前端源码，tauri-app/frontend/ 是 gitignore 的生成产物，
 * 严禁直接手改 frontend（下次生成会覆盖）。桥接文件来自 tauri-app/bridges。
 *
 * 开源版默认不混淆：源码已在仓库公开，混淆只会让构建多一个 npm 依赖、
 * 增大体积、也不利于用户排查问题。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'renderer');
const BRIDGES = path.join(ROOT, 'tauri-app', 'bridges');
const OUT = path.join(ROOT, 'tauri-app', 'frontend');
const DO_OBF = process.argv.includes('--obf');

const COPY = [
  'index.html', 'app.js', 'styles.css', 'glass.css',
  'cheats.html', 'help.html', 'hint.html', 'launch.html', 'app-icon.png'
];

function rmrf(p) {
  if (!fs.existsSync(p)) return;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const f = path.join(p, e.name);
    if (e.isDirectory()) rmrf(f); else fs.unlinkSync(f);
  }
  fs.rmdirSync(p);
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });

  // 1) 复制静态资源
  for (const f of COPY) {
    const s = path.join(SRC, f);
    if (!fs.existsSync(s)) { console.warn('! 缺少源文件', f); continue; }
    fs.copyFileSync(s, path.join(OUT, f));
  }
  console.log('▶ 已复制 renderer/ → tauri-app/frontend/');

  // 2) 桥接文件
  for (const f of ['tauri-bridge.js', 'cheat-bridge.js']) {
    const s = path.join(BRIDGES, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(OUT, f));
  }
  console.log('▶ 已放入桥接层');

  // 3) index.html：在 app.js 之前注入桥接
  let idx = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
  if (!idx.includes('tauri-bridge.js')) {
    idx = idx.replace('  <script src="app.js"></script>',
      '  <script src="tauri-bridge.js"></script>\n  <script src="app.js"></script>');
  }
  fs.writeFileSync(path.join(OUT, 'index.html'), idx);

  // 4) cheats.html：CSP 允许同源脚本，并注入 cheat-bridge
  let cheat = fs.readFileSync(path.join(OUT, 'cheats.html'), 'utf8');
  cheat = cheat.replace(
    /content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"/,
    `content="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'"`
  );
  if (!cheat.includes('cheat-bridge.js')) {
    cheat = cheat.replace('  <script>\n    const api = window.cheat;',
      '  <script src="cheat-bridge.js"></script>\n  <script>\n    const api = window.cheat;');
  }
  fs.writeFileSync(path.join(OUT, 'cheats.html'), cheat);
  console.log('▶ 已注入桥接与 CSP 调整');

  if (!DO_OBF) {
    console.log('✔ 完成（开源版默认不混淆）');
    return;
  }

  // 5) 可选混淆
  let JavaScriptObfuscator;
  try { JavaScriptObfuscator = require('javascript-obfuscator'); }
  catch { console.warn('! 未安装 javascript-obfuscator，跳过混淆'); return; }
  const OPTIONS = {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.45,
    deadCodeInjection: false,
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: false,
    selfDefending: false,
    simplify: true,
    splitStrings: false,
    stringArray: true,
    stringArrayEncoding: ['base64'],
    stringArrayThreshold: 0.6,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    transformObjectKeys: false,
    unicodeEscapeSequence: false,
    target: 'browser'
  };

  for (const f of ['app.js', 'tauri-bridge.js', 'cheat-bridge.js']) {
    const p = path.join(OUT, f);
    if (!fs.existsSync(p)) continue;
    const code = fs.readFileSync(p, 'utf8');
    // 包一层 IIFE：内部名字不外泄，外部只通过 window.* 交互
    const wrapped = `(function(){\n${code}\n})();\n`;
    const t0 = Date.now();
    const out = JavaScriptObfuscator.obfuscate(wrapped, OPTIONS).getObfuscatedCode();
    fs.writeFileSync(p, out);
    console.log(`▶ 混淆 ${f}  ${(code.length / 1024).toFixed(0)}KB → ${(out.length / 1024).toFixed(0)}KB  ${Date.now() - t0}ms`);
  }

  console.log('✔ 完成：tauri-app/frontend 已生成');
}

main();

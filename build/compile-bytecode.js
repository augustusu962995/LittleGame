'use strict';

/**
 * 在 Electron 运行时内把 main/*.js 编译成 V8 字节码（.jsc）。
 * 由 build/package.js 通过 electron.exe 调起，不在系统 Node 下执行，
 * 保证字节码的 V8 版本与打包后的运行时一致。
 */

const fs = require('fs');
const path = require('path');
require('bytenode');

const appDir = process.argv[2]; // 打包后的 resources/app 目录
const mainDir = path.join(appDir, 'main');
if (!appDir || !fs.existsSync(mainDir)) {
  console.error('compile-bytecode: 目标目录无效');
  process.exit(1);
}

// source-worker.js 会被 worker_threads 按 JS 源码加载，不能编译成字节码
const SKIP = new Set(['source-worker.js', 'preload.js']);
const files = fs.readdirSync(mainDir).filter((f) => f.endsWith('.js') && !SKIP.has(f));
let ok = 0;
for (const f of files) {
  const src = path.join(mainDir, f);
  const out = src.replace(/\.js$/, '.jsc');
  try {
    bytenode.compileFile({ filename: src, output: out });
    fs.unlinkSync(src); // 只留字节码，不留明文
    ok++;
  } catch (err) {
    console.error('compile failed:', f, err.message);
    process.exit(1);
  }
}
console.log(`compile-bytecode: ${ok}/${files.length} -> .jsc`);

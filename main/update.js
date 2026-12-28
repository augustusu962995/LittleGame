'use strict';
/**
 * 点游自动更新：解压安装包 + 生成安装脚本（纯 Node，不依赖 Electron，可单测）
 *
 * 安装包 zip 结构：顶层「点游/」，里面是 点游.exe / assets / resources，
 * 还带空的 GAME/ 平台目录和 data/ 默认数据。
 * 规则：**只覆盖程序，绝不覆盖 GAME/（ROM 库）和 data/（游戏库、存档、封面）**。
 *   - extractZip 的 skipTopDirs 直接把这两个目录跳过，不写盘；
 *   - 安装脚本用 robocopy /E（不是 /MIR），只覆盖源里有的文件、不删除目标多出来的东西。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let iconv = null;
try { iconv = require('iconv-lite'); } catch { /* 测试环境没装依赖时回退 utf8 */ }

const KEEP_DIRS = new Set(['game', 'data']);

function decodeName(raw, flag) {
  if (flag & 0x800) return raw.toString('utf8'); // zip 的 UTF-8 标记
  return iconv ? iconv.decode(raw, 'gbk') : raw.toString('utf8');
}

/**
 * 纯 Node 解压 zip 到 destDir（只支持 stored / deflate）。
 * - 自动剥掉包内顶层目录（如「点游/」）
 * - skipTopDirs 里的顶层文件夹整段跳过，不写盘（小写比较）
 * - 拒绝带 .. 的路径（防穿越）
 * 返回 { files, skipped }
 */
function extractZip(zipPath, destDir, skipTopDirs) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  const stop = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= stop; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 安装包');
  const total = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOff === 0xffffffff) throw new Error('不支持 zip64 安装包');

  const skip = (skipTopDirs && typeof skipTopDirs.has === 'function') ? skipTopDirs : KEEP_DIRS;
  let p = cdOff;
  let top = null;
  let files = 0;
  let skipped = 0;

  for (let n = 0; n < total; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const flag = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const cmtLen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const rawName = buf.slice(p + 46, p + 46 + nameLen);
    const name = decodeName(rawName, flag);
    p += 46 + nameLen + extraLen + cmtLen;

    let rel = name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.endsWith('/')) continue; // 目录条目：写文件时顺带建目录
    if (rel.split('/').some((seg) => seg === '..')) throw new Error('安装包路径非法');
    if (top === null) top = rel.split('/').length > 1 ? rel.split('/')[0] + '/' : '';
    if (top && rel.startsWith(top)) rel = rel.slice(top.length);
    else if (top) { skipped += 1; continue; }
    if (!rel) continue;
    // GAME/ 和 data/ 整段跳过 —— ROM 和用户数据一个字节都不动
    if (skip.has(rel.split('/')[0].toLowerCase())) { skipped += 1; continue; }
    if (method !== 0 && method !== 8) { skipped += 1; continue; }

    const dataStart = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.slice(dataStart, dataStart + csize);
    const out = method === 0 ? raw : zlib.inflateRawSync(raw);
    const dest = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, out);
    files += 1;
  }
  return { files, skipped };
}

/** PowerShell 单引号字符串转义 */
function psq(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/**
 * 生成「等点游退出 → robocopy 覆盖 → 重启」的 PowerShell 脚本。
 * staging 里已经不含 GAME/、data/，robocopy /E 只覆盖和新增，不带 /MIR 不删目标多余文件。
 */
function buildInstallPs(staging, installDir, exeName) {
  const exe = exeName || '点游.exe';
  const procName = exe.replace(/\.exe$/i, '');
  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$src = ' + psq(staging),
    '$dst = ' + psq(installDir),
    '$deadline = (Get-Date).AddSeconds(45)',
    'while ((Get-Process -Name ' + psq(procName) + ' -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 400 }',
    'Start-Sleep -Milliseconds 900',
    '& robocopy $src $dst /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null',
    '$exe = Join-Path $dst ' + psq(exe),
    'if (Test-Path -LiteralPath $exe) { Start-Process -FilePath $exe }',
    'Start-Sleep -Milliseconds 400',
    'Remove-Item -LiteralPath $src -Recurse -Force',
    'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
  ].join('\n');
}

/**
 * 把安装脚本写成 .ps1（UTF-8 with BOM —— PowerShell 5.1 只有带 BOM 才把中文认成 UTF-8）。
 * 返回脚本路径，交给 `powershell.exe -File <path>` 执行（不用 -EncodedCommand）。
 */
function writeInstallPs(staging, installDir, exeName) {
  const file = path.join(path.dirname(staging), 'apply-update-' + Date.now() + '.ps1');
  fs.writeFileSync(file, '\uFEFF' + buildInstallPs(staging, installDir, exeName), 'utf8');
  return file;
}

module.exports = { extractZip, buildInstallPs, writeInstallPs, KEEP_DIRS };

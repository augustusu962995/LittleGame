'use strict';

/**
 * 生成 Windows 标准快捷方式（.lnk），不依赖 COM / PowerShell。
 * 结构参考 [MS-SHLLINK]：Header + LinkInfo(VolumeID + LocalBasePath) + StringData。
 *
 * ⚠ 已废弃：这里没有写 LinkTargetIDList，生成的部分 .lnk 双击会提示
 * 「没有应用程序与此操作的指定文件有关联」，而且带参数时字符串块会错位。
 * 需要快捷方式时请改用 Electron 的 shell.writeShortcutLink（见 admin/keygen/main.js
 * 的 --make-shortcut 分支），由 Windows 生成标准文件。此文件仅作历史参考保留。
 */

const fs = require('fs');
const path = require('path');

function u16(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n, 0);
  return b;
}
function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}
const iconv = (() => { try { return require('iconv-lite'); } catch { return null; } })();

function ansiZ(str) {
  const body = iconv ? iconv.encode(str, 'cp936') : Buffer.from(str, 'latin1');
  return Buffer.concat([body, Buffer.from([0])]);
}
function utf16Block(str) {
  const body = Buffer.from(str, 'utf16le');
  return Buffer.concat([u16(str.length), body]);
}

function buildLnk({ target, workingDir, icon, description, args }) {
  const HEADER_SIZE = 0x4c;
  const FLAG_HAS_LINK_INFO = 0x00000002;
  const FLAG_HAS_NAME = 0x00000004;
  const FLAG_HAS_WORKING_DIR = 0x00000010;
  const FLAG_HAS_ICON_LOCATION = 0x00000040;
  const FLAG_IS_UNICODE = 0x00000080;
  const FLAG_HAS_ARGUMENTS = 0x00000020;

  const flags = FLAG_HAS_LINK_INFO | FLAG_HAS_NAME | FLAG_HAS_WORKING_DIR |
    FLAG_HAS_ICON_LOCATION | FLAG_HAS_ARGUMENTS | FLAG_IS_UNICODE;

  const clsid = Buffer.from([
    0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46
  ]);

  const header = Buffer.concat([
    u32(HEADER_SIZE),
    clsid,
    u32(flags),
    u32(0x00000020), // FILE_ATTRIBUTE_ARCHIVE
    u32(0), u32(0),  // creation
    u32(0), u32(0),  // access
    u32(0), u32(0),  // write
    u32(0),          // file size
    u32(0),          // icon index
    u32(1),          // show command: normal
    u16(0),          // hotkey
    u16(0), u32(0), u32(0) // reserved
  ]);

  // ---- LinkInfo（使用 0x24 头，路径用 Unicode，避免中文乱码）
  const volumeLabel = ansiZ('');
  const volumeSerial = Number(process.env.LNK_VOLUME_SERIAL || 0x9e1a6584);
  const volumeIdBody = Buffer.concat([u32(3), u32(volumeSerial), u32(0x10), volumeLabel]);
  const volumeId = Buffer.concat([u32(volumeIdBody.length + 4), volumeIdBody]);

  const localBasePathAnsi = ansiZ(target);
  const commonSuffixAnsi = ansiZ('');
  const localBasePathUni = Buffer.concat([Buffer.from(target, 'utf16le'), u16(0)]);
  const commonSuffixUni = Buffer.concat([Buffer.from('', 'utf16le'), u16(0)]);

  const headerLen = 0x24;
  const volumeIdOffset = headerLen;
  const localBasePathOffset = volumeIdOffset + volumeId.length;
  const commonSuffixOffset = localBasePathOffset + localBasePathAnsi.length;
  const localBasePathUniOffset = commonSuffixOffset + commonSuffixAnsi.length;
  const commonSuffixUniOffset = localBasePathUniOffset + localBasePathUni.length;
  const linkInfoSize = commonSuffixUniOffset + commonSuffixUni.length;

  const linkInfo = Buffer.concat([
    u32(linkInfoSize),
    u32(headerLen),
    u32(1), // VolumeIDAndLocalBasePath
    u32(volumeIdOffset),
    u32(localBasePathOffset),
    u32(0), // no network relative link
    u32(commonSuffixOffset),
    u32(localBasePathUniOffset),
    u32(commonSuffixUniOffset),
    volumeId,
    localBasePathAnsi,
    commonSuffixAnsi,
    localBasePathUni,
    commonSuffixUni
  ]);

  // ---- StringData（顺序：NAME, RELATIVE_PATH, WORKING_DIR, ARGS, ICON）
  const strings = [];
  const hasName = !!description;
  const hasWorkDir = !!workingDir;
  const hasIcon = !!icon;
  const hasArgs = !!args;
  let count = 0;
  if (hasName) { strings.push(utf16Block(description)); count++; }
  if (hasWorkDir) { strings.push(utf16Block(workingDir)); count++; }
  if (hasArgs) { strings.push(utf16Block(args)); count++; }
  if (hasIcon) { strings.push(utf16Block(icon)); count++; }

  const stringData = Buffer.concat([u16(count), ...strings]);
  const terminator = u32(0);

  // 若某项为空，需从 flags 中去掉对应位
  let finalFlags = flags;
  if (!hasName) finalFlags &= ~FLAG_HAS_NAME;
  if (!hasWorkDir) finalFlags &= ~FLAG_HAS_WORKING_DIR;
  if (!hasArgs) finalFlags &= ~FLAG_HAS_ARGUMENTS;
  if (!hasIcon) finalFlags &= ~FLAG_HAS_ICON_LOCATION;
  const headerFixed = Buffer.from(header);
  headerFixed.writeUInt32LE(finalFlags >>> 0, 20);

  return Buffer.concat([headerFixed, linkInfo, stringData, terminator]);
}

function main() {
  const target = process.argv[2] || 'D:\\点游\\点游.exe';
  const outDir = process.argv[3];
  const buf = buildLnk({
    target,
    workingDir: path.dirname(target),
    icon: target + ',0',
    description: '点游 - 一站式游戏前端'
  });

  const outputs = [];
  if (outDir) outputs.push(outDir);
  const desktop = path.join(process.env.USERPROFILE || 'C:\\Users\\Administrator', 'Desktop');
  outputs.push(path.join(path.dirname(target), '点游.lnk'));
  outputs.push(path.join(desktop, '点游.lnk'));

  for (const out of outputs) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
    console.log('✔ 已生成 ' + out + ' (' + buf.length + ' 字节)');
  }
}

if (require.main === module) main();
module.exports = { buildLnk };

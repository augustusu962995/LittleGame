'use strict';

/**
 * RetroArch 金手指（.cht）读取与写入。
 * 只处理 RetroArch 的 cheats 目录，不碰模拟器其他文件。
 *
 * .cht 是纯文本，格式：
 *   cheat0_desc = "无限命"
 *   cheat0_code = "AAAA-BBBB"
 *   cheat0_enable = "true"
 * 系统会按核心显示名建子目录：cheats/Mesen/三只小猪.cht
 */

const fs = require('fs');
const path = require('path');

/** 归一化：去掉开头编号、空格、标点，便于“038 三只小猪”匹配“三只小猪” */
function normName(s) {
  return String(s || '')
    .replace(/^\s*\d+[\s._-]*/, '')
    .toLowerCase()
    .replace(/[\s_\-·:：,，.。!！?？'"“”‘’()（）\[\]【】+]/g, '');
}

/** 递归列出 cheats 目录下的 .cht（最多两层） */
function scanCht(root, depth = 0) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) {
      if (depth < 2) out.push(...scanCht(full, depth + 1));
    } else if (/\.cht$/i.test(e.name)) {
      out.push({
        file: full,
        name: e.name.replace(/\.cht$/i, ''),
        folder: path.basename(path.dirname(full))
      });
    }
  }
  return out;
}

/** 核心对应的 cheats 子目录名：优先复用已有目录（忽略大小写/空格） */
function coreFolderName(root, corePath) {
  const base = path.basename(String(corePath || ''))
    .replace(/_libretro\.dll$/i, '')
    .replace(/\.dll$/i, '');
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { /* 目录不存在时后面会创建 */ }
  const want = normName(base);
  const hit = dirs.find((d) => normName(d) === want);
  if (hit) return hit;
  // 没有现成目录就按“首字母大写”建一个，RetroArch 在 Windows 上不区分大小写
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'default';
}

/** 找到与游戏名匹配的金手指文件（跨核心目录搜索） */
function listCandidates({ cheatRoot, corePath, title }) {
  const files = scanCht(cheatRoot);
  const target = normName(title);
  const coreFolder = coreFolderName(cheatRoot, corePath);
  const coreKey = normName(coreFolder);

  const scored = [];
  for (const f of files) {
    const nb = normName(f.name);
    const sameCore = normName(f.folder) === coreKey;
    let score = 0;
    if (target && nb === target) score = 100;
    else if (target && nb.includes(target)) score = 80;
    else if (target && target.includes(nb) && nb.length >= 3) score = 60;
    else if (sameCore) score = 20;
    if (!score) continue;
    if (sameCore) score += 25;
    scored.push({ ...f, score, sameCore });
  }

  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
  return {
    coreFolder,
    candidates: scored.slice(0, 60).map((f) => ({
      file: f.file,
      name: f.name,
      folder: f.folder,
      sameCore: f.sameCore
    }))
  };
}

/** 读取 .cht 里的条目（只取 desc / enable） */
function parseCht(file) {
  const text = fs.readFileSync(file, 'utf8');
  const map = new Map();
  const get = (i) => {
    if (!map.has(i)) map.set(i, { index: i, desc: '', enabled: false });
    return map.get(i);
  };
  for (const line of text.split(/\r?\n/)) {
    let m = /^cheat(\d+)_desc\s*=\s*"(.*)"\s*$/.exec(line);
    if (m) { get(Number(m[1])).desc = m[2]; continue; }
    m = /^cheat(\d+)_enable\s*=\s*"(true|false)"/i.exec(line);
    if (m) { get(Number(m[1])).enabled = m[2].toLowerCase() === 'true'; }
  }
  return [...map.values()]
    .filter((c) => c.desc)
    .sort((a, b) => a.index - b.index)
    .slice(0, 300);
}

/**
 * 保存勾选结果，并写成“当前核心 + ROM 名”的 cht，RetroArch 加载时会自动读取。
 * 原金手指文件不动。
 */
function saveCht({ srcFile, enables, cheatRoot, coreFolder, romBase }) {
  const text = fs.readFileSync(srcFile, 'utf8');
  const lines = text.split(/\r?\n/).map((line) => {
    const m = /^cheat(\d+)_enable\s*=\s*"([^"]*)"/i.exec(line);
    if (!m) return line;
    const i = Number(m[1]);
    if (!(i in enables)) return line;
    return `cheat${i}_enable = "${enables[i] ? 'true' : 'false'}"`;
  });
  const dir = path.join(cheatRoot, coreFolder);
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, `${romBase}.cht`);
  fs.writeFileSync(dst, lines.join('\r\n'), 'utf8');
  return dst;
}

module.exports = { normName, scanCht, coreFolderName, listCandidates, parseCht, saveCht };

'use strict';

/**
 * 生成随包的 Steam 名称索引（供离线「按名字找海报」用）。
 *
 *   node build/make-applist.js            # 默认读 ../_applist_src.json
 *   node build/make-applist.js 源文件.json
 *
 * 源文件来自 https://github.com/dgibbs64/SteamCMD-AppID-List （每日更新）：
 *   https://gcore.jsdelivr.net/gh/dgibbs64/SteamCMD-AppID-List@master/steamcmd_appid.json
 *
 * 输出 assets/steam-applist.json.gz（约 1.8MB，gzip 的 [[appid,"name"],...]）。
 * 之所以自己存一份：Steam 的搜索接口和 api.steampowered.com 在国内大多连不上，
 * 但图片 CDN（cdn.cloudflare.steamstatic.com）是通的——有了名字到 appid 的映射，
 * 找封面就完全不依赖任何被墙的搜索接口。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SRC = process.argv[2] || path.join(ROOT, '_applist_src.json');
const OUT = path.join(ROOT, 'assets', 'steam-applist.json.gz');

if (!fs.existsSync(SRC)) {
  console.error('✖ 找不到源文件：' + SRC);
  console.error('  先下载：curl -L -o _applist_src.json "https://gcore.jsdelivr.net/gh/dgibbs64/SteamCMD-AppID-List@master/steamcmd_appid.json"');
  process.exit(1);
}

const json = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const apps = (json && json.applist && json.applist.apps) || (Array.isArray(json) ? json : []);

// 明显不是游戏、搜出来只会干扰匹配的条目
const SKIP = /(dedicated server|^steam$|^steam client|steamworks|sdk$|soundtrack|playtest|^beta\b|workshop|test app|^dlc |\bdemo$|^demo\b)/i;

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const seen = new Set();
const out = [];

for (const it of apps) {
  const id = Number(it && it.appid);
  const name = String((it && it.name) || '').replace(/\s+/g, ' ').trim();
  if (!id || id <= 0) continue;
  if (name.length < 2 || name.length > 90) continue;
  if (!/[a-z]/i.test(name)) continue;
  if (SKIP.test(name)) continue;
  const key = norm(name);
  if (!key || seen.has(key)) continue;
  seen.add(key);
  out.push([id, name]);
}

out.sort((a, b) => a[0] - b[0]);
const body = JSON.stringify(out);
const gz = zlib.gzipSync(Buffer.from(body, 'utf8'), { level: 9 });

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, gz);

console.log(`▶ 源条目 ${apps.length}，保留 ${out.length}`);
console.log(`▶ 已写 ${path.relative(ROOT, OUT)}  ${(gz.length / 1048576).toFixed(2)} MB（未压缩 ${(body.length / 1048576).toFixed(2)} MB）`);

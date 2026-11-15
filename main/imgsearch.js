'use strict';

/**
 * 用必应图片搜索兜底找封面。
 *
 * 为什么走搜索结果而不是游戏数据库：Steam 搜索接口、IGDB、Bangumi 在国内
 * 大多连不上，但 cn.bing.com 一直是通的（0.2 秒内返回）。
 * 只要拿到「游戏名 + boxart」的图片结果，再按尺寸/比例筛出竖版海报，
 * 就是一张能用的封面。
 *
 * 关键在筛：搜「魂斗罗 封面」会返回一大堆汉字字形图，所以
 *   1) 优先用英文名 + boxart 查（结果几乎都是真封面）
 *   2) 宽 ≥ 260、高宽比在 1.05~1.95 之间才算竖版海报
 *   3) 下载后按真实像素再验一遍，别信搜索页给的信息
 */

const { spawn } = require('child_process');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

let curlBin = null;
function resolveCurl() {
  if (curlBin !== null) return curlBin;
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  for (const bin of [path.join(sysRoot, 'System32', 'curl.exe'), 'curl']) {
    try {
      const r = require('child_process').spawnSync(bin, ['--version'], { windowsHide: true, timeout: 4000 });
      if (r.status === 0) { curlBin = bin; return curlBin; }
    } catch { /* 继续试 */ }
  }
  curlBin = false;
  return curlBin;
}

/** 带 UA / Referer 的 GET，返回 Buffer（失败返回 null） */
function httpGet(url, { timeoutMs = 8000, referer = '', maxBytes = 6 * 1024 * 1024 } = {}) {
  const bin = resolveCurl();
  if (!bin) return Promise.resolve(null);
  return new Promise((resolve) => {
    const args = ['-sS', '-L', '--ssl-no-revoke', '--max-time', String(Math.ceil(timeoutMs / 1000)),
      '-A', UA, '-w', '\n__HTTP__%{http_code}'];
    if (referer) args.push('-H', 'Referer: ' + referer);
    args.push(url);
    const child = spawn(bin, args, { windowsHide: true });
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    child.stdout.on('data', (c) => {
      chunks.push(c);
      size += c.length;
      if (size > maxBytes) { try { child.kill(); } catch { /* noop */ } }
    });
    child.stderr.on('data', () => {});
    child.on('close', () => {
      const raw = Buffer.concat(chunks);
      const text = raw.toString('binary');
      const m = text.match(/\n__HTTP__(\d{3})$/);
      const status = m ? Number(m[1]) : 0;
      if (status !== 200) return finish(null);
      finish(Buffer.from(text.slice(0, text.lastIndexOf('\n__HTTP__')), 'binary'));
    });
    child.on('error', () => finish(null));
    setTimeout(() => { try { child.kill(); } catch { /* noop */ } finish(null); }, timeoutMs + 2000);
  });
}

/** 从图片文件头读出真实宽高（jpeg / png / gif / webp） */
function imageSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), type: 'png' };
  }
  if (buf.toString('ascii', 0, 3) === 'GIF') {
    return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8), type: 'gif' };
  }
  if (buf[0] === 0xFF && buf[1] === 0xD8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xFF) { i += 1; continue; }
      const marker = buf[i + 1];
      if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      const isSof = marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
      if (isSof && i + 9 < buf.length) {
        return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5), type: 'jpeg' };
      }
      i += 2 + len;
    }
    return null;
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const fmt = buf.toString('ascii', 12, 16);
    if (fmt === 'VP8X' && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { w, h, type: 'webp' };
    }
    if (fmt === 'VP8 ' && buf.length >= 30) {
      return { w: buf.readUInt16LE(26) & 0x3FFF, h: buf.readUInt16LE(28) & 0x3FFF, type: 'webp' };
    }
  }
  return null;
}

/** 从必应图片搜索结果页里抠出原图地址（按结果顺序） */
function parseBingUrls(html) {
  const text = String(html || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");
  const out = [];
  const re = /"murl":"(https?:\/\/[^"]+)"/g;
  let m;
  while ((m = re.exec(text))) {
    const url = m[1].replace(/\\\//g, '/');
    if (!/\.(jpe?g|png|webp)(\?|$)/i.test(url)) continue;
    if (out.includes(url)) continue;
    out.push(url);
    if (out.length >= 24) break;
  }
  return out;
}

async function bingImageUrls(query, timeoutMs = 9000) {
  // 必应自带「竖版 + 大图」筛选：不加的话搜「魂斗罗 封面」会返回一堆汉字字形图，
  // 加上之后第一条基本就是正经游戏封面
  const qft = encodeURIComponent('+filterui:aspect-tall+filterui:imagesize-large');
  const url = `https://cn.bing.com/images/search?q=${encodeURIComponent(query)}&qft=${qft}&form=IRFLTR&first=1`;
  const buf = await httpGet(url, { timeoutMs, maxBytes: 3 * 1024 * 1024 });
  if (!buf) return [];
  const urls = parseBingUrls(buf.toString('utf8'));
  // 万一筛选后没结果，退回普通搜索再试一次
  if (urls.length) return urls;
  const plain = `https://cn.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2&first=1`;
  const buf2 = await httpGet(plain, { timeoutMs, maxBytes: 3 * 1024 * 1024 });
  return buf2 ? parseBingUrls(buf2.toString('utf8')) : [];
}

/** 竖版海报的判定：够宽、够竖、别是图标/手机壁纸 */
function looksLikeCover(size) {
  if (!size || !size.w || !size.h) return false;
  if (size.w < 260) return false;
  const ratio = size.h / size.w;
  // 1.72 上限挡掉 16:9 手机壁纸（1.78），游戏封面一般在 1.2~1.6
  if (ratio < 1.02 || ratio > 1.72) return false;
  return true;
}

/**
 * 按若干查询词依次搜图，返回第一张合格的封面。
 * 每个查询词把前几张图并发下来（单张超时 5 秒），谁先合格用谁，
 * 避免顺序下载时被一个慢站拖到十几秒。
 *
 * @param {string[]} queries 由好到差的查询词
 * @param {{perQuery?:number, timeoutMs?:number, budgetMs?:number}} opts
 * @returns {Promise<{buffer:Buffer,w:number,h:number,url:string,query:string}|null>}
 */
async function searchCover(queries, { perQuery = 3, timeoutMs = 5000, budgetMs = 22000 } = {}) {
  const started = Date.now();
  for (const q of queries) {
    if (Date.now() - started > budgetMs) break;
    const term = String(q || '').trim();
    if (!term) continue;
    const urls = (await bingImageUrls(term, 9000)).slice(0, perQuery);
    if (!urls.length) continue;

    const tasks = urls.map((url, idx) => httpGet(url, {
      timeoutMs, referer: 'https://cn.bing.com/', maxBytes: 3 * 1024 * 1024
    }).then((buf) => ({ idx, url, buf })));

    const settled = await Promise.all(tasks);
    // 按搜索结果顺序挑，别让后面的图抢了更相关的那张
    settled.sort((a, b) => a.idx - b.idx);
    for (const item of settled) {
      if (!item.buf || item.buf.length < 6 * 1024) continue;
      const size = imageSize(item.buf);
      if (!looksLikeCover(size)) continue;
      return { buffer: item.buf, w: size.w, h: size.h, url: item.url, query: term };
    }
  }
  return null;
}

/** 组装查询词：英文名优先（结果更干净），再退中文名 */
function buildQueries({ title, titleEn, extra }) {
  const out = [];
  const push = (s) => {
    const t = String(s || '').trim();
    if (t && t.length >= 2 && !out.includes(t)) out.push(t);
  };
  const en = titleEn && !/[\u4e00-\u9fa5]/.test(titleEn) ? titleEn : null;
  if (en) {
    push(`${en} boxart`);
    push(`${en} game cover`);
  }
  const cn = String(title || '').trim();
  if (cn) {
    if (!/[\u4e00-\u9fa5]/.test(cn)) push(`${cn} boxart`);
    push(`${cn} 游戏封面`);
    push(`${cn} 海报`);
  }
  if (extra) push(extra);
  return out.slice(0, 5);
}

module.exports = { searchCover, buildQueries, parseBingUrls, imageSize, looksLikeCover, httpGet };

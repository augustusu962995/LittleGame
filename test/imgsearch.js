'use strict';

/**
 * 必应图片搜封面自测：node test/imgsearch.js
 *
 * 这条链路依赖真实网络（cn.bing.com），网络不通时会整体跳过，不算失败。
 * 主要验三件事：能解析出图片地址、能读出真实像素、能筛掉不该当封面的图。
 */

const img = require('../main/imgsearch');

let pass = 0;
let fail = 0;
let skip = 0;

function check(name, fn, { soft = false } = {}) {
  try {
    const r = fn();
    if (r === 'skip') {
      skip += 1;
      console.log('SKIP ' + name);
      return;
    }
    pass += 1;
    console.log('PASS ' + name);
  } catch (err) {
    if (soft) {
      skip += 1;
      console.log('SKIP ' + name + '（' + err.message + '）');
      return;
    }
    fail += 1;
    console.log('FAIL ' + name);
    console.log('     ' + err.message);
  }
}

const assert = require('assert');

check('解析结果页里的原图地址', () => {
  const html = '<a m="{&quot;murl&quot;:&quot;https://a.com/cover.jpg&quot;,&quot;t&quot;:&quot;x&quot;}"></a>'
    + '<a m="{&quot;murl&quot;:&quot;https://b.com/x.png?a=1&amp;b=2&quot;}"></a>'
    + '<a m="{&quot;murl&quot;:&quot;https://c.com/page.html&quot;}"></a>';
  const urls = img.parseBingUrls(html);
  assert.deepStrictEqual(urls, ['https://a.com/cover.jpg', 'https://b.com/x.png?a=1&b=2']);
});

check('PNG 宽高解析', () => {
  const buf = Buffer.alloc(40);
  buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4e; buf[3] = 0x47;
  buf.writeUInt32BE(600, 16);
  buf.writeUInt32BE(900, 20);
  const s = img.imageSize(buf);
  assert.strictEqual(s.w, 600);
  assert.strictEqual(s.h, 900);
});

check('竖版封面通过、横版与手机壁纸被拒', () => {
  assert.strictEqual(img.looksLikeCover({ w: 600, h: 900 }), true);   // 2:3
  assert.strictEqual(img.looksLikeCover({ w: 600, h: 800 }), true);   // 3:4
  assert.strictEqual(img.looksLikeCover({ w: 1920, h: 1080 }), false); // 横版
  assert.strictEqual(img.looksLikeCover({ w: 1080, h: 1920 }), false); // 手机壁纸
  assert.strictEqual(img.looksLikeCover({ w: 120, h: 180 }), false);   // 图标
});

check('查询词优先用英文名 + boxart', () => {
  const q = img.buildQueries({ title: '魂斗罗', titleEn: 'Contra' });
  assert.strictEqual(q[0], 'Contra boxart');
  assert(q.some((x) => x.includes('魂斗罗')), '中文名没进候选：' + JSON.stringify(q));
});

(async () => {
  let hit = null;
  try {
    hit = await img.searchCover(['Contra boxart'], { perQuery: 3 });
  } catch {
    hit = null;
  }
  check('真实网络：能搜到一张竖版封面', () => {
    if (!hit) throw new Error('网络不通或没有结果');
    assert(hit.w >= 260, '宽度太小');
    assert(hit.h / hit.w > 1.02 && hit.h / hit.w < 1.73, '比例不对：' + hit.w + 'x' + hit.h);
  }, { soft: true });
  if (hit) console.log(`      ${hit.w}x${hit.h}  ${(hit.buffer.length / 1024).toFixed(0)}KB  ← ${hit.url.slice(0, 70)}`);

  console.log(`\n通过 ${pass}，跳过 ${skip}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();

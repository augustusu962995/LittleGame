'use strict';

/**
 * workbuddy.host 的分享链接要求每个资源 URL 都带 ?sharecode=...，
 * 否则返回 403「链接不完整」——官网图片全挂、使用说明页打不开。
 * 发版时给站内所有相对 src/href 补上；幂等，已带的会跳过。
 *
 *   node build/fix-site-links.js
 *   require('./fix-site-links').fixSiteLinks(siteDir, log)
 */
const fs = require('fs');
const path = require('path');

const SHARE_CODE = 'ZFC5Y6GK34';
const PAGES = ['index.html', 'guide.html'];

function fixSiteLinks(siteDir, log) {
  const say = typeof log === 'function' ? log : () => {};
  let changed = 0;
  for (const name of PAGES) {
    const p = path.join(siteDir, name);
    if (!fs.existsSync(p)) continue;
    const before = fs.readFileSync(p, 'utf8');
    const after = before.replace(/(src|href)="([^"]+)"/g, (m, attr, url) => {
      if (/^(https?:|mailto:|#|data:)/.test(url) || url.includes('sharecode=')) return m;
      const [file, hash] = url.split('#');
      const sep = file.includes('?') ? '&' : '?';
      return `${attr}="${file}${sep}sharecode=${SHARE_CODE}${hash ? '#' + hash : ''}"`;
    });
    if (after !== before) {
      fs.writeFileSync(p, after, 'utf8');
      changed += 1;
      say(`  已给 ${name} 的站内链接补 sharecode`);
    }
  }
  return changed;
}

if (require.main === module) {
  const dir = path.join(__dirname, '..', 'dianyou-site');
  const n = fixSiteLinks(dir, console.log);
  console.log(n ? '✔ 完成' : '✔ 无需修改（链接已带 sharecode）');
}

module.exports = { fixSiteLinks, SHARE_CODE };

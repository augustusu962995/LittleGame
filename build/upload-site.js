'use strict';

/**
 * 官网静态文件同步到 COS（同 Bucket 根目录，覆盖同名文件）：
 *   node build/upload-site.js            # 全量同步 dianyou-site/
 *   node build/upload-site.js --dry      # 只列出要传的文件
 *
 * HTML / TXT 统一带 charset=utf-8 的 Content-Type，
 * 这样浏览器打开「使用说明.txt」再也不会按系统编码渲染成乱码。
 */

const fs = require('fs');
const path = require('path');
const COS = require('cos-nodejs-sdk-v5');

const ROOT = path.join(__dirname, '..');
const CONF_FILE = path.join(ROOT, '.cos.json');
const SITE = path.join(ROOT, 'dianyou-site');

const dry = process.argv.includes('--dry');

if (!process.argv.includes('--force-cos')) {
  console.error('✖ 已停用：官网静态文件不再同步到腾讯云 COS。官网在 WorkBuddy 发布站更新；');
  console.error('  发版请用 node build/publish-gitee.js <版本号>。确需临时同步请加 --force-cos。');
  process.exit(1);
}

if (!fs.existsSync(CONF_FILE)) {
  console.error('✖ 缺少 .cos.json');
  process.exit(1);
}
const conf = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8'));
const BUCKET = conf.bucket;
const REGION = conf.region;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip'
};

function walk(dir, base) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...walk(full, base));
    else out.push({ local: full, key: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

const files = walk(SITE, SITE).filter((f) => MIME[path.extname(f.local).toLowerCase()]);

console.log(`▶ 共 ${files.length} 个文件，目标 bucket=${BUCKET} region=${REGION}`);
for (const f of files) {
  const size = fs.statSync(f.local).size;
  console.log(`  ${f.key}  (${size} B)`);
}
if (dry) process.exit(0);

const cos = new COS({
  SecretId: conf.secretId,
  SecretKey: conf.secretKey,
  Proxy: process.env.HTTPS_PROXY || process.env.https_proxy || undefined
});

function put(f) {
  return new Promise((resolve, reject) => {
    cos.putObject({
      Bucket: BUCKET,
      Region: REGION,
      Key: f.key,
      Body: fs.createReadStream(f.local),
      ContentLength: fs.statSync(f.local).size,
      ContentType: MIME[path.extname(f.local).toLowerCase()] || 'application/octet-stream'
    }, (err) => (err ? reject(err) : resolve()));
  });
}

(async () => {
  let fail = 0;
  for (const f of files) {
    const t0 = Date.now();
    try {
      await put(f);
      console.log(`  ✔ ${f.key}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (err) {
      fail += 1;
      console.error(`  ✖ ${f.key}  ${err.message || err}`);
    }
  }
  if (fail) {
    console.error(`✖ ${fail} 个文件上传失败`);
    process.exit(1);
  }
  console.log('\n✔ 官网已同步。下载地址保持不变，刷新页面即可看到新内容。');
})();

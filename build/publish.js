'use strict';

/**
 * 一条命令发版：打包 → 上传腾讯云 COS → 改 update.json / 官网下载链接。
 *
 *   node build/publish.js 1.17.5
 *   node build/publish.js 1.17.5 --skip-build     # 包已经打好，只上传 + 改清单
 *   node build/publish.js 1.17.5 --dry             # 只打印要做什么，不真上传
 *
 * 密钥放在项目根目录的 .cos.json（自己填，别提交到任何仓库）：
 *   {
 *     "secretId": "AKIDxxxxxxxx",
 *     "secretKey": "xxxxxxxx",
 *     "bucket": "dianyou-1529316372",
 *     "region": "ap-beijing"
 *   }
 *
 * 上传用官方 SDK（cos-nodejs-sdk-v5），会自动走 HTTPS_PROXY，141MB 一般十几秒。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const COS = require('cos-nodejs-sdk-v5');

const ROOT = path.join(__dirname, '..');
const CONF_FILE = path.join(ROOT, '.cos.json');
const SITE = path.join(ROOT, 'dianyou-site');

const args = process.argv.slice(2);
const version = (args.find((a) => /^\d+\.\d+\.\d+$/.test(a)) || '').trim();
const skipBuild = args.includes('--skip-build');
const dry = args.includes('--dry');

function die(msg) {
  console.error('✖ ' + msg);
  process.exit(1);
}

if (!version) die('用法：node build/publish.js 1.17.5');
// 2026-11-15 起发版改走 Gitee，避免有人误把新版本又传到腾讯云
if (!args.includes('--force-cos')) {
  die('已停用：现在发版请用 node build/publish-gitee.js ' + version +
      '（Gitee Release + 分卷）。确需临时传腾讯云，加 --force-cos。');
}
if (!fs.existsSync(CONF_FILE)) {
  die('缺少 .cos.json。在项目根目录新建这个文件，填 secretId / secretKey / bucket / region。');
}

const conf = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8'));
for (const k of ['secretId', 'secretKey', 'bucket', 'region']) {
  if (!conf[k]) die('.cos.json 里缺少 ' + k);
}

const BUCKET = conf.bucket;
const REGION = conf.region;
const HOST = `${BUCKET}.cos.${REGION}.myqcloud.com`;
const KEY = `dianyou-${version}-win64.zip`;
const URL = `https://${HOST}/${KEY}`;
const ZIP = path.join(ROOT, '..', 'dianyou-' + version + '-win64.zip');
const ZIP_LOCAL = path.resolve('D:/dianyou-' + version + '-win64.zip');

const cos = new COS({
  SecretId: conf.secretId,
  SecretKey: conf.secretKey,
  Proxy: process.env.HTTPS_PROXY || process.env.https_proxy || undefined
});

function putObject(file, size) {
  return new Promise((resolve, reject) => {
    let lastPct = -1;
    cos.putObject({
      Bucket: BUCKET,
      Region: REGION,
      Key: KEY,
      Body: fs.createReadStream(file),
      ContentLength: size,
      ContentType: 'application/zip',
      onProgress: (p) => {
        const pct = Math.floor((p.percent || 0) * 100);
        if (pct >= lastPct + 10) {
          lastPct = pct;
          process.stdout.write(`  ${pct}%\n`);
        }
      }
    }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

function headObject() {
  return new Promise((resolve, reject) => {
    cos.headObject({ Bucket: BUCKET, Region: REGION, Key: KEY }, (err, data) => {
      if (err) reject(err);
      else resolve({ size: Number(data.headers['content-length']) || 0 });
    });
  });
}

function build() {
  console.log('▶ 打包（约 2 分钟）…');
  execFileSync(process.execPath, [path.join(__dirname, 'package.js')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: Object.assign({}, process.env, { CODEBUDDY_SAFE_DELETE_ENABLED: '0' })
  });
  console.log('▶ 整理分享目录…');
  execFileSync(process.execPath, [path.join(__dirname, 'make-share.js')], {
    cwd: ROOT, stdio: 'inherit',
    env: Object.assign({}, process.env, { CODEBUDDY_SAFE_DELETE_ENABLED: '0' })
  });
  execFileSync(process.execPath, [path.join(__dirname, 'finish-share.js')], {
    cwd: ROOT, stdio: 'inherit',
    env: Object.assign({}, process.env, { CODEBUDDY_SAFE_DELETE_ENABLED: '0' })
  });
  console.log('▶ 压缩…');
  execFileSync('python', [path.join(__dirname, 'zip-share.py'), version, ZIP_LOCAL], {
    cwd: ROOT, stdio: 'inherit'
  });
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest('hex');
}

async function main() {
  if (!skipBuild) build();

  const zip = fs.existsSync(ZIP_LOCAL) ? ZIP_LOCAL : (fs.existsSync(ZIP) ? ZIP : '');
  if (!zip) die('找不到安装包：' + ZIP_LOCAL);
  const size = fs.statSync(zip).size;
  const hash = sha256(zip);
  console.log(`▶ 安装包 ${path.basename(zip)}  ${size} 字节  ${(size / 1048576).toFixed(1)} MB`);
  console.log('  sha256 ' + hash);

  if (dry) {
    console.log('\n[dry] 将要上传到 ' + URL);
    return;
  }

  console.log('▶ 上传到 COS…');
  const t0 = Date.now();
  try {
    await putObject(zip, size);
  } catch (err) {
    const code = (err && err.error && (err.error.Code || err.error.code)) || err.statusCode || '';
    die('上传失败：' + code + ' ' + (err.message || ''));
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`  上传完成，用时 ${secs}s，平均 ${(size / 1048576 / Number(secs)).toFixed(1)} MB/s`);

  let check;
  try {
    check = await headObject();
  } catch (err) {
    die('上传后校验失败：' + (err.message || err));
  }
  if (check.size !== size) die(`大小对不上：远端 ${check.size}，本地 ${size}`);
  console.log('  远端校验通过：' + check.size + ' 字节');

  // 更新清单
  const upFile = path.join(SITE, 'update.json');
  const up = JSON.parse(fs.readFileSync(upFile, 'utf8'));
  up.version = version;
  up.date = new Date().toISOString().slice(0, 10);
  up.url = URL;
  up.size = size;
  fs.writeFileSync(upFile, JSON.stringify(up, null, 2) + '\n', 'utf8');
  console.log('  已写 update.json：v' + version);

  // 官网下载链接
  const html = path.join(SITE, 'index.html');
  let s = fs.readFileSync(html, 'utf8');
  s = s.replace(new RegExp(`点游 v\\d+\\.\\d+\\.\\d+ · Windows 64 位`), `点游 v${version} · Windows 64 位`);
  s = s.replace(/https:\/\/[a-z0-9.-]+\.cos\.[a-z0-9-]+\.myqcloud\.com\/dianyou-[\d.]+-win64\.zip/g, URL);
  fs.writeFileSync(html, s, 'utf8');
  console.log('  已更新官网下载链接');

  console.log('\n✔ 完成。下一步：把官网发布一次（链接不变）。');
  console.log('  下载地址：' + URL);
  console.log('  sha256  ' + hash);
}

main().catch((err) => die(err && err.message ? err.message : String(err)));

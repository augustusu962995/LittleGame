'use strict';

/**
 * 官网同步：把 dianyou-site 部署到 Cloudflare Pages，并验证正式域名版本
 *
 *   node build/deploy-cf/sync-site.js            # 用官网源文件里的版本
 *   node build/deploy-cf/sync-site.js 1.20.12    # 指定期望版本，先校验一致再部署
 *   node build/deploy-cf/sync-site.js --check    # 只检查版本一致性，不部署
 *
 * 设计要点：
 * 1. 先比对「软件版本」「官网 index.html 版本」「update.json 版本」三者一致，
 *    不一致就直接报错退出——防止软件发了新版、官网还停在旧版。
 * 2. 部署走 deploy.sh，里面用 --branch=main 更新 Production 环境（正式域名），
 *    曾因漏这个参数只传到预览别名，正式域名纹丝不动。
 * 3. 部署后 curl 正式域名 + www + update.json 三处验证版本真的生效。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SITE = path.join(ROOT, 'dianyou-site');
const INDEX = path.join(SITE, 'index.html');
const UPDATE_JSON = path.join(SITE, 'update.json');
const PKG = path.join(ROOT, 'package.json');
const DEPLOY_SH = path.join(__dirname, 'deploy.sh');
const DOMAIN = 'https://diangame.online';

const args = process.argv.slice(2);
const expected = (args.find((a) => /^\d+\.\d+\.\d+$/.test(a)) || '').trim();
const checkOnly = args.includes('--check');

function die(msg) { console.error('✖ ' + msg); process.exit(1); }
function log(msg) { console.log(msg); }

function readVer() {
  const pkg = JSON.parse(fs.readFileSync(PKG, 'utf8'));
  const idx = fs.readFileSync(INDEX, 'utf8');
  const upd = JSON.parse(fs.readFileSync(UPDATE_JSON, 'utf8'));
  const idxMatch = idx.match(/v(\d+\.\d+\.\d+)/);
  return {
    software: pkg.version,
    index: idxMatch ? idxMatch[1] : '',
    update: upd.version || ''
  };
}

function curl(url) {
  try {
    return execFileSync('curl', ['-sSL', '--max-time', '30', url],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  } catch (err) {
    return (err.stdout || '').toString();
  }
}

function main() {
  if (!fs.existsSync(INDEX) || !fs.existsSync(UPDATE_JSON)) die('找不到官网源文件 dianyou-site/');
  const v = readVer();
  log('=== 官网同步 ===');
  log('  软件版本: ' + v.software);
  log('  首页版本: ' + v.index);
  log('  update.json: ' + v.update);

  // 三者一致性校验
  const want = expected || v.software;
  const problems = [];
  if (v.index !== want) problems.push(`首页 index.html 是 ${v.index}，期望 ${want}`);
  if (v.update !== want) problems.push(`update.json 是 ${v.update}，期望 ${want}`);
  if (v.software !== want) problems.push(`软件 package.json 是 ${v.software}，期望 ${want}`);
  if (problems.length) {
    log('');
    log('版本不一致，拒绝部署：');
    problems.forEach((p) => log('  - ' + p));
    die('请先把 dianyou-site/ 里的版本号同步到 ' + want + ' 再部署');
  }
  log('  ✓ 版本一致: ' + want);

  if (checkOnly) { log('\n[--check] 仅检查，不部署'); return; }

  // 检查 Cloudflare 登录态（.bin/wrangler 是 bash 脚本，Windows 下要经 bash 执行）
  log('\n▶ 检查 Cloudflare 登录…');
  let whoOut = '';
  let whoOk = false;
  try {
    whoOut = execFileSync('bash',
      ['-c', '"' + path.join(__dirname, 'node_modules', '.bin', 'wrangler').replace(/\\/g, '/') + '" whoami'],
      { cwd: __dirname, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
    whoOk = /logged in/i.test(whoOut);
  } catch (err) {
    whoOut = (err.stdout || '').toString();
    whoOk = /logged in/i.test(whoOut);
  }
  if (!whoOk) {
    die('Cloudflare 未登录，请在 build/deploy-cf 目录跑 wrangler login');
  }
  const email = (whoOut.match(/email\s+([\w@.-]+)/) || [])[1] || '';
  log('  ✓ 已登录' + (email ? '：' + email : ''));

  // 部署
  log('\n▶ 部署到 Cloudflare Pages…');
  const dep = spawnSync('bash', [DEPLOY_SH], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
  if (dep.status !== 0) {
    log(dep.stdout || '');
    die('部署失败：' + String(dep.stderr || '').slice(0, 300));
  }
  log('  ✓ 部署完成');

  // 验证正式域名
  log('\n▶ 验证正式域名…');
  let ok = true;
  const home = curl(DOMAIN + '/');
  const www = curl(DOMAIN.replace('://', '://www.') + '/');
  const updRaw = curl(DOMAIN + '/update.json');
  const re = new RegExp('v' + want.replace(/\./g, '\\.'));
  [[home, '首页'], [www, 'www']].forEach(([html, label]) => {
    const hit = re.test(html);
    log('  ' + label + ': ' + (hit ? '✓ ' + want : '✗ 版本不符'));
    if (!hit) ok = false;
  });
  let updHit = false;
  try { updHit = JSON.parse(updRaw).version === want; } catch {}
  log('  update.json: ' + (updHit ? '✓ ' + want : '✗ 版本不符'));
  if (!updHit) ok = false;

  if (!ok) die('部署后验证失败：正式域名版本未更新，检查 deploy.sh 是否用 --branch=main');
  log('\n✔ 官网已同步到 ' + want + '：' + DOMAIN);
}

main();

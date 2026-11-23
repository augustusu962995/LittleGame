'use strict';

/**
 * 点游（Rust 版）一键发版
 *
 *   node build/publish-gitee-tauri.js 1.20.0               # 打包 → 分卷 → 建 Release → 传附件 → 推源码
 *   node build/publish-gitee-tauri.js 1.20.0 --skip-build   # 包已打好，只上传
 *   node build/publish-gitee-tauri.js 1.20.0 --no-push      # 不推源码
 *   node build/publish-gitee-tauri.js 1.20.0 --skip-site    # 不同步官网（Cloudflare 没登录时）
 *   node build/publish-gitee-tauri.js 1.20.0 --dry          # 只打印计划
 *
 * 发版成功后会自动调用 build/deploy-cf/sync-site.js 同步官网，
 * 保证软件版本、官网首页、update.json 三者始终一致。
 *
 * 对外命名统一为「点游」，与旧版共用同一套 zip 名 / tag / 目录：
 * - zip：dianyou-{version}-win64.zip
 * - tag：v{version}，Release 名：点游 v{version}
 * - **不改 update.json**：避免老用户自动更新时被覆盖数据（如需升级请手动下载）
 * - 源码推送包含 tauri-app/（target 等构建产物已忽略）
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CONF_FILE = path.join(ROOT, '.gitee.json');
const OUT_DIR = path.join(ROOT, 'build', 'gitee-out-tauri');
const SHARE = path.join(ROOT, 'build', 'share', '点游');

const args = process.argv.slice(2);
const version = (args.find((a) => /^\d+\.\d+\.\d+$/.test(a)) || '').trim();
const skipBuild = args.includes('--skip-build');
const noPush = args.includes('--no-push');
const skipSite = args.includes('--skip-site');
const dry = args.includes('--dry');
const PART_SIZE = 90 * 1024 * 1024;

function die(msg) { console.error('✖ ' + msg); process.exit(1); }
function log(msg) { console.log(msg); }

if (!version) die('用法：node build/publish-gitee-tauri.js 1.20.0');
if (!fs.existsSync(CONF_FILE)) die('缺少 .gitee.json');
const conf = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8'));
if (!conf.token) die('.gitee.json 里缺少 token');
const branch = conf.branch || 'master';
const TOKEN = conf.token;
const API = 'https://gitee.com/api/v5';
const TAG = `v${version}`;
const ZIP_NAME = `dianyou-${version}-win64.zip`;

/* ---------------------------------------------------------------- Gitee API */
function curl(extra, timeout) {
  try {
    return execFileSync('curl', ['-sS', '--max-time', String(timeout || 60), ...extra],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    return (err.stdout || '').toString();
  }
}
function apiGet(p, timeout) {
  const sep = p.includes('?') ? '&' : '?';
  const raw = curl([`${API}${p}${sep}access_token=${encodeURIComponent(TOKEN)}`], timeout);
  try { return JSON.parse(raw); } catch { return null; }
}
function apiJson(method, p, obj, timeout) {
  const f = path.join(OUT_DIR, '_payload.json');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj), 'utf8');
  const sep = p.includes('?') ? '&' : '?';
  const raw = curl(['-X', method,
    '-H', 'Content-Type: application/json; charset=utf-8',
    '--data-binary', '@' + f.replace(/\\/g, '/'),
    `${API}${p}${sep}access_token=${encodeURIComponent(TOKEN)}`], timeout || 120);
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}
function apiPostFile(p, filePath, fieldName, timeout) {
  const f = filePath.replace(/\\/g, '/');
  const raw = curl(['-X', 'POST',
    '-F', `access_token=${TOKEN}`,
    '-F', `${fieldName}=@${f};type=application/octet-stream`,
    `${API}${p}`], timeout || 900);
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}

function ensureRepo() {
  const me = apiGet('/user');
  if (!me || !me.login) die('令牌无效：' + JSON.stringify(me).slice(0, 200));
  const owner = conf.owner || me.login;
  const repo = conf.repo || 'dianyou';
  const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const info = apiGet(repoPath);
  if (!info || info.message) die('仓库不存在：' + owner + '/' + repo);
  if (info.private) die('仓库是私有的，Release 附件无法匿名下载');
  log(`▶ Gitee ${owner}/${repo}`);
  return { owner, repo };
}

/* ---------------------------------------------------------------- 打包 */
function build() {
  log('▶ 生成分享目录…');
  execFileSync(process.execPath, [path.join(__dirname, 'make-share-tauri.js'), version],
    { cwd: ROOT, stdio: 'inherit' });
  log('▶ 压缩…');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  execFileSync('python', [path.join(__dirname, 'zip-dir.py'), SHARE, zipPath(), '点游'],
    { cwd: ROOT, stdio: 'inherit' });
}
function zipPath() { return path.resolve('D:/' + ZIP_NAME); }

function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest('hex');
}

function splitZip(zip) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const f of fs.readdirSync(OUT_DIR)) {
    try { fs.unlinkSync(path.join(OUT_DIR, f)); } catch { /* noop */ }
  }
  const size = fs.statSync(zip).size;
  const count = Math.max(1, Math.ceil(size / PART_SIZE));
  const parts = [];
  const fd = fs.openSync(zip, 'r');
  const buf = Buffer.alloc(1 << 20);
  try {
    for (let i = 0; i < count; i += 1) {
      const name = count === 1 ? ZIP_NAME : `${ZIP_NAME}.part${i + 1}`;
      const out = path.join(OUT_DIR, name);
      const remain = Math.min(PART_SIZE, size - i * PART_SIZE);
      const w = fs.openSync(out, 'w');
      let left = remain;
      while (left > 0) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, left), null);
        if (!n) break;
        fs.writeSync(w, buf, 0, n);
        left -= n;
      }
      fs.closeSync(w);
      parts.push({ name, file: out, size: fs.statSync(out).size, sha256: sha256(out) });
      log(`  分卷 ${i + 1}/${count}：${name}  ${(parts[i].size / 1048576).toFixed(1)} MB`);
    }
  } finally { fs.closeSync(fd); }
  if (parts.reduce((a, b) => a + b.size, 0) !== size) die('分卷大小对不上');

  if (count > 1) {
    const bat = [
      '@echo off',
      'chcp 65001 >nul',
      'cd /d "%~dp0"',
      `set "OUT=${ZIP_NAME}"`,
      'if exist "%OUT%" del /f /q "%OUT%"',
      `copy /b ${parts.map((p) => `"${p.name}"`).join('+')} "%OUT%" >nul`,
      'if errorlevel 1 goto fail',
      `for %%A in ("%OUT%") do set SZ=%%~zA`,
      `if not "%SZ%"=="${size}" goto fail`,
      'echo.',
      `echo   OK - merged into ${ZIP_NAME}`,
      'echo   Unzip it and run 点游.exe',
      'echo.',
      'pause',
      'exit /b 0',
      ':fail',
      'echo   FAILED - put all .part files and this .bat in the SAME folder, then run again.',
      'pause',
      'exit /b 1',
      ''
    ].join('\r\n');
    fs.writeFileSync(path.join(OUT_DIR, 'merge.bat'), '\uFEFF' + bat, 'utf8');
  }

  const txt = [
    `点游 v${version} 下载说明`,
    '',
    '免安装版，解压即用，和之前的点游数据格式通用，可以互搬 data 目录。',
    count === 1
      ? '只有一个压缩包，直接下载解压即可。'
      : `Gitee 单附件上限 100MB，包 ${(size / 1048576).toFixed(1)}MB，已切 ${count} 卷。把全部文件放同一文件夹后双击 merge.bat。`,
    '',
    ...parts.map((p) => '  ' + p.name),
    ...(count > 1 ? ['  merge.bat'] : []),
    '',
    '解压后双击「点游.exe」。不要把 exe 单独拖出来，resources / assets / data 要放在同一层。',
    '',
    `完整包大小：${size} 字节`,
    `完整包 sha256：${sha256(zip)}`,
    ''
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT_DIR, 'README.txt'), '\uFEFF' + txt, 'utf8');
  return { size, count, parts, base: ZIP_NAME, sha: sha256(zip) };
}

/* ---------------------------------------------------------------- Release */
function publishRelease(owner, repo, info) {
  const relPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`;
  let rel = apiGet(`${relPath}/tags/${TAG}`);
  if (rel && rel.id) {
    log(`  Release ${TAG} 已存在，删掉重建（保证附件最新）`);
    curl(['-X', 'DELETE', `${API}${relPath}/${rel.id}?access_token=${encodeURIComponent(TOKEN)}`], 60);
  }
  const body = [
    `## 点游 v${version}`,
    '',
    '全新重构版：游戏扫描、启动、窗口托管、手柄、金手指、性能档位、封面、激活与试用校验',
    '全部重写，启动更快、体积更小。',
    '',
    '- 免安装压缩包约 ' + (info.size / 1048576).toFixed(0) + 'MB，解压双击即玩',
    '- 内置完整性与试用校验，改系统时间不能重置试用',
    '- 首页自带官方游戏目录（PC + Switch），全新安装打开就有内容',
    '- 新增：大厅静止 60 秒自动全屏轮播游戏海报，优先展示已下载的游戏；任意操作即返回',
    '- 与旧版共用同一套 data 目录格式，可以把旧数据整个搬过来',
    '',
    '---',
    '解压后双击「点游.exe」，不用安装。本包不含任何游戏文件。'
  ].join('\n');

  const created = apiJson('POST', relPath, {
    tag_name: TAG, name: `点游 v${version}`,
    body, prerelease: false, target_commitish: branch
  }, 120);
  if (!created || !created.id) die('创建 Release 失败：' + JSON.stringify(created).slice(0, 400));
  log(`  Release 已创建：${created.html_url || created.id}`);

  const files = [
    ...info.parts.map((p) => p.file),
    ...(info.count > 1 ? [path.join(OUT_DIR, 'merge.bat')] : []),
    path.join(OUT_DIR, 'README.txt')
  ];
  const uploaded = [];
  for (const f of files) {
    const name = path.basename(f);
    process.stdout.write(`  上传 ${name} …`);
    const r = apiPostFile(`${relPath}/${created.id}/attach_files`, f, 'file', 900);
    if (r && (r.message || (r._raw && /error|fail/i.test(r._raw)))) {
      log(' 失败：' + JSON.stringify(r).slice(0, 250));
      die('附件上传失败，可到 Release 页面手动补传：' + (created.html_url || ''));
    }
    log(' OK');
    uploaded.push({ name, url: r && (r.browser_download_url || r.download_url) || '' });
  }

  const full = apiGet(`${relPath}/tags/${TAG}`);
  const assets = (full && (full.assets || full.attach_files)) || [];
  const byName = new Map();
  for (const a of assets) byName.set(a.name || a.file_name, a);
  for (const u of uploaded) {
    const hit = byName.get(u.name);
    const url = hit && (hit.browser_download_url || hit.download_url);
    if (url) u.url = url;
    else if (!u.url) {
      u.url = `https://gitee.com/${owner}/${repo}/releases/download/${TAG}/${encodeURIComponent(u.name)}`;
    }
  }
  return { page: `https://gitee.com/${owner}/${repo}/releases/tag/${TAG}`, uploaded };
}

function verifyDownloads(uploaded) {
  for (const u of uploaded) {
    const head = curl(['-sSI', '-L', '--max-time', '40', u.url], 50);
    const ok = /HTTP\/[12](\.\d)? 200/.test(head);
    log(`  校验 ${u.name}: ${ok ? '可匿名下载 ✓' : '需确认 ⚠ ' + (head.split('\n').filter((l) => /^HTTP/.test(l)).pop() || '')}`);
  }
}

/* ---------------------------------------------------------------- 推源码 */
function pushCode(owner, repo) {
  const run = (a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const tryRun = (a) => { try { return run(a); } catch { return ''; } };
  tryRun(['rev-parse', '--git-dir']) || run(['init']);
  if (!tryRun(['config', 'user.name'])) run(['config', 'user.name', owner]);
  if (!tryRun(['config', 'user.email'])) run(['config', 'user.email', owner + '@users.noreply.gitee.com']);

  const targets = ['.gitignore', 'package.json', 'package-lock.json', 'main', 'renderer', 'assets',
    'tauri-app', 'build', 'test', 'dianyou-site', 'BUGS.md', 'TAURI迁移方案.md', 'README.md', 'STATUS.md'].filter(
    (p) => fs.existsSync(path.join(ROOT, p)));
  run(['add', '-A', '--', ...targets]);
  tryRun(['commit', '-m', `release ${version}`]);
  const pushUrl = `https://${encodeURIComponent(owner)}:${encodeURIComponent(TOKEN)}@gitee.com/${owner}/${repo}.git`;
  try {
    run(['push', pushUrl, `HEAD:refs/heads/${branch}`]);
    log('  源码已推送到 Gitee');
  } catch (err) {
    die('git push 失败：' + String(err.stderr || err.message).replace(new RegExp(TOKEN, 'g'), '***').slice(0, 400));
  }
  tryRun(['remote', 'remove', 'origin']);
  run(['remote', 'add', 'origin', `https://gitee.com/${owner}/${repo}.git`]);
}

/* ---------------------------------------------------------------- main */
function main() {
  const { owner, repo } = dry ? { owner: conf.owner, repo: conf.repo } : ensureRepo();
  log(`\n=== 点游 v${version} → Gitee ${owner}/${repo}（tag ${TAG}）===`);

  if (!skipBuild) build();
  const zip = zipPath();
  if (!fs.existsSync(zip)) die('找不到压缩包：' + zip);
  const info = splitZip(zip);
  log(`  完整包 ${(info.size / 1048576).toFixed(1)} MB，${info.count} 卷，sha256 ${info.sha.slice(0, 16)}…`);

  if (dry) {
    log('\n[dry] 将要：');
    log(`  1. 创建 Release ${TAG}，上传 ${info.count + (info.count > 1 ? 2 : 1)} 个附件`);
    log('  2. 推送源码（含 tauri-app/）');
    log('  3. 同步官网 diangame.online（首页 + update.json）');
    return;
  }

  if (!noPush) { log('\n▶ 推送源码…'); pushCode(owner, repo); }
  log('\n▶ 创建 Release 并上传附件…');
  const rel = publishRelease(owner, repo, info);
  log('\n▶ 校验附件可匿名下载…');
  verifyDownloads(rel.uploaded);

  log('\n✔ 发版完成');
  log('  下载页：' + rel.page);

  // 官网同步：软件发了新版，官网首页/update.json 必须跟着更新
  if (skipSite) {
    log('\n▶ 跳过官网同步（--skip-site），记得稍后手动跑 sync-site.js');
  } else {
    log('\n▶ 同步官网 diangame.online…');
    const syncScript = path.join(ROOT, 'build', 'deploy-cf', 'sync-site.js');
    if (!fs.existsSync(syncScript)) {
      log('  ⚠ 找不到 sync-site.js，跳过官网同步');
    } else {
      try {
        const out = execFileSync(process.execPath, [syncScript, version],
          { encoding: 'utf8', stdio: 'inherit', timeout: 240000 });
        log('  ✓ 官网已同步');
      } catch (err) {
        log('  ⚠ 官网同步失败（软件发版已成功）：' + String(err.message).slice(0, 200));
        log('    稍后手动跑：node build/deploy-cf/sync-site.js ' + version);
      }
    }
  }

  log('\n  注意：update.json 跟随最新版，老用户自动更新不会覆盖 data 目录。');
}

main();

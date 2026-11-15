'use strict';

/**
 * 点游 Gitee 一键发版（2026-11-15 起取代腾讯云 COS 发版）
 *
 *   node build/publish-gitee.js 1.18.5                 # 打包 → 分卷 → 建 Release → 传附件 → 改清单 → 推仓库
 *   node build/publish-gitee.js 1.18.5 --skip-build    # 包已打好，只上传
 *   node build/publish-gitee.js 1.18.5 --dry           # 只打印要做什么（含本地清理清单）
 *   node build/publish-gitee.js 1.18.5 --no-push       # 不推源码（只发 Release）
 *   node build/publish-gitee.js 1.18.5 --purge-local   # 连本次安装包也清掉，本地零留存
 *   node build/publish-gitee.js 1.18.5 --clean-only     # 不发版，只把本地历史版本包移入回收站
 *
 * 本地留存策略：发版成功后自动把「历史版本包」移入回收站，只保留本次安装包和分卷；
 * 加 --purge-local 则连本次一起清。源码、data、官网文件、D:\点游 一律不动。
 * --dry 只列清单不删。移入回收站而不是永久删除，随时可以还原。
 *
 * 配置在项目根目录 .gitee.json（已加进 .gitignore，绝不入库）：
 *   { "owner": "你的Gitee用户名", "repo": "dianyou", "token": "私人令牌", "branch": "master" }
 *   owner / repo 可省略，脚本会用 token 查出用户名，并自动建仓库。
 *
 * 为什么分卷：Gitee 社区版 Release 附件单文件上限 100MB，安装包 145MB 传不上去。
 * 切成 2 卷（每卷 <95MB），官网放 merge.bat，客户端自己会下完合并成完整 zip。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { fixSiteLinks } = require('./fix-site-links');

const ROOT = path.join(__dirname, '..');
const CONF_FILE = path.join(ROOT, '.gitee.json');
const SITE = path.join(ROOT, 'dianyou-site');
const OUT_DIR = path.join(ROOT, 'build', 'gitee-out');

const args = process.argv.slice(2);
const version = (args.find((a) => /^\d+\.\d+\.\d+$/.test(a)) || '').trim();
const skipBuild = args.includes('--skip-build');
const dry = args.includes('--dry');
const noPush = args.includes('--no-push');
const purgeLocal = args.includes('--purge-local');
const cleanOnly = args.includes('--clean-only');
const PART_SIZE = 90 * 1024 * 1024; // 每卷 90MB，给 100MB 上限留余量

function die(msg) { console.error('✖ ' + msg); process.exit(1); }
function log(msg) { console.log(msg); }

if (!version) die('用法：node build/publish-gitee.js 1.18.5');
if (!fs.existsSync(CONF_FILE)) {
  die('缺少 .gitee.json。新建这个文件，填 { "token": "Gitee私人令牌", "repo": "dianyou" }');
}
const conf = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8'));
if (!conf.token) die('.gitee.json 里缺少 token（Gitee → 设置 → 私人令牌 → 生成，勾 projects）');
const branch = conf.branch || 'master';
const TOKEN = conf.token;
const API = 'https://gitee.com/api/v5';

// ---------------------------------------------------------------- Gitee API（走 curl，零依赖）
function curl(extra, timeout) {
  const cmd = ['-sS', '--max-time', String(timeout || 60), ...extra];
  try {
    return execFileSync('curl', cmd, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    return (err.stdout || '').toString();
  }
}
function apiGet(p, timeout) {
  const sep = p.includes('?') ? '&' : '?';
  const raw = curl([`${API}${p}${sep}access_token=${encodeURIComponent(TOKEN)}`], timeout);
  try { return JSON.parse(raw); } catch { return null; }
}
function apiPost(p, fields, timeout) {
  const extra = ['-X', 'POST'];
  for (const [k, v] of Object.entries(fields)) extra.push('-F', `${k}=${v}`);
  extra.push(`${API}${p}`);
  const raw = curl(extra, timeout || 120);
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}
/** 请求体走 UTF-8 JSON 文件：Windows 命令行把 -F 的中文按 ANSI 传，Gitee 会报 invalid byte sequence in UTF-8 */
function apiJson(method, p, obj, timeout) {
  const f = path.join(OUT_DIR, '_api-payload.json');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj), 'utf8'); // node 写的是纯 UTF-8 字节
  const sep = p.includes('?') ? '&' : '?';
  const raw = curl(['-X', method,
    '-H', 'Content-Type: application/json; charset=utf-8',
    '--data-binary', '@' + f.replace(/\\/g, '/'),
    `${API}${p}${sep}access_token=${encodeURIComponent(TOKEN)}`], timeout || 120);
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}
function apiPostJson(p, obj, timeout) { return apiJson('POST', p, obj, timeout); }
function apiPatchJson(p, obj, timeout) { return apiJson('PATCH', p, obj, timeout); }
function apiPostFile(p, filePath, fieldName, timeout) {
  // curl -F 在 Windows 上用正斜杠最稳，反斜杠会被当成转义
  const f = filePath.replace(/\\/g, '/');
  const extra = ['-X', 'POST',
    '-F', `access_token=${TOKEN}`,
    '-F', `${fieldName}=@${f};type=application/octet-stream`,
    `${API}${p}`];
  const raw = curl(extra, timeout || 900);
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}

function ensureRepo() {
  const me = apiGet('/user');
  if (!me || !me.login) die('令牌无效或权限不足（Gitee 返回：' + JSON.stringify(me).slice(0, 200) + '）');
  const owner = conf.owner || me.login;
  const repo = conf.repo || 'dianyou';
  log(`▶ Gitee 账号 ${owner} / ${repo}`);

  const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let exists = apiGet(repoPath);
  if (!exists || exists.message) {
    log('  仓库不存在，自动创建公开仓库…');
    // 用 JSON 布尔 private:false；Gitee 不带这个参数时默认建私有库，匿名会 403
    const created = apiPostJson('/user/repos', { name: repo, private: false }, 60);
    if (!created || !created.id) {
      // Gitee 偶尔创建成功却返回 500，回读一次再判定
      const again = apiGet(repoPath);
      if (again && again.id) log('  接口返回异常，但仓库确实已建好，继续');
      else die('创建仓库失败：' + JSON.stringify(created).slice(0, 300));
    } else {
      log('  已创建 ' + created.full_name);
    }
    exists = apiGet(repoPath);
  }
  // 私有仓库会导致官网「无需登录下载」和客户端自动更新全部失效，必须兜底
  if (exists && exists.private) {
    log('  仓库是私有的，改成公开…');
    apiPatchJson(repoPath, { name: repo, private: false }, 60);
    const after = apiGet(repoPath);
    if (!after || after.private) die('改为公开失败，请到 Gitee 仓库「设置 → 仓库设置」手动设为公开');
    log('  已设为公开 ✓');
  }
  return { owner, repo };
}

// ---------------------------------------------------------------- 打包 / 分卷
function build() {
  log('▶ 打包（约 2 分钟）…');
  const env = Object.assign({}, process.env, { CODEBUDDY_SAFE_DELETE_ENABLED: '0' });
  for (const f of ['package.js', 'make-share.js', 'finish-share.js']) {
    execFileSync(process.execPath, [path.join(__dirname, f)], { cwd: ROOT, stdio: 'inherit', env });
  }
  execFileSync('python', [path.join(__dirname, 'zip-share.py'), version, zipPath()], { cwd: ROOT, stdio: 'inherit' });
}
function zipPath() { return path.resolve('D:/dianyou-' + version + '-win64.zip'); }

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
  const count = Math.ceil(size / PART_SIZE);
  const base = `dianyou-${version}-win64.zip`;
  const parts = [];
  const fd = fs.openSync(zip, 'r');
  const buf = Buffer.alloc(1 << 20);
  try {
    for (let i = 0; i < count; i += 1) {
      const name = `${base}.part${i + 1}`;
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
  if (parts.reduce((a, b) => a + b.size, 0) !== size) die('分卷总大小对不上，请检查磁盘');

  // 一键合并脚本（bat 里全英文，避免 cmd 代码页把中文提示弄乱）
  const bat = [
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    `set "OUT=${base}"`,
    'if exist "%OUT%" del /f /q "%OUT%"',
    `copy /b ${parts.map((p) => `"${p.name}"`).join('+')} "%OUT%" >nul`,
    'if errorlevel 1 goto fail',
    `for %%A in ("%OUT%") do set SZ=%%~zA`,
    `if not "%SZ%"=="${size}" goto fail`,
    'echo.',
    'echo   OK - merged into ' + base,
    'echo   Unzip it and overwrite your old folder (keep the data folder!).',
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

  const txt = [
    `点游 v${version} 安装包下载说明`,
    '',
    `Gitee 单个附件最多 100MB，安装包 ${(size / 1048576).toFixed(1)}MB，所以切成 ${count} 个分卷。`,
    '',
    '【最省事】用软件自带的「设置 → 检查更新 → 下载」，它会自动下载并合并，你不用管这几个文件。',
    '',
    '【手动】把下面所有文件放在同一个文件夹：',
    ...parts.map((p) => '  ' + p.name),
    '  merge.bat',
    '然后双击 merge.bat，等它显示 OK，就会生成完整 zip，解压覆盖旧文件夹即可（data 目录别删）。',
    '',
    `完整包大小：${size} 字节`,
    `完整包 sha256：${sha256(zip)}`,
    ''
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT_DIR, 'README.txt'), '\uFEFF' + txt, 'utf8');
  return { size, count, parts, base, sha: sha256(zip) };
}

// ---------------------------------------------------------------- Release
function assetUrl(asset, owner, repo, tag) {
  const u = asset && (asset.browser_download_url || asset.download_url || asset.url ||
    (asset.path ? `https://gitee.com/${owner}/${repo}/attach_files/${asset.id}/download` : ''));
  // 兜底：Gitee 附件页也能匿名下载
  return u || `https://gitee.com/${owner}/${repo}/releases/download/${tag}/${encodeURIComponent(asset.name || '')}`;
}

function publishRelease(owner, repo, info, notes) {
  const tag = `v${version}`;
  const relPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`;
  let rel = apiGet(`${relPath}/tags/${tag}`);
  if (rel && rel.id) {
    log(`  Release ${tag} 已存在，先删掉重建（保证附件是最新的）`);
    curl(['-X', 'DELETE', `${API}${relPath}/${rel.id}?access_token=${encodeURIComponent(TOKEN)}`], 60);
    rel = null;
  }
  const body = [
    `## 点游 v${version}`,
    '',
    ...notes.map((n) => '- ' + n),
    '',
    '---',
    `安装包 ${(info.size / 1048576).toFixed(1)}MB，超过 Gitee 单附件 100MB 上限，已切成 ${info.count} 卷。`,
    '把全部 .part 文件和 merge.bat 放同一文件夹，双击 bat 即可合成完整 zip。',
    '也可以直接在软件里「设置 → 检查更新 → 下载」，客户端会自动下载合并。',
    '',
    '解压后覆盖旧文件夹，**data 目录不要删**（游戏库、封面、存档都在里面）。'
  ].join('\n');

  const created = apiPostJson(relPath, {
    tag_name: tag, name: `点游 v${version}`,
    body, prerelease: false, target_commitish: branch
  }, 120);
  if (!created || !created.id) die('创建 Release 失败：' + JSON.stringify(created).slice(0, 400));
  log(`  Release 已创建：${created.html_url || (created.id + '')}`);

  const files = [
    ...info.parts.map((p) => p.file),
    path.join(OUT_DIR, 'merge.bat'),
    path.join(OUT_DIR, 'README.txt')
  ];
  const uploaded = [];
  for (const f of files) {
    const name = path.basename(f);
    process.stdout.write(`  上传 ${name} …`);
    const r = apiPostFile(`${relPath}/${created.id}/attach_files`, f, 'file', 900);
    if (r && (r.message || r._raw && /error|fail/i.test(r._raw))) {
      log(' 失败：' + JSON.stringify(r).slice(0, 250));
      die('附件上传失败，可到 Release 页面手动补传：' + (created.html_url || ''));
    }
    log(' OK');
    uploaded.push({ name, asset: r });
  }

  // 回读一次 Release，拿附件的真实下载地址
  const full = apiGet(`${relPath}/tags/${tag}`);
  const assets = (full && (full.assets || full.attach_files)) || [];
  const byName = new Map();
  for (const a of assets) byName.set(a.name || a.file_name, a);
  for (const u of uploaded) {
    const hit = byName.get(u.name) || u.asset;
    u.url = assetUrl(hit, owner, repo, tag);
  }
  // Gitee 的 /releases/latest 和 /releases/tag/xxx 会 302 跳到「源码归档 zip」，
  // 只有 /releases 列表页才展示分卷附件，所以官网与清单统一指向它。
  const releasePage = `https://gitee.com/${owner}/${repo}/releases`;
  return {
    page: releasePage,
    latest: releasePage,
    uploaded
  };
}

function verifyDownloads(uploaded) {
  for (const u of uploaded) {
    const head = curl(['-sSI', '-L', '--max-time', '40', u.url], 50);
    const ok = /HTTP\/1\.1 200|HTTP\/2 200/.test(head);
    log(`  校验 ${u.name}: ${ok ? '可匿名下载 ✓' : '需确认 ⚠ ' + head.split('\n').filter((l) => /^HTTP/.test(l)).slice(-1)[0]}`);
  }
}

// ---------------------------------------------------------------- 清单 / 官网 / 仓库
function writeManifest(info, rel, owner, repo) {
  const partUrls = info.parts.map((p) => {
    const hit = rel.uploaded.find((u) => u.name === p.name);
    return { url: hit ? hit.url : '', size: p.size, sha256: p.sha256 };
  });
  const upFile = path.join(SITE, 'update.json');
  const up = JSON.parse(fs.readFileSync(upFile, 'utf8'));
  up.version = version;
  up.date = new Date().toISOString().slice(0, 10);
  up.url = '';                 // 旧客户端看到空 url + page，会显示「打开下载页」，不会误下到半包
  up.page = rel.latest;
  up.size = info.size;
  up.name = info.base;
  up.sha256 = info.sha;
  up.parts = partUrls.every((p) => p.url) ? partUrls : [];
  if (!up.parts.length) log('  ⚠ 没拿到分卷直链，清单只保留下载页（客户端会提示去网页下载）');
  fs.writeFileSync(upFile, JSON.stringify(up, null, 2) + '\n', 'utf8');
  // 让客户端知道去哪个 Gitee 仓库读更新清单（发版脚本以后只推 Gitee，不用再动官网）
  fs.writeFileSync(path.join(ROOT, 'main', 'update-source.json'),
    JSON.stringify({ owner, repo, branch }, null, 2) + '\n', 'utf8');
  // 仓库根目录也放一份，客户端直接从 Gitee raw 读，以后发版不用再动官网
  fs.writeFileSync(path.join(ROOT, 'update.json'), JSON.stringify(up, null, 2) + '\n', 'utf8');
  log('  已写 update.json（含 parts）');

  const html = path.join(SITE, 'index.html');
  let s = fs.readFileSync(html, 'utf8');
  s = s.replace(/点游 v\d+\.\d+\.\d+ · Windows 64 位/, `点游 v${version} · Windows 64 位`);
  s = s.replace(/https:\/\/gitee\.com\/__OWNER__\/__REPO__\/releases\/latest/g, rel.latest);
  s = s.replace(/https:\/\/gitee\.com\/[^"']*\/releases\/(?:latest|tag\/v[\d.]+|v[\d.]+)/g, rel.latest);
  s = s.replace(/https:\/\/[a-z0-9.-]+\.cos\.[a-z0-9-]+\.myqcloud\.com\/dianyou-[\d.]+-win64\.zip/g, rel.latest);
  fs.writeFileSync(html, s, 'utf8');
  fixSiteLinks(SITE, log);
  log('  官网下载按钮 → ' + rel.latest);
  return partUrls;
}

function pushCode(owner, repo) {
  const gitDir = path.join(ROOT, '.git');
  if (!fs.existsSync(gitDir)) { execFileSync('git', ['init'], { cwd: ROOT, stdio: 'pipe' }); log('  已初始化本地 git 仓库'); }
  const run = (a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try { run(['config', 'user.name']); } catch { run(['config', 'user.name', owner]); }
  try { run(['config', 'user.email']); } catch { run(['config', 'user.email', owner + '@users.noreply.gitee.com']); }
  const addTargets = ['.gitignore', 'update.json', 'package.json', 'package-lock.json',
    'main', 'renderer', 'assets', 'build', 'test', 'server/src', 'server/public',
    'server/test', 'server/package.json', 'server/start.bat', 'dianyou-site', 'BUGS.md']
    .filter((p) => fs.existsSync(path.join(ROOT, p))); // 根目录 update.json 要等 writeManifest 才生成
  run(['add', '--', ...addTargets]);
  try { run(['commit', '-m', `release ${version}: 官网下载源切换到 Gitee`]); }
  catch (e) { log('  （没有需要提交的改动）'); }
  const pushUrl = `https://${encodeURIComponent(owner)}:${encodeURIComponent(TOKEN)}@gitee.com/${owner}/${repo}.git`;
  try {
    run(['push', pushUrl, `HEAD:refs/heads/${branch}`]);
    log('  源码已推送到 Gitee');
  } catch (err) {
    die('git push 失败：' + String(err.stderr || err.message).replace(new RegExp(TOKEN, 'g'), '***').slice(0, 400));
  }
  // 保存一个干净的 remote，方便以后手动操作（不含令牌）
  try { run(['remote', 'remove', 'origin']); } catch { /* noop */ }
  run(['remote', 'add', 'origin', `https://gitee.com/${owner}/${repo}.git`]);
}

// ---------------------------------------------------------------- 本地历史版本清理
/** 只收集脚本自己产出的版本包；绝不碰源码 / data / 官网文件 / D:\点游。 */
function collectLocalArtifacts(version, purge) {
  const out = [];
  const add = (p) => {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) out.push({ file: p, size: st.size });
    } catch { /* noop */ }
  };
  // 1) D:/ 根目录的历史安装包（文件名严格匹配，别的一律不碰）
  const currentZip = `dianyou-${version}-win64.zip`;
  try {
    for (const f of fs.readdirSync('D:/')) {
      if (!/^dianyou-\d+\.\d+\.\d+-win64\.zip$/i.test(f)) continue;
      if (!purge && f === currentZip) continue; // 默认保留本次安装包
      add(path.join('D:/', f));
    }
  } catch { /* D 盘不可读就跳过 */ }
  // 2) COS 时代留下的 old-releases 归档
  const oldDir = path.join(ROOT, 'old-releases');
  if (fs.existsSync(oldDir)) {
    for (const f of fs.readdirSync(oldDir)) add(path.join(oldDir, f));
  }
  // 3) 官网旧上传包
  add(path.join(ROOT, 'dianyou-site-上传包.zip'));
  // 4) 本地零留存时，连本次分卷一起清（Gitee 上都有）
  if (purge) {
    try {
      for (const f of fs.readdirSync(OUT_DIR)) add(path.join(OUT_DIR, f));
    } catch { /* noop */ }
  }
  return out;
}

/** 用 Windows 回收站 API，EncodedCommand 避免中文路径编码问题；宁可跳过也不永久删。 */
function toTrash(p) {
  const win = p.replace(/\//g, '\\');
  const ps = 'Add-Type -AssemblyName Microsoft.VisualBasic; ' +
    `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${win.replace(/'/g, "''")}','OnlyErrorDialogs','SendToRecycleBin')`;
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  try {
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { stdio: 'ignore', timeout: 30000 });
  } catch { /* PowerShell 偶尔删成功却返回非 0，一律以文件是否真的消失为准 */ }
  return !fs.existsSync(p);
}

function cleanLocalArtifacts(version, purge) {
  const list = collectLocalArtifacts(version, purge);
  if (!list.length) { log('  本地没有历史版本产物'); return; }
  const mb = list.reduce((a, b) => a + b.size, 0) / 1048576;
  log(`\n▶ 清理本地历史版本：${list.length} 个文件 / ${mb.toFixed(0)} MB（移入回收站，可还原）…`);
  let ok = 0; let skip = 0;
  const BATCH = 10;
  for (let i = 0; i < list.length; i += BATCH) {
    const batch = list.slice(i, i + BATCH);
    let failed = false;
    for (const it of batch) {
      if (toTrash(it.file)) ok += 1;
      else { skip += 1; failed = true; log('  跳过（未能移入回收站）：' + it.file); break; }
    }
    // 每批结束后逐个复核，失败立即停止，绝不继续往下删
    const still = batch.filter((it) => fs.existsSync(it.file)).length;
    log(`  第 ${Math.floor(i / BATCH) + 1} 批：累计入回收站 ${ok} 个，本批仍在磁盘 ${still} 个`);
    if (failed || still) { log('  检测到失败，停止后续批次（不做任何永久删除）'); break; }
  }
  log(`  合计移入回收站 ${ok} 个${skip ? '，跳过 ' + skip + ' 个' : ''}；源码 / data / 官网文件未动`);
}

// ---------------------------------------------------------------- main
async function main() {
  if (cleanOnly) {
    log(`=== 只清理本地历史版本（${purgeLocal ? '本地零留存' : '保留 v' + version + ' 当前包'}）===`);
    cleanLocalArtifacts(version, purgeLocal);
    return;
  }
  const { owner, repo } = dry ? { owner: conf.owner || '(你的用户名)', repo: conf.repo || 'dianyou' } : ensureRepo();
  log(`\n=== 点游 v${version} → Gitee ${owner}/${repo} ===`);

  if (!skipBuild) build();
  const zip = zipPath();
  if (!fs.existsSync(zip)) die('找不到安装包：' + zip);
  const info = splitZip(zip);
  log(`  完整包 ${(info.size / 1048576).toFixed(1)} MB，切 ${info.count} 卷，sha256 ${info.sha.slice(0, 16)}…`);

  const upFile = path.join(SITE, 'update.json');
  const notes = JSON.parse(fs.readFileSync(upFile, 'utf8')).notes || [];

  if (dry) {
    log('\n[dry] 将要：');
    log('  1. 创建 Release v' + version + '，上传 ' + (info.count + 2) + ' 个附件');
    log('  2. 官网按钮 → https://gitee.com/' + owner + '/' + repo + '/releases');
    log('  3. 写 update.json（parts ' + info.count + ' 卷）+ 推源码');
    const trashList = collectLocalArtifacts(version, purgeLocal);
    const trashMB = (trashList.reduce((a, b) => a + b.size, 0) / 1048576).toFixed(0);
    log(`  4. 清理本地历史版本 ${trashList.length} 个文件 / ${trashMB} MB（移入回收站，可还原）`);
    for (const t of trashList) log('     ' + t.file);
    return;
  }

  if (!noPush) { log('\n▶ 推送源码…'); pushCode(owner, repo); }
  log('\n▶ 创建 Release 并上传附件…');
  const rel = publishRelease(owner, repo, info, notes);
  log('\n▶ 校验附件可匿名下载…');
  verifyDownloads(rel.uploaded);
  log('\n▶ 更新清单与官网…');
  const parts = writeManifest(info, rel, owner, repo);
  if (!noPush) {
    // writeManifest 之后清单才最终确定，再补一次提交
    const run = (a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    run(['add', 'update.json', 'main/update-source.json', 'dianyou-site/update.json', 'dianyou-site/index.html']);
    try { run(['commit', '-m', `chore: update manifest for ${version}`]); } catch { /* noop */ }
    const pushUrl = `https://${encodeURIComponent(owner)}:${encodeURIComponent(TOKEN)}@gitee.com/${owner}/${repo}.git`;
    try { run(['push', pushUrl, `HEAD:refs/heads/${branch}`]); } catch (e) { log('  第二次 push 失败：' + e.message.slice(0, 120)); }
  }
  log('\n✔ 发版完成');
  log('  下载页：' + rel.latest);
  log('  更新清单（客户端读）：https://gitee.com/' + owner + '/' + repo + '/raw/' + branch + '/update.json');
  log('  分卷：' + parts.map((p) => (p.size / 1048576).toFixed(0) + 'MB').join(' + '));
  log('\n  记得把官网重新发布一次（按钮已固定指向 /releases 列表页，以后不用再改）。');
  cleanLocalArtifacts(version, purgeLocal);
}

main().catch((err) => die(err && err.message ? err.message : String(err)));

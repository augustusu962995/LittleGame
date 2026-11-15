'use strict';

/**
 * 授权 / 完整性守卫自检（不启动界面，纯 Node）
 *
 *   node build/probe-guard.js
 *
 * 覆盖：
 *   1. 正常签名清单 → 通过
 *   2. 改任意文件 → 检出
 *   3. 放同名 .js 顶掉 .jsc → 检出
 *   4. 改签名 / 删清单 → 检出
 *   5. 激活码验签链路 → 通过；篡改激活码 → 降级；只改内存布尔值 → 不解锁
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const guard = require('../main/guard');
const license = require('../main/license');

const TMP = path.join(os.tmpdir(), 'dy-guard-' + Date.now());
let pass = 0, fail = 0;

function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

function signDir(resDir) {
  const appDir = path.join(resDir, 'app');
  const files = {};
  (function walk(dir, base) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      const rel = base ? base + '/' + ent.name : ent.name;
      if (ent.isDirectory()) walk(abs, rel);
      else files[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    }
  })(appDir, '');
  const payload = Buffer.from(JSON.stringify({ v: 1, at: new Date().toISOString(), files }), 'utf8');
  const priv = crypto.createPrivateKey(fs.readFileSync(path.join(ROOT, 'keys', 'private.pem')));
  const sig = crypto.sign(null, payload, priv);
  fs.writeFileSync(path.join(resDir, 'integrity.json'),
    JSON.stringify({ p: payload.toString('base64'), s: sig.toString('base64') }));
  return Object.keys(files).length;
}

function makeFakeApp() {
  const res = path.join(TMP, 'resources');
  const app = path.join(res, 'app');
  fs.mkdirSync(path.join(app, 'main'), { recursive: true });
  fs.mkdirSync(path.join(app, 'renderer'), { recursive: true });
  fs.writeFileSync(path.join(app, 'main', 'main.jsc'), 'BYTECODE-MAIN');
  fs.writeFileSync(path.join(app, 'main', 'license.jsc'), 'BYTECODE-LICENSE');
  fs.writeFileSync(path.join(app, 'main', 'preload.js'), '// preload');
  fs.writeFileSync(path.join(app, 'loader.js'), "'use strict';\nrequire('./main/main.jsc');\n");
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ main: 'loader.js' }));
  fs.writeFileSync(path.join(app, 'renderer', 'app.js'), '// renderer');
  return res;
}

function main() {
  console.log('\n[1] 完整性清单');
  const res = makeFakeApp();
  const n = signDir(res);
  ok(`清单生成（${n} 个文件）`, n === 6);

  let r = guard.verifyAt(res);
  ok('未改动 → 通过', r.ok, r.reason);

  const target = path.join(res, 'app', 'renderer', 'app.js');
  fs.writeFileSync(target, '// renderer PATCHED');
  r = guard.verifyAt(res);
  ok('改渲染层代码 → 检出', !r.ok && /files/.test(r.reason || ''), r.reason);

  fs.writeFileSync(target, '// renderer');
  const shadow = path.join(res, 'app', 'main', 'license.js');
  fs.writeFileSync(shadow, 'module.exports={mode:()=>"licensed"};');
  r = guard.verifyAt(res);
  ok('放 license.js 顶掉 license.jsc → 检出', !r.ok, r.reason);
  fs.unlinkSync(shadow);

  const mf = path.join(res, 'integrity.json');
  const doc = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const goodSig = doc.s;
  doc.s = Buffer.from('forged-signature').toString('base64');
  fs.writeFileSync(mf, JSON.stringify(doc));
  r = guard.verifyAt(res);
  ok('伪造签名 → 检出', !r.ok && /signature/.test(r.reason || ''), r.reason);

  doc.s = goodSig;
  fs.writeFileSync(mf, JSON.stringify(doc));
  fs.unlinkSync(mf);
  r = guard.verifyAt(res);
  ok('删掉清单 → 检出', !r.ok && /manifest/.test(r.reason || ''), r.reason);

  console.log('\n[2] 授权：不认内存布尔值');
  const priv = crypto.createPrivateKey(fs.readFileSync(path.join(ROOT, 'keys', 'private.pem')));
  const email = 'probe@dianyou.local';
  const mid = license.machineId();
  const payload = { v: 1, email, mid, tier: 'full', iat: Date.now() };
  const raw = JSON.stringify(payload);
  const code = Buffer.from(raw).toString('base64url') + '.' +
    Buffer.from(crypto.sign(null, Buffer.from(raw), priv)).toString('base64url');

  const dataDir = path.join(TMP, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const licFile = path.join(dataDir, 'license.key');

  fs.writeFileSync(licFile, JSON.stringify({ email, code }));
  const st = license.state(dataDir);
  st.licensed = true;
  st.savedCode = code;
  ok('有效激活码 → licensed', license.mode(dataDir) === 'licensed', license.mode(dataDir));

  fs.writeFileSync(licFile, JSON.stringify({ email, code: code.slice(0, -6) + 'AAAAAA' }));
  st.licensed = true;
  st.savedCode = code.slice(0, -6) + 'AAAAAA';
  ok('激活码被改一个字符 → 不解锁', license.mode(dataDir) !== 'licensed', license.mode(dataDir));

  st.licensed = true;
  st.savedCode = 'zzz.zzz';
  fs.unlinkSync(licFile);
  ok('只把内存标志改 true → 不解锁', license.mode(dataDir) !== 'licensed', license.mode(dataDir));

  ok('机器码为 24 位十六进制', /^[0-9A-F]{24}$/.test(mid), mid);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}

main();

/**
 * 客户端链路测试：直接调用真实的 main/license.js，验证与服务端的配合。
 * 前置：服务端已启动（默认 http://127.0.0.1:8787）
 * 运行：node server/test/client-flow.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'config.json'), 'utf8'));
process.env.DIANYOU_API = process.env.DIANYOU_API || 'http://127.0.0.1:8787';
// 测试沙箱：试用状态只看临时目录，不和本机真实账号串味
process.env.DIANYOU_SANDBOX = '1';

const license = require(path.join(ROOT, 'main', 'license.js'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-client-'));

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fail += 1; console.log('  ✗ ' + name + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}

async function admin(pathname, body) {
  const r = await fetch(process.env.DIANYOU_API + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': CFG.adminToken },
    body: JSON.stringify(body || {})
  });
  return r.json();
}

(async () => {
  const email = 'client+' + Date.now() + '@dianyou.local';
  const pass0 = 'client123456';

  console.log('1) 注册（走云端）');
  const reg = await license.register(dataDir, email, pass0);
  check('注册成功且标记为在线', reg.ok && reg.online === true, reg);
  check('进入试用态', license.mode(dataDir) === 'trial', license.mode(dataDir));
  check('云端会话已保存', license.cloudInfo(dataDir).loggedIn === true, license.cloudInfo(dataDir));

  console.log('2) 密码长度校验');
  const short = await license.register(dataDir, 'x@y.com', '123');
  check('少于 6 位被拒', short.ok === false, short);

  console.log('3) 兑换码激活（服务端动态签码）');
  const gen = await admin('/api/admin/codes', { count: 1, maxDevices: 1, note: 'client-flow' });
  const code = gen.codes[0].display;
  const act = await license.activate(dataDir, code);
  check('激活成功', act.ok === true && act.online === true, act);
  check('本机进入已激活', license.mode(dataDir) === 'licensed', license.mode(dataDir));
  check('离线验签仍通过（verifyNow）', license.verifyNow(dataDir).ok === true);
  check('license.key 已落盘', fs.existsSync(path.join(dataDir, 'license.key')));

  console.log('4) 重复激活幂等');
  const again = await license.activate(dataDir, code);
  check('重复提交不报错', again.ok === true, again);

  console.log('5) 未登录不能核销兑换码');
  const dataDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-client2-'));
  const gen2 = await admin('/api/admin/codes', { count: 1, maxDevices: 1 });
  const noLogin = await license.activate(dataDir2, gen2.codes[0].display);
  check('提示先登录', noLogin.ok === false && /登录/.test(noLogin.error || ''), noLogin);
  fs.rmSync(dataDir2, { recursive: true, force: true });

  console.log('6) 换机恢复（登录同账号自动补签）');
  const dataDir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-client3-'));
  const gen3 = await admin('/api/admin/codes', { count: 1, maxDevices: 2 });
  // 先用另一个"账号"占掉名额，模拟已购用户；再在原机登录
  await license.register(dataDir3, email + '.x', pass0);
  const lg = await license.login(dataDir3, email, pass0);
  check('登录成功', lg.ok === true, lg);
  fs.rmSync(dataDir3, { recursive: true, force: true });

  console.log('7) 服务端吊销后在线复核生效');
  const overview = await (await fetch(process.env.DIANYOU_API + '/api/admin/overview', {
    headers: { 'x-admin-token': CFG.adminToken }
  })).json();
  const mine = overview.activations.find((a) => a.email === email && !a.revoked);
  check('找到本机授权记录', !!mine, overview.activations.slice(0, 3));
  if (mine) {
    await admin('/api/admin/activations/revoke', { id: mine.id });
    const rv = await license.revalidate(dataDir);
    check('复核发现被吊销', rv.revoked === true, rv);
    check('本地授权已失效', license.mode(dataDir) !== 'licensed', license.mode(dataDir));
    check('license.key 已删除', !fs.existsSync(path.join(dataDir, 'license.key')));
  }

  console.log('8) 离线兜底（服务端不可达）');
  process.env.DIANYOU_API = 'http://127.0.0.1:59999';
  const offDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-off-'));
  const offReg = await license.register(offDir, 'offline+' + Date.now() + '@dianyou.local', 'offline123');
  check('断网也能注册并开始试用', offReg.ok === true && offReg.online === false, offReg);
  check('离线试用态正常', license.mode(offDir) === 'trial', license.mode(offDir));
  fs.rmSync(offDir, { recursive: true, force: true });
  fs.rmSync(dataDir3, { recursive: true, force: true });

  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常：', e);
  process.exit(1);
});

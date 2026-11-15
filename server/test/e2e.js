/**
 * 端到端自测：node test/e2e.js
 * 覆盖：注册 → 登录 → 管理台开码 → 激活 → 幂等 → 设备上限 → 换机补签 → 授权查询 → 解绑 → 吊销
 * 关键断言：服务端签发的激活码必须能被「客户端内置公钥」验签通过（否则用户装了也没用）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
const ADMIN = CFG.adminToken;

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fail += 1; console.log('  ✗ ' + name + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}

async function call(pathname, opts) {
  const o = opts || {};
  const r = await fetch(BASE + pathname, {
    method: o.method || 'GET',
    headers: Object.assign({ 'content-type': 'application/json' }, o.token ? { authorization: 'Bearer ' + o.token } : {}, o.admin ? { 'x-admin-token': ADMIN } : {}),
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}

function b64urlDecode(s) {
  return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** 模拟客户端验签：用项目里的 keys/public.hex 推导 SPKI 公钥 */
function clientVerify(code) {
  const hex = fs.readFileSync(path.join(__dirname, '..', '..', 'keys', 'public.hex'), 'utf8').trim();
  const der = Buffer.from(hex, 'hex');
  let key = null;
  try {
    key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    // public.hex 是裸 32 字节时手动拼 SPKI 头
    const prefix = Buffer.from('302a300506032b6570032100', 'hex');
    key = crypto.createPublicKey({ key: Buffer.concat([prefix, der]), format: 'der', type: 'spki' });
  }
  const [p64, s64] = String(code).split('.');
  const ok = crypto.verify(null, b64urlDecode(p64), key, b64urlDecode(s64));
  return { ok, payload: ok ? JSON.parse(b64urlDecode(p64).toString('utf8')) : null };
}

const M1 = 'A1B2C3D4E5F60718293A4B5C'; // 24 位机器码（与客户端格式一致）
const M2 = 'FFFFFFFF0000111122223333';
const EMAIL = 'test+' + Date.now() + '@dianyou.local';
const PASS = 'test123456';

(async () => {
  console.log('1) 健康检查');
  const h = await call('/api/v1/health');
  check('服务在线', h.status === 200 && h.body.ok === true, h.body);

  console.log('2) 管理台登录与开码');
  const bad = await call('/api/admin/login', { method: 'POST', body: { token: 'wrong' } });
  check('错误口令被拒', bad.status === 401, bad.body);
  const good = await call('/api/admin/login', { method: 'POST', body: { token: ADMIN } });
  check('正确口令通过', good.status === 200, good.body);
  const gen = await call('/api/admin/codes', { method: 'POST', admin: true, body: { count: 2, maxDevices: 2, note: 'e2e' } });
  check('开出 2 个码', gen.status === 200 && gen.body.codes.length === 2, gen.body);
  const CODE = gen.body.codes[0].display;

  console.log('3) 注册 / 登录');
  const reg = await call('/api/v1/auth/register', { method: 'POST', body: { email: EMAIL, password: PASS, machineId: M1, deviceName: '测试机' } });
  check('注册成功并返回 token', reg.status === 200 && !!reg.body.token, reg.body);
  const dup = await call('/api/v1/auth/register', { method: 'POST', body: { email: EMAIL, password: PASS } });
  check('重复邮箱被拒', dup.status === 409, dup.body);
  const login = await call('/api/v1/auth/login', { method: 'POST', body: { email: EMAIL, password: PASS, machineId: M1 } });
  check('登录成功', login.status === 200 && !!login.body.token, login.body);
  const wrongPass = await call('/api/v1/auth/login', { method: 'POST', body: { email: EMAIL, password: 'bad-pass' } });
  check('错误密码被拒', wrongPass.status === 401, wrongPass.body);
  const T = login.body.token;

  console.log('4) 兑换码激活');
  const act = await call('/api/v1/activate', { method: 'POST', token: T, body: { code: CODE, machineId: M1 } });
  check('激活成功并返回激活码', act.status === 200 && !!act.body.licenseCode, act.body);
  const ver = clientVerify(act.body.licenseCode || '');
  check('客户端公钥验签通过', ver.ok === true);
  check('激活码绑定了本机机器码', ver.payload && ver.payload.mid === M1, ver.payload);
  check('激活码绑定了账号邮箱', ver.payload && ver.payload.email === EMAIL, ver.payload);

  const again = await call('/api/v1/activate', { method: 'POST', token: T, body: { code: CODE, machineId: M1 } });
  check('同机重复激活幂等', again.status === 200 && again.body.reused === true, again.body);

  const act2 = await call('/api/v1/activate', { method: 'POST', token: T, body: { code: CODE, machineId: M2 } });
  check('第二台设备可用（上限 2）', act2.status === 200 && clientVerify(act2.body.licenseCode || '').payload.mid === M2, act2.body);

  const M3 = '999988887777666655554444';
  const act3 = await call('/api/v1/activate', { method: 'POST', token: T, body: { code: CODE, machineId: M3 } });
  check('第三台设备被上限拦住', act3.status === 409, act3.body);

  const noAuth = await call('/api/v1/activate', { method: 'POST', body: { code: CODE, machineId: M1 } });
  check('未登录不能激活', noAuth.status === 401, noAuth.body);

  const badCode = await call('/api/v1/activate', { method: 'POST', token: T, body: { code: 'DY-0000-0000-0000', machineId: M1 } });
  check('不存在的兑换码被拒', badCode.status === 404, badCode.body);

  console.log('5) 授权查询与换机');
  const lic = await call('/api/v1/license?machineId=' + M1, { token: T });
  check('查到本机授权', lic.status === 200 && lic.body.activated === true, lic.body);
  const lic2 = await call('/api/v1/license?machineId=' + M3, { token: T });
  check('未绑定设备显示未激活', lic2.body.activated === false, lic2.body);

  const me = await call('/api/v1/me', { token: T });
  check('设备列表有 2 台', me.status === 200 && me.body.devices.length === 2, me.body.devices);

  console.log('6) 解绑后重新激活');
  const dev = me.body.devices.find((d) => d.machineId === M2);
  const rv = await call('/api/v1/devices/revoke', { method: 'POST', token: T, body: { deviceId: dev.id } });
  check('解绑成功', rv.status === 200, rv.body);
  const afterRv = await call('/api/v1/license?machineId=' + M2, { token: T });
  check('解绑后该机授权失效', afterRv.body.activated === false, afterRv.body);
  const reAct = await call('/api/v1/activate', { method: 'POST', token: T, body: { code: CODE, machineId: M3 } });
  check('腾出名额后第三台可激活', reAct.status === 200, reAct.body);

  console.log('7) 管理台作废与吊销');
  const over = await call('/api/admin/overview', { admin: true });
  check('管理台能看概览', over.status === 200 && over.body.stats.users >= 1, over.body.stats);
  const rvc = await call('/api/admin/codes/revoke', { method: 'POST', admin: true, body: { code: CODE } });
  check('兑换码作废成功', rvc.status === 200, rvc.body);
  const after = await call('/api/v1/license?machineId=' + M1, { token: T });
  check('作废后授权一并失效', after.body.activated === false, after.body);

  console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常：', e);
  process.exit(1);
});

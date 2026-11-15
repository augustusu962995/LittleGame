'use strict';

/**
 * 把 Gitee 凭据写到本机 .gitee.json（已加进 .gitignore，绝不入库）。
 *
 *   node build/setup-gitee.js <私人令牌>
 *   node build/setup-gitee.js <用户名> <私人令牌> [仓库名]
 *
 * 用户名可以完全不填：脚本拿令牌调 /api/v5/user 自动识别账号。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function clean(s) {
  return String(s || '').trim().replace(/^["']+|["']+$/g, '').replace(/\s+/g, '');
}

let user = clean(process.argv[2]);
let token = clean(process.argv[3]);
let repo = clean(process.argv[4]);
// 只给了一个参数时，把它当令牌（用户名留空）
if (!token && user) { token = user; user = ''; }
if (!repo) repo = 'dianyou';

if (!token) {
  console.error('用法：node build/setup-gitee.js <私人令牌>');
  console.error('  或：node build/setup-gitee.js <用户名> <私人令牌> [仓库名]');
  console.error('令牌在 Gitee → 设置 → 私人令牌 → 生成新令牌，勾选 projects。');
  process.exit(1);
}
if (token.length < 20) {
  console.error('✖ 这串字符太短，看起来不是令牌。');
  console.error('  令牌是生成那一刻显示的一串 32 位左右字母数字，不是「私人令牌」这四个字，也不是添加时间/权限 user_info projects。');
  process.exit(1);
}

// 用令牌反查真实用户名（个人空间地址），避免用户把昵称/邮箱/令牌名当成用户名
function whoAmI(t) {
  const url = 'https://gitee.com/api/v5/user?access_token=' + encodeURIComponent(t);
  try {
    const raw = execFileSync('curl', ['-sS', '--max-time', '15', url], { encoding: 'utf8' });
    return JSON.parse(raw);
  } catch (e) {
    return { _networkError: String(e.message || e).slice(0, 160) };
  }
}

const me = whoAmI(token);
const detected = me && me.login ? me.login : '';
if (detected) {
  if (user && user !== detected) {
    console.log('  注意：你填的 ' + user + ' 与令牌所属账号不一致，已按令牌自动改成 ' + detected);
  }
  user = detected;
  console.log('✔ 令牌有效，识别到 Gitee 账号：' + user + (me.name ? '（昵称 ' + me.name + '）' : ''));
  console.log('  个人主页：https://gitee.com/' + user);
} else if (user) {
  console.log('⚠ 没能联网校验令牌（' + JSON.stringify(me).slice(0, 160) + '），先按你填的用户名保存。');
} else {
  console.error('✖ 令牌校验没通过，未写入配置。Gitee 返回：' + JSON.stringify(me).slice(0, 260));
  console.error('  常见原因：复制的不是令牌本身；令牌已删除/过期；没勾 user_info 或 projects；本机连不上 gitee.com。');
  process.exit(1);
}

const file = path.join(__dirname, '..', '.gitee.json');
fs.writeFileSync(file, JSON.stringify({ owner: user, repo, token, branch: 'master' }, null, 2) + '\n', 'utf8');
console.log('✔ 已写入 ' + path.basename(file) + '（只在本机，不会进仓库）');
console.log('  下一步：回来跟我说「继续」，我会执行发版（打包可跳过，直接用已打好的 1.18.4 包）。');

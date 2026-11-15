'use strict';

/**
 * 激活码生成工具（只在店主电脑上用，绝不能打包进软件）
 *
 * 用法：
 *   node build/keygen.js <用户邮箱> <机器码>
 *   node build/keygen.js                    → 交互式逐项输入
 *
 * 机器码来源：用户软件「激活」界面里显示并复制的 24 位机器码。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const KEY_FILE = path.join(__dirname, '..', 'keys', 'private.pem');

function loadPriv() {
  try {
    return crypto.createPrivateKey(fs.readFileSync(KEY_FILE));
  } catch (err) {
    console.error('找不到私钥文件：' + KEY_FILE);
    console.error('请勿删除 keys/ 目录，否则已发出的激活码体系需要全部换钥。');
    process.exit(1);
  }
}

function makeCode(priv, email, mid) {
  const payload = { v: 1, email, mid: String(mid).trim().toUpperCase(), tier: 'full', iat: Date.now() };
  const p64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(JSON.stringify(payload)), priv);
  return p64 + '.' + Buffer.from(sig).toString('base64url');
}

function main() {
  const priv = loadPriv();
  let [, , email, mid] = process.argv;

  if (!email || !mid) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('用户注册邮箱：', (e) => {
      rl.question('用户机器码（24 位）：', (m) => {
        rl.close();
        emit(priv, e.trim(), m.trim());
      });
    });
    return;
  }
  emit(priv, email.trim(), mid.trim());
}

function emit(priv, email, mid) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('邮箱格式不正确'); process.exit(1); }
  if (!/^[0-9A-Fa-f]{24}$/.test(mid)) { console.error('机器码必须是 24 位十六进制（用户软件里复制的）'); process.exit(1); }
  const code = makeCode(priv, email, mid);
  console.log('\n激活码（发给用户，整行复制）：\n');
  console.log(code);
  console.log('\n绑定邮箱：' + email + '  机器码：' + mid.toUpperCase());
}

main();

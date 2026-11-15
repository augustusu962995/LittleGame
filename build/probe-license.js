'use strict';

/** 排查授权状态还残留在哪些位置 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const license = require('../main/license.js');

const dataDir = 'D:\\点游\\data';
const appData = process.env.APPDATA || os.homedir();
const local = process.env.LOCALAPPDATA || appData;
const profile = os.homedir();
const programData = process.env.PROGRAMDATA || path.join(profile, 'AppData', 'Local');
const tmp = os.tmpdir();

const files = [
  path.join(dataDir, 'license.dat'),
  path.join(appData, '.lgcache', 'lcache.bin'),
  path.join(local, 'DianYou', 'state.bin'),
  path.join(tmp, '.lg-t', 't.bin'),
  path.join(profile, '.dianyou_state'),
  path.join(programData, 'DianYou', 'state.bin')
];

const key = crypto.createHash('sha256').update('lg-obf|' + license.machineId()).digest();
function dec(s) {
  try {
    const raw = Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const iv = raw.subarray(0, 12), tag = raw.subarray(12, 28), data = raw.subarray(28);
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
  } catch (e) { return null; }
}

console.log('dataDir=', dataDir);
console.log('tmp=', tmp);
for (const p of files) {
  if (!fs.existsSync(p)) { console.log('abs  ', p); continue; }
  const st = dec(fs.readFileSync(p, 'utf8'));
  console.log('HIT  ', p, st ? JSON.stringify(st) : '(无法解密)');
}
console.log('machineId=', license.machineId(), 'mode=', license.mode(dataDir));

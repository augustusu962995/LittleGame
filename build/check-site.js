'use strict';

/** 官网申请单逻辑自检：填表 → 点复制 → 读提示文案 */
const { app, BrowserWindow } = require('electron');
const path = require('path');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 1000, show: false, webPreferences: { offscreen: true } });
  await win.loadFile(path.join(__dirname, '..', 'dianyou-site', 'index.html'));
  await new Promise((r) => setTimeout(r, 800));
  const out = await win.webContents.executeJavaScript(`(async () => {
    const log = [];
    document.getElementById('afEmail').value = 'bad-email';
    document.getElementById('afMid').value = 'AB12';
    document.getElementById('afCopy').click();
    log.push('invalid: ' + document.getElementById('afMsg').textContent.trim());

    document.getElementById('afEmail').value = 'buyer@example.com';
    document.getElementById('afMid').value = '4c1f 9e2a 7b3d 8c6f 5a41 23';
    document.getElementById('afOrder').value = '20261110 tail 8821';
    document.getElementById('afSend').value = '';
    document.getElementById('afSend').click();
    log.push('mid-normalized: ' + document.getElementById('afMid').value);
    log.push('after-send: ' + document.getElementById('afMsg').textContent.trim());
    return log;
  })()`);
  console.log(out.join('\n'));
  app.exit(0);
});

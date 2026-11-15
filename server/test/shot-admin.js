/**
 * 开发用：给管理台截图（先自动填入管理口令，进到仪表盘再截）
 * 用法：electron test/shot-admin.js <输出png路径>
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const OUT = process.argv[2] || path.join(__dirname, '..', 'admin-shot.png');
const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
const BASE = process.env.BASE || 'http://127.0.0.1:8787';

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280, height: 980, show: false,
    webPreferences: { offscreen: true, contextIsolation: false }
  });
  await win.loadURL(BASE + '/admin');
  await win.webContents.executeJavaScript(
    "localStorage.setItem('dianyou_admin_token', " + JSON.stringify(CFG.adminToken) + "); location.reload();"
  );
  await new Promise((r) => setTimeout(r, 2500));
  const img = await win.capturePage();
  fs.writeFileSync(OUT, img.toPNG());
  console.log('saved ' + OUT);
  app.quit();
});

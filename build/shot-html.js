'use strict';

/**
 * 通用页面截图（开发自检用）：
 *   npx electron build/shot-html.js <html文件> <输出.png> [宽] [高] [注入JS]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const file = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
const width = Number(process.argv[4] || 1440);
const height = Number(process.argv[5] || 900);
const inject = process.argv[6] || '';

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width, height, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, webSecurity: false }
  });
  win.webContents.on('console-message', (_e, _lvl, msg) => console.log('[page]', msg));
  await win.loadFile(file);
  await new Promise((r) => setTimeout(r, 1800));
  if (inject) {
    try { await win.webContents.executeJavaScript(inject); } catch (e) { console.log('[inject failed]', e.message); }
    await new Promise((r) => setTimeout(r, 900));
  }
  const img = await win.webContents.capturePage();
  fs.writeFileSync(out, img.toPNG());
  console.log('shot ->', out);
  app.exit(0);
});

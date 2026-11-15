'use strict';

/**
 * 官网页面截图（开发自检用）：
 *   npx electron build/shot-site.js 输出.png [锚点] [宽] [高]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const out = process.argv[2] || path.join(__dirname, 'site-shot.png');
const hash = process.argv[3] || '';
const width = Number(process.argv[4] || 1280);
const height = Number(process.argv[5] || 1000);

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width, height, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false }
  });
  const file = path.join(__dirname, '..', 'dianyou-site', 'index.html');
  await win.loadFile(file, hash ? { hash } : undefined);
  await new Promise((r) => setTimeout(r, 1500));
  if (hash) {
    await win.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(hash)}).scrollIntoView({block:'start'});`);
    await new Promise((r) => setTimeout(r, 600));
  }
  const img = await win.webContents.capturePage();
  fs.writeFileSync(out, img.toPNG());
  console.log('site shot ->', out);
  app.exit(0);
});

'use strict';

/**
 * 本地模拟 Gitee 附件服务器，用于回归「客户端分卷下载 + 自动合并」。
 * /a   → 302 跳到 /p1（模拟 Gitee 附件跳 CDN）
 * /p1  → 1.5MB 的 A，支持 Range 断点续传
 * /p2  → 0.7MB 的 B
 *
 *   node test/update-parts-mock.js
 * 然后配合 SHOT_JS 在 Electron 里调用 api.update.download('', '9.9.9', parts)。
 */
const http = require('http');

const A = Buffer.alloc(1572864, 0x41);
const B = Buffer.alloc(734003, 0x42);

http.createServer((req, res) => {
  if (req.url.startsWith('/a')) {
    res.writeHead(302, { Location: '/p1' });
    res.end();
    return;
  }
  const buf = req.url.startsWith('/p1') ? A : B;
  const m = /bytes=(\d+)-/.exec(req.headers.range || '');
  if (m) {
    const start = Number(m[1]);
    res.writeHead(206, {
      'Content-Length': buf.length - start,
      'Content-Range': `bytes ${start}-${buf.length - 1}/${buf.length}`
    });
    res.end(buf.subarray(start));
  } else {
    res.writeHead(200, { 'Content-Length': buf.length });
    res.end(buf);
  }
}).listen(8791, '127.0.0.1', () => console.log('[mock] http://127.0.0.1:8791 ready'));

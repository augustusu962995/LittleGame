/** 极小 HTTP 工具箱：JSON 读写、CORS、IP、限流。无第三方依赖。 */
'use strict';

function send(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'x-content-type-options': 'nosniff'
  }, extraHeaders || {}));
  res.end(body);
}

function sendText(res, code, text, type) {
  res.writeHead(code, { 'content-type': (type || 'text/plain') + '; charset=utf-8' });
  res.end(text);
}

function cors(req, res) {
  const origin = req.headers.origin;
  res.setHeader('access-control-allow-origin', origin || '*');
  res.setHeader('access-control-allow-headers', 'content-type,authorization,x-admin-token');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('vary', 'origin');
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const max = limit || 64 * 1024;
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || '-';
}

/** 简单滑动窗口限流：按 key 计数，超限抛 429 */
function makeLimiter() {
  const buckets = new Map();
  return function limit(key, max, windowMs) {
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || now - b.start > windowMs) {
      b = { start: now, count: 0 };
      buckets.set(key, b);
    }
    b.count += 1;
    if (b.count > max) {
      const err = new Error('请求过于频繁，请稍后再试');
      err.status = 429;
      throw err;
    }
    if (buckets.size > 20000) {
      for (const [k, v] of buckets) if (now - v.start > windowMs * 4) buckets.delete(k);
    }
  };
}

module.exports = { send, sendText, cors, readJson, clientIp, makeLimiter };

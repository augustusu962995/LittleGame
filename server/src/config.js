/**
 * 配置：server/config.json（首次启动自动生成随机密钥）。
 * 生产环境建议直接用环境变量覆盖，不要把 config.json 提交到仓库。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_PATH = process.env.DIANYOU_CONFIG || path.join(__dirname, '..', 'config.json');

function loadConfig() {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch { /* 首次运行 */ }

  const cfg = {
    port: Number(process.env.PORT || file.port || 8787),
    host: process.env.HOST || file.host || '0.0.0.0',
    jwtSecret: process.env.DIANYOU_JWT_SECRET || file.jwtSecret || '',
    adminToken: process.env.DIANYOU_ADMIN_TOKEN || file.adminToken || '',
    tokenTtlMs: Number(file.tokenTtlMs || 30 * 24 * 3600 * 1000),
    // 激活码默认限 1 台设备；退款/换机场景用设备解绑处理
    defaultMaxDevices: Number(file.defaultMaxDevices || 1),
    // 试用 24 小时（与客户端一致）
    trialMs: Number(file.trialMs || 24 * 3600 * 1000)
  };

  let dirty = false;
  if (!cfg.jwtSecret) { cfg.jwtSecret = crypto.randomBytes(32).toString('hex'); dirty = true; }
  if (!cfg.adminToken) { cfg.adminToken = 'ady_' + crypto.randomBytes(18).toString('hex'); dirty = true; }

  if (dirty && !process.env.DIANYOU_JWT_SECRET) {
    const out = {
      port: cfg.port,
      host: cfg.host,
      jwtSecret: cfg.jwtSecret,
      adminToken: cfg.adminToken,
      tokenTtlMs: cfg.tokenTtlMs,
      defaultMaxDevices: cfg.defaultMaxDevices,
      trialMs: cfg.trialMs
    };
    try {
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(out, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch { /* 只读环境就用内存里的 */ }
  }

  return cfg;
}

module.exports = { loadConfig, CONFIG_PATH };

'use strict';

/**
 * 平台来源扫描的 Worker 封装。
 *
 * 六个平台连接器的本机目录扫描是纯文件系统操作，最慢可达数秒；
 * 放在 Electron 主线程会阻塞 IPC（表现为按 F10 / 保存设置几秒没反应）。
 * 这个文件既作为 Worker 入口，也作为主进程的异步调用封装。
 */

const path = require('path');
// 打包版中 main/*.js 编译成了 .jsc 字节码：worker 线程也要先注册 bytenode 才能加载它们
try { require('bytenode'); } catch { /* 开发环境未安装时忽略 */ }
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

if (!isMainThread) {
  // ---- Worker 侧：只做只读扫描，不写任何文件 ----
  try {
    const sources = require('./sources');
    const status = sources.scanAll((workerData && workerData.settings) || {}, !!(workerData && workerData.force));
    parentPort.postMessage({ ok: true, status });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
  }
} else {
  // ---- 主线程侧 ----
  const WORKER_TIMEOUT = 45000;

  function scanSourcesAsync(settings = {}, force = false) {
    return new Promise((resolve) => {
      let settled = false;
      let worker = null;
      let timer = null;

      const finish = (status) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (worker) { try { worker.terminate(); } catch { /* 忽略 */ } }
        resolve(status);
      };

      try {
        worker = new Worker(__filename, { workerData: { settings, force } });
      } catch (err) {
        console.warn('[sources] Worker 启动失败', err.message);
        resolve(null);
        return;
      }

      worker.once('message', (msg) => {
        if (msg && msg.ok) finish(msg.status);
        else {
          console.warn('[sources] Worker 扫描失败', msg && msg.error);
          finish(null);
        }
      });
      worker.once('error', (err) => {
        console.warn('[sources] Worker 异常', err.message);
        finish(null);
      });
      worker.once('exit', () => finish(null));
      timer = setTimeout(() => finish(null), WORKER_TIMEOUT);
    });
  }

  module.exports = { scanSourcesAsync };
}

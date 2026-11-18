# -*- coding: utf-8 -*-
"""全新安装场景的真实端到端验证：复制分享包到临时目录 → 启动 → CDP 取值 + 截图。"""
import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import time
import urllib.request

PORT = 9411
SRC = r'C:\Users\Administrator\WorkBuddy\2026-11-08-19-39-53\dianyou\build\share\点游-Tauri'
DST = r'D:\tmp-dianyou-fresh'

# 可选：python probe-tauri-fresh.py <要测的目录> <临时副本目录>
if len(sys.argv) >= 2:
    SRC = sys.argv[1]
if len(sys.argv) >= 3:
    DST = sys.argv[2]
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'shots', 'tauri-fresh-catalog.png')
SHOT_ALL = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'shots', 'tauri-fresh-all.png')

EXPR_ALL = r"""
(async () => {
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  document.querySelector('.tab[data-view="all"]').click();
  await wait(3000);
  const cards = Array.from(document.querySelectorAll('.card'));
  const imgs = Array.from(document.querySelectorAll('img.cover-img'))
    .filter((el) => (el.getAttribute('src') || '').indexOf('data:image') === 0);
  const names = cards.slice(0, 6).map((c) => (c.querySelector('.card-name') || {}).textContent || '');
  return {
    cards: cards.length,
    coverImgs: imgs.length,
    nameSample: names,
    sectionTitle: (document.getElementById('sectionTitle') || {}).textContent || '',
    errors: (window.__errs || []).slice(0, 5),
  };
})()
"""


def fresh_copy():
    if os.path.isdir(DST):
        shutil.rmtree(DST, ignore_errors=True)
    shutil.copytree(SRC, DST)
    for f in ('library.json', 'license.dat', 'catalog.json.tmp'):
        p = os.path.join(DST, 'data', f)
        if os.path.exists(p):
            os.remove(p)
    print('已复制到', DST)


def json_get(url):
    op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with op.open(url, timeout=5) as r:
        return json.loads(r.read().decode('utf-8'))


class WS:
    def __init__(self, ws_url):
        host_port, _, tail = ws_url.split('//', 1)[1].partition('/')
        host, port = host_port.split(':')
        key = base64.b64encode(os.urandom(16)).decode()
        req = (f'GET /{tail} HTTP/1.1\r\nHost: {host_port}\r\nUpgrade: websocket\r\n'
               f'Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n'
               f'Sec-WebSocket-Version: 13\r\n\r\n')
        self.s = socket.create_connection((host, int(port)), timeout=30)
        self.s.sendall(req.encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            buf += self.s.recv(4096)
        if b'101' not in buf.split(b'\r\n')[0]:
            raise RuntimeError('WS 握手失败: ' + buf[:200].decode('latin1'))
        self.n = 0

    def send(self, obj):
        data = json.dumps(obj).encode()
        hdr = bytearray([0x81])
        n = len(data)
        if n < 126:
            hdr.append(0x80 | n)
        elif n < 65536:
            hdr.append(0x80 | 126)
            hdr += struct.pack('>H', n)
        else:
            hdr.append(0x80 | 127)
            hdr += struct.pack('>Q', n)
        mask = os.urandom(4)
        hdr += mask
        self.s.sendall(bytes(hdr) + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        b = self.s.recv(2)
        if len(b) < 2:
            return None
        ln = b[1] & 0x7F
        if ln == 126:
            ln = struct.unpack('>H', self.s.recv(2))[0]
        elif ln == 127:
            ln = struct.unpack('>Q', self.s.recv(8))[0]
        data = b''
        while len(data) < ln:
            data += self.s.recv(ln - len(data))
        return data.decode('utf-8', 'replace')

    def call(self, method, params=None, timeout=120):
        self.n += 1
        mid = self.n
        self.send({'id': mid, 'method': method, 'params': params or {}})
        end = time.time() + timeout
        while time.time() < end:
            raw = self.recv()
            if raw is None:
                break
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            if msg.get('id') == mid:
                return msg
        raise RuntimeError('等不到结果: ' + method)

    def close(self):
        try:
            self.s.close()
        except Exception:
            pass


EXPR_REG = r"""
(async () => {
  const invoke = window.__TAURI__.core.invoke;
  const r = await invoke('license_register', {email: 'probe@example.com'});
  return r;
})()
"""

EXPR = r"""
(async () => {
  const invoke = window.__TAURI__.core.invoke;
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  await wait(3000);
  const out = {};
  out.info = await invoke('app_info');
  out.info = {version: out.info.version, dataDir: out.info.dataDir, plats: (out.info.platforms||[]).length};
  const lib = await invoke('library_get');
  out.libTotal = (lib.games || []).length;
  out.withCover = (lib.games || []).filter(g => g.coverUrl).length;
  out.status = await invoke('catalog_status');
  out.lic = await invoke('license_status');
  out.lic = {mode: out.lic.mode, remainingH: Math.round((out.lic.remainingMs||0)/3600000)};
  // 界面真的把封面画出来了才算数
  out.domCards = document.querySelectorAll('.card').length;
  out.domCoverImgs = Array.from(document.querySelectorAll('img.cover-img'))
    .filter((el) => (el.getAttribute('src') || '').indexOf('data:image') === 0).length;
  out.gateVisible = !!document.querySelector('.license-overlay:not([hidden])');
  const counts = document.getElementById('libCounts') || document.getElementById('allCount');
  out.countText = counts ? counts.textContent.trim() : null;
  const all = document.getElementById('allGames');
  out.allText = all ? all.innerText.replace(/\s+/g, ' ').slice(0, 120) : null;
  out.errors = (window.__errs || []).slice(0, 5);
  return out;
})()
"""


def main():
    fresh_copy()
    env = dict(os.environ)
    env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = f'--remote-debugging-port={PORT}'
    exe = os.path.join(DST, '点游-Tauri.exe')
    p = subprocess.Popen([exe], cwd=DST, env=env)
    try:
        target = None
        for _ in range(40):
            time.sleep(0.5)
            try:
                for t in json_get(f'http://127.0.0.1:{PORT}/json'):
                    if t.get('type') == 'page' and t.get('webSocketDebuggerUrl'):
                        target = t
                        break
            except Exception:
                continue
            if target:
                break
        if not target:
            print('✖ 没拿到 CDP target')
            return 1

        ws = WS(target['webSocketDebuggerUrl'])
        try:
            ws.call('Runtime.enable')
            ws.call('Page.enable')
            time.sleep(2.0)
            # 1) 注册账号开始 24 小时试用（与用户第一次打开做的事一样）
            reg = ws.call('Runtime.evaluate',
                          {'expression': EXPR_REG, 'awaitPromise': True, 'returnByValue': True}, 60)
            print('注册结果：', json.dumps(reg.get('result', {}).get('result', {}).get('value'),
                                          ensure_ascii=False))
            # 2) 重新载入，让试用态生效
            ws.call('Page.reload', {})
            time.sleep(6.0)
            # 3) 读界面
            msg = ws.call('Runtime.evaluate',
                          {'expression': EXPR, 'awaitPromise': True, 'returnByValue': True}, 180)
            res = msg.get('result', {}).get('result', {})
            if 'value' not in res:
                print(json.dumps(msg, ensure_ascii=False)[:2000])
                return 1
            print(json.dumps(res['value'], ensure_ascii=False, indent=2))
            shot = ws.call('Page.captureScreenshot', {'format': 'png'}, 120)
            data = shot.get('result', {}).get('data')
            if data:
                os.makedirs(os.path.dirname(SHOT), exist_ok=True)
                with open(SHOT, 'wb') as f:
                    f.write(base64.b64decode(data))
                print('截图：', SHOT)

            # 4) 切到「全部游戏」，确认 297 个条目整片都画得出来
            m2 = ws.call('Runtime.evaluate',
                         {'expression': EXPR_ALL, 'awaitPromise': True, 'returnByValue': True}, 180)
            v2 = m2.get('result', {}).get('result', {}).get('value')
            print('全部游戏页：', json.dumps(v2, ensure_ascii=False))
            shot2 = ws.call('Page.captureScreenshot', {'format': 'png'}, 120)
            d2 = shot2.get('result', {}).get('data')
            if d2:
                with open(SHOT_ALL, 'wb') as f:
                    f.write(base64.b64decode(d2))
                print('截图：', SHOT_ALL)
        finally:
            ws.close()
        return 0
    finally:
        p.terminate()
        try:
            p.wait(timeout=10)
        except Exception:
            p.kill()


if __name__ == '__main__':
    sys.exit(main())

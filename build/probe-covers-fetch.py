# -*- coding: utf-8 -*-
"""验证联网补封面：启动新 exe → 触发 covers_fetch → 等待完成 → 统计封面覆盖率。"""
import importlib.util, json, os, shutil, subprocess, sys, time

ROOT = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou'
SRC = r'D:\点游'
DST = r'D:\tmp-dianyou-fetch'
EXE_SRC = os.path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe')
PORT = 9434

_spec = importlib.util.spec_from_file_location('pf', os.path.join(ROOT, 'build', 'probe-tauri-fresh.py'))
_m = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_m)
json_get, WS = _m.json_get, _m.WS


def cov_count(root):
    lib = json.load(open(os.path.join(root, 'data', 'library.json'), encoding='utf-8'))
    games = lib.get('games', [])
    return len(games), sum(1 for g in games if g.get('cover'))


def main():
    if os.path.isdir(DST): shutil.rmtree(DST, ignore_errors=True)
    os.makedirs(DST, exist_ok=True)
    shutil.copytree(os.path.join(SRC, 'data'), os.path.join(DST, 'data'))
    exe = os.path.join(DST, '点游.exe')
    shutil.copy(EXE_SRC, exe)
    b, c = cov_count(DST)
    print(f'启动前：{b} 游戏，{c} 封面', flush=True)

    env = dict(os.environ)
    env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = f'--remote-debugging-port={PORT}'
    p = subprocess.Popen([exe], cwd=DST, env=env)
    try:
        target = None
        for _ in range(40):
            time.sleep(0.5)
            try:
                for t in json_get(f'http://127.0.0.1:{PORT}/json'):
                    if t.get('type') == 'page' and t.get('webSocketDebuggerUrl'):
                        target = t; break
            except Exception: pass
            if target: break
        if not target: print('✖ 无 CDP'); return 1
        ws = WS(target['webSocketDebuggerUrl'])
        try:
            ws.call('Runtime.enable')
            r = ws.call('Runtime.evaluate', {
                'expression': "(async()=>{return await window.__TAURI__.core.invoke('covers_fetch')})()",
                'awaitPromise': True, 'returnByValue': True}, 60)
            print('covers_fetch 返回:', r.get('result', {}).get('result', {}).get('value'), flush=True)
            # 等待后台线程抓取：轮询 cover 数，最多 5 分钟
            for i in range(60):
                time.sleep(5)
                _, cnow = cov_count(DST)
                if i % 4 == 0: print(f'  {i*5}s: {cnow} 张封面', flush=True)
                if cnow >= b - 50:  # 大部分补上
                    break
        finally:
            ws.close()
    finally:
        p.terminate()
        try: p.wait(timeout=10)
        except Exception: p.kill()
    a, c2 = cov_count(DST)
    print(f'完成后：{a} 游戏，{c2} 封面，联网补了 {c2-c} 张', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())

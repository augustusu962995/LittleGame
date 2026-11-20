# -*- coding: utf-8 -*-
"""验证多源联网补封面：启动新 exe → 单游戏诊断 → 批量抓取 → 统计覆盖率。"""
import importlib.util, json, os, shutil, subprocess, sys, time

ROOT = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou'
SRC = r'D:\点游'
DST = r'D:\tmp-dianyou-fetch'
EXE = os.path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe')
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
    exe = os.path.join(DST, '点游.exe'); shutil.copy(EXE, exe)

    # 清除 aliens 的旧封面/失败缓存，确保这次真的重新去联网抓
    libp = os.path.join(DST, 'data', 'library.json')
    lib = json.load(open(libp, encoding='utf-8'))
    for g in lib.get('games', []):
        if g.get('id') == '17bb1bee2648c7':
            g['cover'] = None
    json.dump(lib, open(libp, 'w', encoding='utf-8'), ensure_ascii=False)
    old = os.path.join(DST, 'data', 'covers', 'custom', '17bb1bee2648c7.jpg')
    if os.path.exists(old): os.remove(old)

    b, c = cov_count(DST)
    print(f'启动前：{b} 游戏，{c} 封面', flush=True)

    env = dict(os.environ)
    env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = f'--remote-debugging-port={PORT}'
    p = subprocess.Popen([exe], cwd=DST, env=env)
    try:
        target = None
        for _ in range(60):
            time.sleep(0.5)
            try:
                for t in json_get(f'http://127.0.0.1:{PORT}/json'):
                    if t.get('type') == 'page' and t.get('webSocketDebuggerUrl'):
                        target = t; break
            except Exception: pass
            if target: break
        if not target:
            print('✖ 无 CDP'); return 1

        ws = WS(target['webSocketDebuggerUrl'])
        try:
            ws.call('Runtime.enable')
            for _w in range(60):
                rdy = ws.call('Runtime.evaluate', {'expression': "!!(window.__TAURI__&&window.__TAURI__.core)", 'returnByValue': True}, 30)
                if rdy.get('result', {}).get('result', {}).get('value'):
                    break
                time.sleep(0.25)
            print('Tauri API ready', flush=True)
            ws.call('Runtime.evaluate', {
                'expression': "(async()=>{try{return await window.__TAURI__.core.invoke('license_register',{email:'fetch@example.com'})}catch(e){return String(e)}})()",
                'awaitPromise': True, 'returnByValue': True}, 60)

            one = ws.call('Runtime.evaluate', {
                'expression': "(async()=>{try{return await window.__TAURI__.core.invoke('covers_fetch_one',{id:'17bb1bee2648c7'})}catch(e){return {err:String(e)}}})()",
                'awaitPromise': True, 'returnByValue': True}, 180)
            val = one.get('result', {}).get('result', {}).get('value')
            if isinstance(val, dict):
                brief = {k: (f'<{len(str(v))} chars>' if k in ('coverUrl', 'data') else v) for k, v in val.items()}
            else:
                brief = val
            print('单游戏抓取:', json.dumps(brief, ensure_ascii=False), flush=True)

            r = ws.call('Runtime.evaluate', {
                'expression': "(async()=>{try{return await window.__TAURI__.core.invoke('covers_fetch')}catch(e){return {err:String(e)}}})()",
                'awaitPromise': True, 'returnByValue': True}, 60)
            print('covers_fetch 返回:', r.get('result', {}).get('result', {}).get('value'), flush=True)

            for i in range(48):
                time.sleep(5)
                _, cnow = cov_count(DST)
                if i % 4 == 0:
                    print(f'  {i * 5}s: {cnow} 张封面', flush=True)
        finally:
            ws.close()
    finally:
        p.terminate()
        try: p.wait(timeout=10)
        except Exception: p.kill()

    a, c2 = cov_count(DST)
    print(f'完成后：{a} 游戏，{c2} 封面，联网新增 {c2 - c} 张', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())

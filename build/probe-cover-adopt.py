# -*- coding: utf-8 -*-
"""验证封面认领修复：复制真实用户库 → 启动新 exe → 调 covers_adopt → 比对封面数。"""
import base64, json, os, shutil, socket, struct, subprocess, sys, time, urllib.request

PORT = 9431
SRC = r'D:\点游'                      # 真实用户目录（含 401 个无封面游戏 + 448 张磁盘封面）
DST = r'D:\tmp-dianyou-adopt'
EXE_SRC = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou\tauri-app\src-tauri\target\release\dianyou-tauri.exe'

import importlib.util
_spec = importlib.util.spec_from_file_location(
    'probe_fresh', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'probe-tauri-fresh.py'))
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
json_get, WS = _mod.json_get, _mod.WS


def count_covers(root):
    lib_path = os.path.join(root, 'data', 'library.json')
    lib = json.load(open(lib_path, encoding='utf-8'))
    games = lib.get('games', [])
    with_cover = [g for g in games if g.get('cover')]
    return len(games), len(with_cover)


def main():
    if os.path.isdir(DST):
        shutil.rmtree(DST, ignore_errors=True)
    os.makedirs(DST, exist_ok=True)
    # 只复制 data/（封面认领只依赖它），GAME 建空壳即可，避免拷贝海量 ROM
    print('复制 data/ ...', flush=True)
    shutil.copytree(os.path.join(SRC, 'data'), os.path.join(DST, 'data'))
    print('复制完成', flush=True)
    exe = os.path.join(DST, '点游.exe')
    shutil.copy(EXE_SRC, exe)
    total_before, cov_before = count_covers(DST)
    print(f'复制完成：{total_before} 个游戏，原有封面 {cov_before} 个')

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
            # 等 Tauri API 注入（页面加载 + 混淆脚本执行完）
            wait_expr = r"""(async()=>{for(let i=0;i<40;i++){if(window.__TAURI__&&window.__TAURI__.core)return 'ready';await new Promise(r=>setTimeout(r,250));}return 'timeout:'+Object.keys(window).filter(k=>k.includes('TAURI')).join(',')})()"""
            w = ws.call('Runtime.evaluate', {'expression': wait_expr, 'awaitPromise': True, 'returnByValue': True}, 60)
            print('Tauri API:', w.get('result', {}).get('result', {}).get('value'), flush=True)
            expr = "(async()=>{const r=await window.__TAURI__.core.invoke('covers_adopt');return r})()"
            msg = ws.call('Runtime.evaluate',
                          {'expression': expr, 'awaitPromise': True, 'returnByValue': True}, 180)
            val = msg.get('result', {}).get('result', {}).get('value')
            print('covers_adopt 返回:', json.dumps(val, ensure_ascii=False))
            print('完整消息:', json.dumps(msg, ensure_ascii=False)[:800])
        finally:
            ws.close()
    finally:
        p.terminate()
        try:
            p.wait(timeout=10)
        except Exception:
            p.kill()

    total_after, cov_after = count_covers(DST)
    print(f'认领后：{total_after} 个游戏，有封面 {cov_after} 个，新增 {cov_after - cov_before} 张')
    return 0 if cov_after > cov_before else 1


if __name__ == '__main__':
    sys.exit(main())

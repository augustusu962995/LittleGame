# -*- coding: utf-8 -*-
"""验证手柄聚焦效果：启动新 exe → 模拟方向键移动 → 截取聚焦态。"""
import base64, importlib.util, json, os, shutil, subprocess, sys, time

ROOT = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou'
SRC = r'D:\点游'
DST = r'D:\tmp-dianyou-focus'
EXE_SRC = os.path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe')
SHOT_DIR = os.path.join(ROOT, 'dianyou-site', 'assets')
PORT = 9435

_spec = importlib.util.spec_from_file_location('pf', os.path.join(ROOT, 'build', 'probe-tauri-fresh.py'))
_m = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_m)
json_get, WS = _m.json_get, _m.WS


def main():
    if os.path.isdir(DST): shutil.rmtree(DST, ignore_errors=True)
    os.makedirs(DST, exist_ok=True)
    shutil.copytree(os.path.join(SRC, 'data'), os.path.join(DST, 'data'))
    exe = os.path.join(DST, '点游.exe')
    shutil.copy(EXE_SRC, exe)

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
            ws.call('Runtime.enable'); ws.call('Page.enable')
            ws.call('Runtime.evaluate', {'expression': r"""(async()=>{for(let i=0;i<40;i++){if(document.querySelector('.tab'))return 'ready';await new Promise(r=>setTimeout(r,250));}return 'timeout'})()""", 'awaitPromise': True, 'returnByValue': True}, 60)
            ws.call('Runtime.evaluate', {'expression': r"""(async()=>{try{return await window.__TAURI__.core.invoke('license_register',{email:'focus@example.com'})}catch(e){return String(e)}})()""", 'awaitPromise': True, 'returnByValue': True}, 60)
            time.sleep(2)

            # 切到全部游戏页，模拟手柄按几下方向键，制造聚焦态
            expr = r"""(async()=>{
              document.querySelector('.tab[data-view="all"]').click();
              await new Promise(r=>setTimeout(r,1500));
              // 直接把聚焦放到第 3 张有封面的卡片上，看聚焦效果
              window.__focusLog=[];
              new MutationObserver(muts=>{for(const m of muts){if(m.attributeName==='class'){
                const had=m.oldValue&&m.oldValue.includes('is-focus');
                const has=m.target.className&&m.target.className.includes('is-focus');
                if(has!==had) window.__focusLog.push((has?'ADD ':'DEL ')+m.target.className.replace(/\s+/g,' ').slice(0,30));
              }}}).observe(document,{attributes:true,attributeFilter:['class'],subtree:true});
              const before=document.querySelector('.pb-item[data-platform="all"]');
              const beforeInfo={exists:!!before,html:before?before.outerHTML.slice(0,200):null};
              before&&before.click();
              await new Promise(r=>setTimeout(r,400));
              const after=document.querySelector('.pb-item[data-platform="all"]');
              const f=document.querySelector('.is-focus');
              return {beforeInfo, afterExists:!!after,
                      afterHtml:after?after.outerHTML.slice(0,200):null,
                      hasFocus:!!f, cls:f&&f.className,
                      allFocus:[...document.querySelectorAll('.is-focus')].map(n=>n.className),log:window.__focusLog.slice(0,20)};
            })()"""
            r = ws.call('Runtime.evaluate', {'expression': expr, 'awaitPromise': True, 'returnByValue': True}, 60)
            print('聚焦状态:', json.dumps(r.get('result', {}).get('result', {}).get('value'), ensure_ascii=False), flush=True)

            shot = ws.call('Page.captureScreenshot', {'format': 'jpeg', 'quality': 85}, 120)
            data = shot.get('result', {}).get('data')
            if data:
                out = os.path.join(SHOT_DIR, 'focus-nav.jpg')
                with open(out, 'wb') as f: f.write(base64.b64decode(data))
                print('截图:', out, flush=True)
        finally:
            ws.close()
    finally:
        p.terminate()
        try: p.wait(timeout=10)
        except Exception: p.kill()
    return 0


if __name__ == '__main__':
    sys.exit(main())

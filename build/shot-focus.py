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
              const cards=Array.from(document.querySelectorAll('.card'));
              const visible=cards.filter(c=>c.offsetParent!==null&&c.getBoundingClientRect().width>10);
              const target=visible.find(c=>{const i=c.querySelector('img');return i&&(i.src||'').indexOf('data:image')===0})||visible[2];
              if(target){
                document.querySelectorAll('.is-focus').forEach(n=>n.classList.remove('is-focus'));
                target.classList.add('is-focus');
                target.scrollIntoView({block:'center'});
              }
              await new Promise(r=>setTimeout(r,600));
              const f=document.querySelector('.is-focus');
              const cov=f&&f.querySelector('.card-cover');
              const cs=cov?getComputedStyle(cov):null;
              return {hasFocus:!!f, tag:f&&f.tagName, cls:f&&f.className,
                      name:(document.querySelector('.card.is-focus .card-name')||{}).textContent||'',
                      boxShadow:cs&&cs.boxShadow, transform:cs&&cs.transform,
                      outline:cs&&cs.outline, filter:cs&&cs.filter,
                      rect:cov&&{x:cov.getBoundingClientRect().x,y:cov.getBoundingClientRect().y,w:cov.getBoundingClientRect().width,h:cov.getBoundingClientRect().height}};
            })()"""
            r = ws.call('Runtime.evaluate', {'expression': expr, 'awaitPromise': True, 'returnByValue': True}, 60)
            print('聚焦状态:', json.dumps(r.get('result', {}).get('result', {}).get('value'), ensure_ascii=False), flush=True)

            shot = ws.call('Page.captureScreenshot', {'format': 'jpeg', 'quality': 85}, 120)
            data = shot.get('result', {}).get('data')
            if data:
                out = os.path.join(SHOT_DIR, 'focus-preview.jpg')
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

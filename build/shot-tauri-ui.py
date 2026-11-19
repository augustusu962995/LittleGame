# -*- coding: utf-8 -*-
"""用 Rust(Tauri) 版真实界面截图，替换官网素材。"""
import base64, importlib.util, json, os, shutil, subprocess, sys, time

ROOT = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou'
SRC = r'D:\点游'                       # 真实库（601 游戏，有封面）
DST = r'D:\tmp-dianyou-shot'
EXE_SRC = os.path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe')
SHOT_DIR = os.path.join(ROOT, 'dianyou-site', 'assets')
PORT = 9433

_spec = importlib.util.spec_from_file_location('pf', os.path.join(ROOT, 'build', 'probe-tauri-fresh.py'))
_m = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_m)
json_get, WS = _m.json_get, _m.WS

VIEWS = [
    ('home', r"""(async()=>{document.querySelector('.tab[data-view="home"]').click();await new Promise(r=>setTimeout(r,1500));return 'ok'})()""", 'home.jpg'),
    ('all',  r"""(async()=>{document.querySelector('.tab[data-view="all"]').click();await new Promise(r=>setTimeout(r,1500));return 'ok'})()""", 'hall.jpg'),
    # STEAM 分类下封面齐全，作为官网"游戏大厅"展示图
    ('steam', r"""(async()=>{document.querySelector('.tab[data-view="all"]').click();await new Promise(r=>setTimeout(r,600));
      const b=document.querySelector('[data-platform="STEAM"]');if(b)b.click();
      await new Promise(r=>setTimeout(r,1800));return b?('ok:'+b.textContent.trim()):'no-btn'})()""", 'hall-steam.png'),
]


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
        if not target:
            print('✖ 无 CDP target'); return 1

        ws = WS(target['webSocketDebuggerUrl'])
        try:
            ws.call('Runtime.enable'); ws.call('Page.enable')
            # 等页面就绪 + 注册试用（首次运行有授权门）
            for expr in [
                r"""(async()=>{for(let i=0;i<40;i++){if(document.querySelector('.tab'))return 'ready';await new Promise(r=>setTimeout(r,250));}return 'timeout'})()""",
                r"""(async()=>{try{return await window.__TAURI__.core.invoke('license_register',{email:'shot@example.com'})}catch(e){return String(e)}})()""",
            ]:
                r = ws.call('Runtime.evaluate', {'expression': expr, 'awaitPromise': True, 'returnByValue': True}, 60)
                print('准备:', r.get('result', {}).get('result', {}).get('value'), flush=True)
            time.sleep(2)

            for name, expr, filename in VIEWS:
                ws.call('Runtime.evaluate', {'expression': expr, 'awaitPromise': True, 'returnByValue': True}, 60)
                shot = ws.call('Page.captureScreenshot', {'format': 'jpeg', 'quality': 82}, 120)
                data = shot.get('result', {}).get('data')
                if not data:
                    print('✖ 截图失败', name); continue
                out = os.path.join(SHOT_DIR, filename.replace('.jpg', '-rust.jpg'))
                with open(out, 'wb') as f: f.write(base64.b64decode(data))
                print('截图:', out, flush=True)

                # 首页额外截一张"从这里开始"封面墙，当作官网 hall 图
                if name == 'home':
                    # 从 DOM 精确取"从这里开始"标题下的卡片容器位置
                    rect_expr = r"""(()=>{
                      const all=Array.from(document.querySelectorAll('*'));
                      const el=all.find(e=>e.childElementCount===0 && (e.textContent||'').trim()==='从这里开始');
                      if(!el) return null;
                      const r=el.getBoundingClientRect();
                      // 标题下方就是封面卡片行，640x160 左右
                      return {x:Math.max(0,r.x-10),y:Math.max(0,r.y+20),
                              width:Math.min(1100,window.innerWidth-40),height:190};
                    })()"""
                    rr = ws.call('Runtime.evaluate', {'expression': rect_expr, 'returnByValue': True}, 60)
                    box = rr.get('result', {}).get('result', {}).get('value')
                    print('封面墙区域:', box, flush=True)
                    if box and box.get('width', 0) > 300:
                        params = {'format': 'jpeg', 'quality': 82, 'clip': {'x': box['x'], 'y': box['y'],
                                  'width': box['width'], 'height': box['height'], 'scale': 1}}
                        sh = ws.call('Page.captureScreenshot', params, 120)
                        d2 = sh.get('result', {}).get('data')
                        if d2:
                            out2 = os.path.join(SHOT_DIR, 'hall-wall-rust.jpg')
                            with open(out2, 'wb') as f: f.write(base64.b64decode(d2))
                            print('截图:', out2, flush=True)
        finally:
            ws.close()
    finally:
        p.terminate()
        try: p.wait(timeout=10)
        except Exception: p.kill()
    return 0


if __name__ == '__main__':
    sys.exit(main())

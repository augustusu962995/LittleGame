# -*- coding: utf-8 -*-
"""验证补封面进度条与结果反馈。"""
import importlib.util, json, os, shutil, subprocess, sys, time

ROOT = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou'
SRC = r'D:\点游'
DST = r'D:\tmp-dianyou-prog'
EXE = os.path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe')
PORT = 9437

_spec = importlib.util.spec_from_file_location('pf', os.path.join(ROOT, 'build', 'probe-tauri-fresh.py'))
_m = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_m)
json_get, WS = _m.json_get, _m.WS

SNAP = r"""(()=>{
  const box=document.querySelector('#coverProgress');
  const g=id=>{const e=document.querySelector('#'+id);return e?e.textContent.trim():null};
  return {boxHidden:box?box.hidden:null, label:g('coverProgLabel'), count:g('coverProgCount'),
          barWidth:document.querySelector('#coverProgBar')?.style.width,
          status:g('coverStatus')};
})()"""


def main():
    if os.path.isdir(DST): shutil.rmtree(DST, ignore_errors=True)
    os.makedirs(DST, exist_ok=True)
    shutil.copytree(os.path.join(SRC, 'data'), os.path.join(DST, 'data'))
    exe = os.path.join(DST, '点游.exe'); shutil.copy(EXE, exe)
    env = dict(os.environ); env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']=f'--remote-debugging-port={PORT}'
    p = subprocess.Popen([exe], cwd=DST, env=env)
    try:
        target=None
        for _ in range(40):
            time.sleep(0.5)
            try:
                for t in json_get(f'http://127.0.0.1:{PORT}/json'):
                    if t.get('type')=='page' and t.get('webSocketDebuggerUrl'): target=t;break
            except Exception: pass
            if target: break
        if not target: print('✖ 无 CDP'); return 1
        ws=WS(target['webSocketDebuggerUrl'])
        try:
            ws.call('Runtime.enable')
            ws.call('Runtime.evaluate',{'expression':r"""(async()=>{for(let i=0;i<40;i++){if(document.querySelector('#coverBtn'))return 1;await new Promise(r=>setTimeout(r,250));}return 0})()""",'awaitPromise':True,'returnByValue':True},60)
            ws.call('Runtime.evaluate',{'expression':r"""(async()=>{try{return await window.__TAURI__.core.invoke('license_register',{email:'prog@example.com'})}catch(e){return String(e)}})()""",'awaitPromise':True,'returnByValue':True},60)
            time.sleep(1)
            # 打开设置页（coverBtn 在设置面板里）
            r=ws.call('Runtime.evaluate',{'expression':r"""(async()=>{
              const btn=document.querySelector('#coverBtn');
              if(!btn){ // 找设置入口
                const s=[...document.querySelectorAll('*')].find(e=>(e.textContent||'').trim()==='设置');
                if(s)s.click(); await new Promise(r=>setTimeout(r,600));
              }
              const ov=document.querySelector('#settingsOverlay');
              if(ov)ov.hidden=false;
              await new Promise(r=>setTimeout(r,400));
              return !!document.querySelector('#coverBtn');
            })()""",'awaitPromise':True,'returnByValue':True},60)
            print('设置面板就绪:',r.get('result',{}).get('result',{}).get('value'),flush=True)
            # 点击补封面
            ws.call('Runtime.evaluate',{'expression':r"""(()=>{const b=document.querySelector('#coverBtn');if(b)b.click();return !!b})()""",'returnByValue':True},60)
            for i in range(8):
                time.sleep(1)
                s=ws.call('Runtime.evaluate',{'expression':SNAP,'returnByValue':True},60)
                print(f'  t={i+1}s',json.dumps(s.get('result',{}).get('result',{}).get('value'),ensure_ascii=False),flush=True)
        finally: ws.close()
    finally:
        p.terminate()
        try: p.wait(timeout=10)
        except Exception: p.kill()
    return 0

if __name__=='__main__': sys.exit(main())

# -*- coding: utf-8 -*-
"""诊断手柄导航：抓两个"全部游戏"按钮坐标，模拟方向键看焦点跳到哪。"""
import importlib.util, json, os, shutil, subprocess, sys, time

ROOT = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou'
SRC = r'D:\点游'
DST = r'D:\tmp-dianyou-nav'
EXE = os.path.join(ROOT, 'tauri-app', 'src-tauri', 'target', 'release', 'dianyou-tauri.exe')
PORT = 9436

_spec = importlib.util.spec_from_file_location('pf', os.path.join(ROOT, 'build', 'probe-tauri-fresh.py'))
_m = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_m)
json_get, WS = _m.json_get, _m.WS

# 抓两处"全部游戏" + 平台栏所有可聚焦项的坐标
EXPR_MAP = r"""(()=>{
  const out=[];
  document.querySelectorAll('.tab, .pb-item, .hall-tab').forEach(e=>{
    const r=e.getBoundingClientRect();
    if(r.width<4||r.height<4) return;
    out.push({cls:e.className, txt:(e.textContent||'').trim().slice(0,20),
              view:e.dataset.view||'', plat:e.dataset.platform||'',
              x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)});
  });
  return out;
})()"""

# focusEl 到指定元素后按方向键，返回焦点落点
EXPR_STEP = r"""(async(dir, sel)=>{
  const el=document.querySelector(sel);
  if(!el) return {err:'no el '+sel};
  const mf=window.__moveSpatial || (window.__TAURI__?null:null);
  // 直接派发键盘事件走应用自己的处理链
  el.scrollIntoView({block:'center'});
  // 手动设置焦点（模拟手柄停在上面）
  document.querySelectorAll('.is-focus').forEach(n=>n.classList.remove('is-focus'));
  el.classList.add('is-focus');
  await new Promise(r=>setTimeout(r,150));
  const key={down:'ArrowDown',up:'ArrowUp',left:'ArrowLeft',right:'ArrowRight'}[dir];
  window.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
  document.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
  await new Promise(r=>setTimeout(r,250));
  const f=document.querySelector('.is-focus');
  const r=f&&f.getBoundingClientRect();
  return {focused:f?{cls:f.className,txt:(f.textContent||'').trim().slice(0,20),
          view:f.dataset.view||'',plat:f.dataset.platform||'',
          x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}:null};
})"""


def main():
    if os.path.isdir(DST): shutil.rmtree(DST, ignore_errors=True)
    os.makedirs(DST, exist_ok=True)
    shutil.copytree(os.path.join(SRC, 'data'), os.path.join(DST, 'data'))
    exe = os.path.join(DST, '点游.exe'); shutil.copy(EXE, exe)
    env = dict(os.environ); env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = f'--remote-debugging-port={PORT}'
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
            ws.call('Runtime.evaluate', {'expression':r"""(async()=>{for(let i=0;i<40;i++){if(document.querySelector('.pb-item'))return 1;await new Promise(r=>setTimeout(r,250));}return 0})()""",'awaitPromise':True,'returnByValue':True},60)
            ws.call('Runtime.evaluate', {'expression':r"""(async()=>{try{return await window.__TAURI__.core.invoke('license_register',{email:'nav@example.com'})}catch(e){return String(e)}})()""",'awaitPromise':True,'returnByValue':True},60)
            time.sleep(2)
            # 切到全部游戏页
            ws.call('Runtime.evaluate', {'expression':r"""(async()=>{document.querySelector('.tab[data-view="all"]').click();await new Promise(r=>setTimeout(r,1200));return 1})()""",'awaitPromise':True,'returnByValue':True},60)
            m=ws.call('Runtime.evaluate',{'expression':EXPR_MAP,'returnByValue':True},60)
            items=m.get('result',{}).get('result',{}).get('value',[])
            print('=== 顶部/平台栏可聚焦项坐标 ===')
            for it in items: print(' ',json.dumps(it,ensure_ascii=False))
            # 诊断 moveSpatial 从平台栏[全部游戏]按right的候选评分
            expr_dbg=r"""(async()=>{
              const cur=document.querySelector('.pb-item[data-platform="all"]');
              const cr=cur.getBoundingClientRect(),cx=cr.left+cr.width/2,cy=cr.top+cr.height/2;
              const sels='.pb-item, .tab, .hero-actions .btn, .card, .pf-card, .pt-pill, .link-btn, .tile, .set-tab, .hall-tab, .hall-tool, .hall-sort';
              const list=[...document.querySelectorAll(sels)].filter(e=>e.offsetParent!==null);
              const out=[];
              for(const el of list){
                if(el===cur)continue;
                const r=el.getBoundingClientRect(); if(r.width<4||r.height<4)continue;
                const x=r.left+r.width/2,y=r.top+r.height/2,dx=x-cx,dy=y-cy;
                if(dx<16)continue;
                const score=dx+Math.abs(dy)*2.4;
                if(score<600) out.push({txt:(el.textContent||'').trim().slice(0,12),cls:el.className.slice(0,20),dx:Math.round(dx),dy:Math.round(dy),score:Math.round(score)});
              }
              out.sort((a,b)=>a.score-b.score);
              return out.slice(0,8);
            })()"""
            dg=ws.call('Runtime.evaluate',{'expression':expr_dbg,'awaitPromise':True,'returnByValue':True},60)
            print('=== 按right候选评分(越小越优先) ===')
            for it in (dg.get('result',{}).get('result',{}).get('value',[]) or []): print('  ',json.dumps(it,ensure_ascii=False))
            # 真实轨迹：先聚焦到平台栏"全部游戏"，再连续按右键，记录每步落点
            # 用应用自己的 click 让它进入焦点状态，然后靠键盘走
            seq=r"""(async()=>{
              const log=[];
              const snap=()=>{const f=document.querySelector('.is-focus');if(!f)return null;
                const r=f.getBoundingClientRect();
                return {txt:(f.textContent||'').trim().replace(/\s+/g,' ').slice(0,14),
                        cls:f.className.replace(/is-focus|is-focused/g,'').trim().slice(0,16),
                        view:f.dataset.view||'',plat:f.dataset.platform||'',
                        x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};};
              // 模拟手柄：先用键盘走/直接点平台栏按钮激活，验证焦点落回该按钮
              const start=document.querySelector('.pb-item[data-platform="all"]');
              start.click();
              await new Promise(r=>setTimeout(r,400));
              const diag={isFocusCount:document.querySelectorAll('.is-focus').length,
                pbAllExists:!!document.querySelector('.pb-item[data-platform="all"]'),
                pbAllHasFocus:!!document.querySelector('.pb-item[data-platform="all"].is-focus'),
                anyFocusTxt:(document.querySelector('.is-focus')||{}).textContent?.trim().slice(0,20)||null};
              log.push({step:'activate-pb-all',at:snap(),diag});
              for(let i=0;i<6;i++){
                window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
                await new Promise(r=>setTimeout(r,220));
                log.push({step:'right'+(i+1),at:snap()});
              }
              return log;
            })()"""
            rr=ws.call('Runtime.evaluate',{'expression':seq,'awaitPromise':True,'returnByValue':True},120)
            log=rr.get('result',{}).get('result',{}).get('value',[])
            print('=== 从平台栏[全部游戏]连续按右键的真实轨迹 ===')
            for e in (log or []): print('  ',e.get('step'),'->',json.dumps(e.get('at'),ensure_ascii=False))
        finally: ws.close()
    finally:
        p.terminate()
        try: p.wait(timeout=10)
        except Exception: p.kill()
    return 0

if __name__=='__main__': sys.exit(main())

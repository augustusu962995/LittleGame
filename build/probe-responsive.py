# -*- coding: utf-8 -*-
"""用 CDP 模拟电脑/平板/手机三种视口，验证官网响应式布局。"""
import base64, importlib.util, json, os, sys

ROOT = r'D:\迅雷下载\2026-11-17-21-46-41\dianyou'
SHOT_DIR = os.path.join(ROOT, 'dianyou-site', 'assets')
URL = 'https://www.workbuddy.link/p/OTYI5MwGyV6YWU0lOZe0fW'
PORT = 9440

_spec = importlib.util.spec_from_file_location('pf', os.path.join(ROOT, 'build', 'probe-tauri-fresh.py'))
_m = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_m)
json_get, WS = _m.json_get, _m.WS

DEVICES = [
    ('desktop', 1366, 900, 1),
    ('tablet', 820, 1180, 1),
    ('mobile', 390, 844, 2),
]

CHECK = r"""(()=>{
  const cw=document.documentElement.clientWidth;
  const h1=document.querySelector('h1');
  const nav=document.querySelector('nav');
  const hero=document.querySelector('.hero .wrap');
  const overflow=document.documentElement.scrollWidth>document.documentElement.clientWidth+2;
  return {clientWidth:cw, bodyScrollW:document.body.scrollWidth, overflowX:overflow,
    navVisible:nav?getComputedStyle(nav).display!=='none':null,
    heroCols:hero?getComputedStyle(hero).gridTemplateColumns:null,
    h1Size:h1?getComputedStyle(h1).fontSize:null,
    heroPadTop:getComputedStyle(document.querySelector('.hero')).paddingTop};
})()"""


def main():
    import subprocess, time
    # 用独立 Chrome/CDP 不方便，直接连已打开的 WorkBuddy 浏览器标签
    tabs = json_get(f'http://127.0.0.1:9333/json') if False else None
    # 通过传入的 CDP port（由调用方保证浏览器已开 debug），这里用固定端口尝试
    print('请在浏览器打开官网后，把 CDP 端口对应标签传入；本脚本用环境变量 CDP_WS')
    ws_url = os.environ.get('CDP_WS')
    if not ws_url:
        print('缺少 CDP_WS'); return 1
    ws = WS(ws_url)
    try:
        ws.call('Page.enable'); ws.call('Runtime.enable')
        ws.call('Page.navigate', {'url': URL})
        time.sleep(4)
        for name, w, h, scale in DEVICES:
            ws.call('Emulation.setDeviceMetricsOverride',
                    {'width': w, 'height': h, 'deviceScaleFactor': scale, 'mobile': name=='mobile'})
            time.sleep(1.5)
            r = ws.call('Runtime.evaluate', {'expression': CHECK, 'returnByValue': True}, 60)
            v = r.get('result', {}).get('result', {}).get('value')
            print(f'{name:8s} {w}x{h}:', json.dumps(v, ensure_ascii=False), flush=True)
            sh = ws.call('Page.captureScreenshot', {'format': 'jpeg', 'quality': 80}, 120)
            d = sh.get('result', {}).get('data')
            if d:
                out = os.path.join(SHOT_DIR, f'responsive-{name}.jpg')
                with open(out, 'wb') as f: f.write(base64.b64decode(d))
                print('  截图:', out, flush=True)
        ws.call('Emulation.clearDeviceMetricsOverride')
    finally:
        ws.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())

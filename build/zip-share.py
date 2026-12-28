# -*- coding: utf-8 -*-
"""把 build/share/点游 打成可下载的 zip（根目录为「点游」）。"""
import os
import sys
import time
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'share')
SRC = os.path.join(ROOT, '点游')
VERSION = sys.argv[1] if len(sys.argv) > 1 else '1.16.3'
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join('D:\\', f'点游-分享版-v{VERSION}.zip')

if not os.path.isdir(SRC):
    raise SystemExit('分享目录不存在：' + SRC)


def collect(base):
    items, empty_dirs = [], []
    for cur, dirs, files in os.walk(base):
        dirs.sort()
        for name in sorted(dirs):
            full = os.path.join(cur, name)
            if not os.listdir(full):  # 空目录（如 GAME/ 下各平台）必须显式写入 zip，否则解压后消失
                empty_dirs.append(os.path.relpath(full, base).replace(os.sep, '/'))
        for name in sorted(files):
            full = os.path.join(cur, name)
            rel = os.path.relpath(full, base)
            items.append((full, rel, os.path.getsize(full)))
    return items, empty_dirs


items, empty_dirs = collect(SRC)
total = sum(s for _, _, s in items)
print(f'文件数 {len(items)}，空目录 {len(empty_dirs)}，原始大小 {total / 1048576:.1f} MB')

start = time.time()
with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for rel in empty_dirs:
        zf.writestr('点游/' + rel + '/', '')
    for i, (full, rel, size) in enumerate(items, 1):
        zf.write(full, os.path.join('点游', rel))
        if i % 400 == 0:
            print(f'  {i}/{len(items)} … {time.time() - start:.0f}s', flush=True)

print(f'已生成 {OUT}')
print(f'大小 {os.path.getsize(OUT) / 1048576:.1f} MB，耗时 {time.time() - start:.0f}s')

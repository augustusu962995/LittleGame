# -*- coding: utf-8 -*-
"""把任意目录打成 zip：python zip-dir.py <源目录> <输出zip> <包内根目录名>"""
import os
import sys
import time
import zipfile

if len(sys.argv) < 4:
    raise SystemExit('用法：python zip-dir.py <源目录> <输出zip> <包内根目录名>')
SRC, OUT, ROOT_NAME = sys.argv[1], sys.argv[2], sys.argv[3]
if not os.path.isdir(SRC):
    raise SystemExit('目录不存在：' + SRC)

items = []
for cur, dirs, files in os.walk(SRC):
    dirs.sort()
    for name in sorted(files):
        full = os.path.join(cur, name)
        items.append((full, os.path.relpath(full, SRC)))

print(f'文件数 {len(items)}，原始大小 {sum(os.path.getsize(f) for f, _ in items) / 1048576:.1f} MB')
start = time.time()
with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for i, (full, rel) in enumerate(items, 1):
        zf.write(full, os.path.join(ROOT_NAME, rel))
        if i % 200 == 0:
            print(f'  {i}/{len(items)} … {time.time() - start:.0f}s', flush=True)

print(f'已生成 {OUT}')
print(f'大小 {os.path.getsize(OUT) / 1048576:.1f} MB，耗时 {time.time() - start:.0f}s')

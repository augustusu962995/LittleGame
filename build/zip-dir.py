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

items = []       # (磁盘路径, 包内相对路径) —— 文件
empty_dirs = []  # 包内相对路径，带尾部 / —— 目录条目（含空目录，保证解压后目录存在）
for cur, dirs, files in os.walk(SRC):
    dirs.sort()
    # 记录所有目录（含空目录）；Windows 资源管理器与解压软件都依赖目录条目来还原空文件夹
    for name in dirs:
        full_dir = os.path.join(cur, name)
        rel_dir = os.path.relpath(full_dir, SRC).replace(os.sep, '/') + '/'
        empty_dirs.append(rel_dir)
    for name in sorted(files):
        full = os.path.join(cur, name)
        items.append((full, os.path.relpath(full, SRC)))

print(f'文件数 {len(items)}，目录数 {len(empty_dirs)}，原始大小 {sum(os.path.getsize(f) for f, _ in items) / 1048576:.1f} MB')
start = time.time()
with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    # 先写目录条目（空目录也会出现在 zip 里）
    for rel_dir in empty_dirs:
        zf.writestr(ROOT_NAME + '/' + rel_dir, b'')
    for i, (full, rel) in enumerate(items, 1):
        zf.write(full, os.path.join(ROOT_NAME, rel))
        if i % 200 == 0:
            print(f'  {i}/{len(items)} … {time.time() - start:.0f}s', flush=True)

print(f'已生成 {OUT}')
print(f'大小 {os.path.getsize(OUT) / 1048576:.1f} MB，耗时 {time.time() - start:.0f}s')

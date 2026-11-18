import glob, struct, os

rb = r'D:\$RECYCLE.BIN\S-1-5-21-170143965-1279637842-247721944-500'
for name in ['$IUDZR3D', '$INRK07O.zip', '$IPCEENO', '$IAJ4O5S']:
    f = os.path.join(rb, name)
    if not os.path.exists(f):
        continue
    b = open(f, 'rb').read()
    size = struct.unpack('<Q', b[8:16])[0]
    print('===', name, 'size', size, 'bytes ===')
    for enc in ['utf-16-le', 'utf-8', 'gbk']:
        try:
            s = b[28:].decode(enc).rstrip('\x00')
            if '点游' in s or '\\' in s or '/' in s:
                print(' ', enc, ':', repr(s[:200]))
                break
        except Exception:
            pass

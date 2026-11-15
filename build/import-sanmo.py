# -*- coding: utf-8 -*-
"""
把山猫整合包（Playnite）里已有的封面导入点游 LittleGame。

只读取 Playnite 的 library/games.db 与 library/files 图片，不修改山猫任何文件。
games.db 被运行中的山猫独占时，先复制一份再解析。

用法：
  python build/import-sanmo.py            # 预演，只打印匹配统计
  python build/import-sanmo.py --apply    # 真正复制封面并更新 library.json
"""
import io
import json
import os
import re
import shutil
import struct
import sys
from collections import defaultdict

SANMO = 'D:/wingamepros/Playnite/library'
DIY_DATA = 'D:/点游/data'
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DB_COPY = os.path.join(ROOT, 'data', 'sm-games.db')

ROM_EXT = (r'(?:zip|7z|nes|fds|sfc|smc|gba|gb|gbc|md|gen|bin|iso|chd|cue|pbp|'
           r'cso|nsp|xci|nsz|3ds|cia|wbfs|rvz|z64|n64|v64|exe|lnk|url|bat|'
           r'nro|dol|elf|wua|wad)')
ROM_RE = re.compile(rb'([^\x00\\/:*?"<>|\r\n]{1,120}\.(?:' + ROM_EXT.encode() + rb'))\b', re.I)
FIELD_RE = re.compile(rb'\x02(Path|Name|InstallDirectory|SortingName|Roms)\x00')
COVER_RE = re.compile(rb'\x02CoverImage\x00')

HACK = re.compile(r'(无限命|无限血|无敌版|无敌|加强版|汉化版|中文版|修改版|完全版|'
                  r'整合版|典藏版|国际版|日版|欧版|美版|版本|作弊|不减|齐全|完美|'
                  r'hack|HACK|改版|原版|简体|繁体|\bUSA\b|\bEurope\b|\bJapan\b|\bWorld\b)')


def norm(s):
    """归一化游戏名，用于跨库匹配"""
    s = HACK.sub(' ', str(s or ''))
    s = re.sub(r'[（(][^）)]*[）)]', ' ', s)
    s = re.sub(r'[^0-9a-zA-Z\u4e00-\u9fff]+', '', s)
    return s.lower()


def strval(seg, p):
    if p + 4 > len(seg):
        return None
    ln = struct.unpack_from('<i', seg, p)[0]
    if not (0 < ln < 600 and p + 4 + ln <= len(seg)):
        return None
    return seg[p + 4:p + 4 + ln - 1]


def read_db():
    src = os.path.join(SANMO, 'games.db')
    if os.path.exists(DB_COPY) and os.path.getsize(DB_COPY) > 10000:
        return open(DB_COPY, 'rb').read()
    try:
        shutil.copy2(src, DB_COPY)
    except Exception as e:
        print('无法读取 games.db：', e)
        print('请先关闭山猫前端（WingamePros.exe）后重试。')
        sys.exit(1)
    return open(DB_COPY, 'rb').read()


def parse_doc(d, start, limit):
    """按 BSON 结构解析单条 LiteDB 文档，返回字段、结束偏移。

    只在自己的文档边界内找 ROM，避免把相邻游戏的封面串过来。
    """
    off = start
    out = {}
    names = []
    try:
        while off < limit:
            t = d[off]
            off += 1
            if t == 0:
                return out, names, off, True
            z = d.find(b'\x00', off, limit)
            if z < 0:
                break
            key = d[off:z].decode('utf8', 'replace')
            off = z + 1
            if t == 0x02:  # string
                ln = struct.unpack_from('<i', d, off)[0]
                off += 4
                if not (0 < ln < 4000 and off + ln <= limit):
                    break
                v = d[off:off + ln - 1].decode('utf8', 'replace')
                off += ln
                out[key] = v
                if key in ('Name', 'SortingName'):
                    names.append(v.strip())
            elif t == 0x10:  # int32
                out[key] = struct.unpack_from('<i', d, off)[0]
                off += 4
            elif t in (0x12, 0x09, 0x01):
                out[key] = struct.unpack_from('<q' if t in (0x12, 0x09) else '<d', d, off)[0]
                off += 8
            elif t == 0x08:
                out[key] = bool(d[off])
                off += 1
            elif t in (0x0A, 0x06):
                out[key] = None
            elif t == 0x05:  # binary
                ln = struct.unpack_from('<i', d, off)[0]
                off += 4
                if ln < 0 or off + ln + 1 > limit:
                    break
                off += ln + 1
            elif t in (0x03, 0x04):  # 子文档 / 数组
                ln = struct.unpack_from('<i', d, off)[0]
                if ln < 5 or off + ln > limit:
                    break
                sub, subnames, _, _ = parse_doc(d, off + 4, off + ln - 1)
                for k, v in sub.items():
                    if k in ('Name', 'SortingName') and isinstance(v, str):
                        names.append(v.strip())
                off += ln
            else:
                break
    except Exception:
        pass
    return out, names, off, False


def parse_records(d):
    n = len(d)
    out = []
    for m in re.finditer(rb'\x05_id\x00', d):
        st = m.start()
        fields, names, end, closed = parse_doc(d, st, min(n, st + 8000))
        cover = fields.get('CoverImage')
        if not cover or '/' not in cover.replace('\\', '/'):
            continue
        cover = cover.replace('\\', '/')
        install = fields.get('InstallDirectory', '').replace('\\', '/')
        platform_dir = install.rstrip('/').split('/')[-1] if install else ''
        # ROM 名只在本条文档的字节范围内查找
        roms = []
        if closed:
            seg = d[st:end]
            for rm in ROM_RE.finditer(seg):
                roms.append(os.path.basename(rm.group(1).decode('utf8', 'replace')))
        out.append({
            'cover': cover,
            'platform': platform_dir,
            'roms': list(dict.fromkeys(roms))[:12],
            'names': list(dict.fromkeys(x for x in names if 0 < len(x) < 80))[:20],
            'closed': closed
        })
    return out


def optimize_image(path):
    """大图压一压，封面墙滚动才不卡（保持原文件名，库不用改）"""
    try:
        from PIL import Image
        if os.path.getsize(path) < 700 * 1024:
            return
        im = Image.open(path)
        im.thumbnail((1000, 1000), Image.LANCZOS)
        if im.mode in ('RGBA', 'P', 'LA'):
            im = im.convert('RGB')
        ext = os.path.splitext(path)[1].lower()
        if ext in ('.jpg', '.jpeg'):
            im.save(path, 'JPEG', quality=86, optimize=True)
        elif ext == '.webp':
            im.save(path, 'WEBP', quality=86)
        else:
            im.save(path, 'PNG', optimize=True)
    except Exception:
        pass


def main():
    apply = '--apply' in sys.argv
    d = read_db()
    records = parse_records(d)
    print('山猫库封面记录：', len(records))

    rom_map = {}       # 平台+文件名 → 封面（最精确）
    rom_loose = {}     # 仅文件名 → 封面
    name_map = {}      # 归一化游戏名 → 封面
    name_scoped = {}   # 平台+归一化游戏名 → 封面
    for r in records:
        pf = str(r.get('platform') or '').lower()
        for rom in r['roms']:
            base = os.path.basename(rom).lower()
            if pf:
                rom_map.setdefault(pf + '|' + base, r['cover'])
            rom_loose.setdefault(base, r['cover'])
        for nm in r['names']:
            key = norm(nm)
            if len(key) >= 2:
                name_map.setdefault(key, r['cover'])
                if pf:
                    name_scoped.setdefault(pf + '|' + key, r['cover'])
    print('ROM 索引：精确', len(rom_map), '/ 宽松', len(rom_loose),
          '| 游戏名索引：', len(name_map))

    lib_path = os.path.join(DIY_DATA, 'library.json')
    lib = json.load(io.open(lib_path, encoding='utf8'))
    games = lib.get('games', [])

    hits = []
    by_platform = defaultdict(int)
    for g in games:
        # 用户手动指定的封面优先保留；其余一律用山猫封面重新匹配
        if g.get('localCover'):
            continue
        cover = None
        how = ''
        pf = str(g.get('platform') or '').lower()
        base = os.path.basename(str(g.get('path', '')).replace('\\', '/')).lower()
        stem = os.path.splitext(base)[0]
        key = norm(g.get('title'))
        if pf + '|' + base in rom_map:
            cover, how = rom_map[pf + '|' + base], 'exact'
        elif base in rom_loose:
            cover, how = rom_loose[base], 'rom'
        elif pf + '|' + key in name_scoped:
            cover, how = name_scoped[pf + '|' + key], 'title-exact'
        elif stem in name_map:
            cover, how = name_map[stem], 'stem'
        elif len(key) >= 2 and key in name_map:
            cover, how = name_map[key], 'title'
        if not cover:
            # 去掉数字后缀再试一次（如「双截龙2」→「双截龙」）
            key2 = re.sub(r'\d+$', '', key)
            if len(key2) >= 2:
                if pf + '|' + key2 in name_scoped:
                    cover, how = name_scoped[pf + '|' + key2], 'title-loose'
                elif key2 in name_map:
                    cover, how = name_map[key2], 'title-loose'
        if cover:
            hits.append((g, cover, how))
            by_platform[g.get('platform')] += 1

    print('可匹配封面：', len(hits), '/ 游戏总数', len(games),
          '（已有封面', sum(1 for g in games if g.get('cover')), '）')
    print('按平台：', dict(sorted(by_platform.items(), key=lambda x: -x[1])))
    how_count = defaultdict(int)
    for _, _, how in hits:
        how_count[how] += 1
    print('匹配方式：', dict(how_count))
    print('样例：')
    for g, c, how in hits[:12]:
        print(' ', how.ljust(12), str(g.get('platform')).ljust(8), str(g.get('title'))[:26].ljust(28), '<-', c[-42:])

    hit_ids = {x[0]['id'] for x in hits}
    missing = [g for g in games if not g.get('localCover') and g['id'] not in hit_ids]
    print('仍未匹配：', len(missing), '例：', [str(g.get('title'))[:18] for g in missing[:12]])

    if not apply:
        print('\n预演结束。加 --apply 才会真正导入。')
        return

    # 备份
    bak = lib_path.replace('.json', '.bak.json')
    shutil.copy2(lib_path, bak)
    cover_dir = os.path.join(DIY_DATA, 'covers')
    copied = 0
    failed = 0
    for g, rel, how in hits:
        src = os.path.join(SANMO, 'files', rel.replace('/', os.sep))
        if not os.path.exists(src):
            failed += 1
            continue
        ext = os.path.splitext(src)[1].lower()
        if ext not in ('.jpg', '.jpeg', '.png', '.webp'):
            ext = '.jpg'
        pf_dir = os.path.join(cover_dir, str(g.get('platform')))
        os.makedirs(pf_dir, exist_ok=True)
        dst_name = g['id'] + '.jpg'
        dst = os.path.join(pf_dir, dst_name)
        try:
            # 统一转成压缩 JPEG：体积小、格式统一、封面墙滚动不卡
            from PIL import Image
            im = Image.open(src)
            im.thumbnail((1000, 1000), Image.LANCZOS)
            if im.mode in ('RGBA', 'P', 'LA'):
                im = im.convert('RGB')
            im.save(dst, 'JPEG', quality=86, optimize=True)
            im.close()
        except Exception:
            dst_name = g['id'] + ext
            dst = os.path.join(pf_dir, dst_name)
            shutil.copy2(src, dst)
            optimize_image(dst)
            # 同一游戏残留的其它扩展名封面（上一轮导入留下的）清掉
            for old_ext in ('.jpg', '.jpeg', '.png', '.webp'):
                old = os.path.join(pf_dir, g['id'] + old_ext)
                if old != dst and os.path.exists(old):
                    os.remove(old)
        except Exception as e:
            print('复制失败', g.get('title'), e)
            failed += 1
            continue
        g['cover'] = str(g.get('platform')) + '/' + dst_name
        g.pop('coverTried', None)
        copied += 1

    # 没匹配上的游戏：清掉旧封面（避免残留上一轮错配图），Steam 官方封面保留
    cleaned = 0
    for g in missing:
        if g.get('platform') == 'STEAM' or g.get('localCover'):
            continue
        pf_dir = os.path.join(cover_dir, str(g.get('platform')))
        for old_ext in ('.jpg', '.jpeg', '.png', '.webp'):
            old = os.path.join(pf_dir, g['id'] + old_ext)
            if os.path.exists(old):
                os.remove(old)
        if g.get('cover'):
            cleaned += 1
        g.pop('cover', None)

    json.dump(lib, io.open(lib_path, 'w', encoding='utf8'), ensure_ascii=False, indent=1)
    print('\n已导入封面：', copied, '失败：', failed, '| 清理未匹配旧封面：', cleaned)
    print('library.json 已更新，原文件备份在：', bak)


if __name__ == '__main__':
    main()

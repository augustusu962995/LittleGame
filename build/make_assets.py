# -*- coding: utf-8 -*-
"""生成 点游 LittleGame 品牌图标：金色手柄 + 中心光点"""

import os
from PIL import Image, ImageDraw, ImageFilter

OUT = os.path.dirname(os.path.abspath(__file__))

GOLD_HI = (255, 246, 219)
GOLD_MID = (232, 195, 122)
GOLD_LO = (166, 116, 54)
BG_TOP = (24, 24, 33)
BG_BOT = (8, 8, 12)
CUT = (11, 11, 17)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def vertical_gradient(size, top, bottom):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        col = lerp(top, bottom, t ** 0.85)
        for x in range(size):
            px[x, y] = col
    return img


def rounded_bg(size):
    bg = vertical_gradient(size, BG_TOP, BG_BOT).convert("RGBA")
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse(
        [size * 0.14, size * 0.22, size * 0.86, size * 0.90], fill=(232, 195, 122, 30)
    )
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.09))
    bg.alpha_composite(glow)

    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size - 1, size - 1], radius=int(size * 0.225), fill=255
    )
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(bg, (0, 0), mask)
    return out


def gamepad_mask(size):
    """手柄剪影：主体 + 两个握把 + 顶部凹口"""
    s = size
    m = Image.new("L", (s, s), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([s * 0.135, s * 0.395, s * 0.865, s * 0.615], radius=s * 0.105, fill=255)
    d.ellipse([s * 0.085, s * 0.455, s * 0.395, s * 0.760], fill=255)
    d.ellipse([s * 0.605, s * 0.455, s * 0.915, s * 0.760], fill=255)

    notch = Image.new("L", (s, s), 0)
    ImageDraw.Draw(notch).ellipse([s * 0.402, s * 0.208, s * 0.598, s * 0.404], fill=255)
    return Image.composite(Image.new("L", (s, s), 0), m, notch)


def gold_body(size, mask):
    s = size
    grad = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    px = grad.load()
    for y in range(s):
        t = y / max(1, s - 1)
        if t < 0.42:
            col = lerp(GOLD_HI, GOLD_MID, t / 0.42)
        else:
            col = lerp(GOLD_MID, GOLD_LO, (t - 0.42) / 0.58)
        for x in range(s):
            px[x, y] = col + (255, )

    body = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    body.paste(grad, (0, 0), mask)

    shine = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(shine).polygon(
        [(0, s * 0.28), (s, s * 0.10), (s, s * 0.28), (0, s * 0.50)],
        fill=(255, 255, 255, 55),
    )
    shine = shine.filter(ImageFilter.GaussianBlur(s * 0.022))
    shine.putalpha(Image.composite(shine.getchannel("A"), Image.new("L", (s, s), 0), mask))
    body.alpha_composite(shine)

    # 边缘提亮（顶部更亮）
    rim = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(rim).polygon(
        [(0, s * 0.30), (s, s * 0.12), (s, s * 0.18), (0, s * 0.36)],
        fill=(255, 255, 255, 40),
    )
    rim = rim.filter(ImageFilter.GaussianBlur(s * 0.008))
    rim.putalpha(Image.composite(rim.getchannel("A"), Image.new("L", (s, s), 0), mask))
    body.alpha_composite(rim)
    return body


def cutouts(size):
    """D-pad、按钮、中心点的镂空区域"""
    s = size
    m = Image.new("L", (s, s), 0)
    d = ImageDraw.Draw(m)

    cx, cy = s * 0.322, s * 0.505
    arm_l, arm_w = s * 0.096, s * 0.034
    d.rounded_rectangle([cx - arm_l, cy - arm_w, cx + arm_l, cy + arm_w], radius=arm_w * 0.5, fill=255)
    d.rounded_rectangle([cx - arm_w, cy - arm_l, cx + arm_w, cy + arm_l], radius=arm_w * 0.5, fill=255)

    d.ellipse([s * 0.614, s * 0.430, s * 0.672, s * 0.488], fill=255)
    d.ellipse([s * 0.700, s * 0.522, s * 0.758, s * 0.580], fill=255)

    return m


def build_mark(size):
    s = size
    mask = gamepad_mask(s)
    body = gold_body(s, mask)

    glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    glow.paste((232, 195, 122, 92), (0, 0), mask)
    glow = glow.filter(ImageFilter.GaussianBlur(s * 0.042))

    # 投影：向下偏移的柔和黑影
    shadow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 150), (0, 0), mask)
    shadow = shadow.filter(ImageFilter.GaussianBlur(s * 0.030))
    shifted = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    shifted.alpha_composite(shadow, (0, int(s * 0.022)))

    out = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    out.alpha_composite(shifted)
    out.alpha_composite(glow)
    out.alpha_composite(body)

    # 深色描边，缩小后边界更清楚
    rim_line = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(rim_line).bitmap((0, 0), mask, fill=(60, 40, 18, 90))
    inner = mask.filter(ImageFilter.MinFilter(9))
    rim_line = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    edge_mask = Image.new("L", (s, s), 0)
    edge_mask.paste(mask)
    ImageDraw.Draw(edge_mask).bitmap((0, 0), inner, fill=0)
    rim_line.paste((42, 28, 12, 160), (0, 0), edge_mask)
    out.alpha_composite(rim_line)

    cut = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    cut.paste(CUT + (255, ), (0, 0), cutouts(s))
    out.alpha_composite(cut)

    # 中心按钮：深色圆底 + 金色亮点（品牌「点」）
    d = ImageDraw.Draw(out)
    r_ring = s * 0.062
    d.ellipse([s * 0.5 - r_ring, s * 0.505 - r_ring, s * 0.5 + r_ring, s * 0.505 + r_ring], fill=CUT + (255, ))
    r = s * 0.030
    d.ellipse([s * 0.5 - r, s * 0.505 - r, s * 0.5 + r, s * 0.505 + r], fill=GOLD_HI + (255, ))
    # 亮点上的小高光
    d.ellipse([s * 0.5 - r * 0.5, s * 0.505 - r * 0.55, s * 0.5 + r * 0.1, s * 0.505 - r * 0.05],
              fill=(255, 255, 255, 210))
    return out


def gamepad_mask(size):
    """手柄剪影：主体 + 两个握把 + 顶部凹口"""
    s = size
    m = Image.new("L", (s, s), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([s * 0.135, s * 0.395, s * 0.865, s * 0.615], radius=s * 0.105, fill=255)
    d.ellipse([s * 0.085, s * 0.455, s * 0.395, s * 0.760], fill=255)
    d.ellipse([s * 0.605, s * 0.455, s * 0.915, s * 0.760], fill=255)

    notch = Image.new("L", (s, s), 0)
    ImageDraw.Draw(notch).ellipse([s * 0.402, s * 0.208, s * 0.598, s * 0.404], fill=255)
    return Image.composite(Image.new("L", (s, s), 0), m, notch)


def gold_body(size, mask):
    s = size
    grad = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    px = grad.load()
    for y in range(s):
        t = y / max(1, s - 1)
        if t < 0.42:
            col = lerp(GOLD_HI, GOLD_MID, t / 0.42)
        else:
            col = lerp(GOLD_MID, GOLD_LO, (t - 0.42) / 0.58)
        for x in range(s):
            px[x, y] = col + (255, )

    body = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    body.paste(grad, (0, 0), mask)

    shine = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(shine).polygon(
        [(0, s * 0.28), (s, s * 0.10), (s, s * 0.28), (0, s * 0.50)],
        fill=(255, 255, 255, 55),
    )
    shine = shine.filter(ImageFilter.GaussianBlur(s * 0.022))
    shine.putalpha(Image.composite(shine.getchannel("A"), Image.new("L", (s, s), 0), mask))
    body.alpha_composite(shine)

    # 边缘提亮（顶部更亮）
    rim = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(rim).polygon(
        [(0, s * 0.30), (s, s * 0.12), (s, s * 0.18), (0, s * 0.36)],
        fill=(255, 255, 255, 40),
    )
    rim = rim.filter(ImageFilter.GaussianBlur(s * 0.008))
    rim.putalpha(Image.composite(rim.getchannel("A"), Image.new("L", (s, s), 0), mask))
    body.alpha_composite(rim)
    return body


def cutouts(size):
    """D-pad、按钮、中心点的镂空区域"""
    s = size
    m = Image.new("L", (s, s), 0)
    d = ImageDraw.Draw(m)

    cx, cy = s * 0.322, s * 0.505
    arm_l, arm_w = s * 0.096, s * 0.034
    d.rounded_rectangle([cx - arm_l, cy - arm_w, cx + arm_l, cy + arm_w], radius=arm_w * 0.5, fill=255)
    d.rounded_rectangle([cx - arm_w, cy - arm_l, cx + arm_w, cy + arm_l], radius=arm_w * 0.5, fill=255)

    d.ellipse([s * 0.614, s * 0.430, s * 0.672, s * 0.488], fill=255)
    d.ellipse([s * 0.700, s * 0.522, s * 0.758, s * 0.580], fill=255)

    return m


def build_mark(size):
    s = size
    mask = gamepad_mask(s)
    body = gold_body(s, mask)

    glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    glow.paste((232, 195, 122, 92), (0, 0), mask)
    glow = glow.filter(ImageFilter.GaussianBlur(s * 0.042))

    # 投影：向下偏移的柔和黑影
    shadow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 150), (0, 0), mask)
    shadow = shadow.filter(ImageFilter.GaussianBlur(s * 0.030))
    shifted = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    shifted.alpha_composite(shadow, (0, int(s * 0.022)))

    out = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    out.alpha_composite(shifted)
    out.alpha_composite(glow)
    out.alpha_composite(body)

    # 深色描边，缩小后边界更清楚
    rim_line = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(rim_line).bitmap((0, 0), mask, fill=(60, 40, 18, 90))
    inner = mask.filter(ImageFilter.MinFilter(9))
    rim_line = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    edge_mask = Image.new("L", (s, s), 0)
    edge_mask.paste(mask)
    ImageDraw.Draw(edge_mask).bitmap((0, 0), inner, fill=0)
    rim_line.paste((42, 28, 12, 160), (0, 0), edge_mask)
    out.alpha_composite(rim_line)

    cut = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    cut.paste(CUT + (255, ), (0, 0), cutouts(s))
    out.alpha_composite(cut)

    # 中心光点
    d = ImageDraw.Draw(out)
    r = s * 0.026
    dot_glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(dot_glow).ellipse(
        [s * 0.5 - r * 2.8, s * 0.505 - r * 2.8, s * 0.5 + r * 2.8, s * 0.505 + r * 2.8],
        fill=(255, 236, 190, 90),
    )
    out.alpha_composite(dot_glow.filter(ImageFilter.GaussianBlur(s * 0.018)))
    d.ellipse([s * 0.5 - r, s * 0.505 - r, s * 0.5 + r, s * 0.505 + r], fill=GOLD_HI + (255, ))
    return out


def main():
    icon = rounded_bg(1024)
    icon.alpha_composite(build_mark(1024))
    icon.save(os.path.join(OUT, "icon.png"))

    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    icon.save(os.path.join(OUT, "icon.ico"), sizes=[(x, x) for x in sizes])

    build_mark(1024).save(os.path.join(OUT, "logo.png"))

    sheet = Image.new("RGBA", (560, 168), (14, 14, 20, 255))
    x = 18
    for sz in (128, 96, 64, 48, 32, 24, 16):
        sheet.alpha_composite(icon.resize((sz, sz), Image.LANCZOS), (x, 20))
        x += sz + 18
    sheet.save(os.path.join(OUT, "icon-sizes.png"))
    print("done")


if __name__ == "__main__":
    main()

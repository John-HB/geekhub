#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""通用 Live2D 模型染色：给任意模型生成不同配色的换装版本。
用法: python dye_model.py <模型目录名> [方案JSON]
方案JSON: [{"suffix":"sakura","name":"樱花版","hue":0.95,"sat":0.55,"val":0.72}, ...]
"""
import os, sys, json, shutil, colorsys
from PIL import Image

# Windows 管道输出默认 GBK，Node 按 UTF-8 解会乱码：强制 UTF-8
try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(BASE, 'src', 'renderer', 'assets', 'live2d')

# 默认 4 套配色
DEFAULT_SCHEMES = [
    {"suffix": "sakura",   "name": "樱花粉", "hue": 0.95, "sat": 0.55, "val": 0.72},
    {"suffix": "mint",     "name": "薄荷绿", "hue": 0.45, "sat": 0.50, "val": 0.68},
    {"suffix": "crimson",  "name": "绯红",   "hue": 0.00, "sat": 0.65, "val": 0.65},
    {"suffix": "gold",     "name": "鎏金",   "hue": 0.12, "sat": 0.60, "val": 0.72},
]

def find_textures(model_dir):
    """找出模型的所有纹理 PNG"""
    out = []
    for dp, _, fs in os.walk(model_dir):
        for f in fs:
            if f.lower().endswith('.png'):
                out.append(os.path.join(dp, f))
    return out

def dominant_cloth_hue(img):
    """自动检测主色（出现最多的非肤色非黑白彩色）的色相"""
    import collections
    px = img.convert('RGB').resize((256, 256)).load()
    c = collections.Counter()
    for y in range(256):
        for x in range(256):
            r, g, b = px[x, y]
            mx, mn = max(r, g, b), min(r, g, b)
            if mx < 40 or mx - mn < 25: continue
            # 排除橙/肉色（r>g>b 且暖）
            if r > g > b and r > 120: continue
            h, s, v = colorsys.rgb_to_hsv(r/255, g/255, b/255)
            c[round(h * 36)] += 1
    if not c: return 0.68
    return c.most_common(1)[0][0] / 36.0

def is_target(r, g, b, src_hue):
    """判断是否是需要染色的目标色（与源色相接近的彩色像素）"""
    mx, mn = max(r, g, b), min(r, g, b)
    if mx < 45 or mx - mn < 18: return False
    h, s, v = colorsys.rgb_to_hsv(r/255, g/255, b/255)
    # 色相环形距离
    d = abs(h - src_hue)
    d = min(d, 1 - d)
    # 排除肤色/橙发（暖色高亮度）
    if r > g > b and r > 130 and v > 0.5: return False
    return d < 0.16 and s > 0.15

def dye_image(img, src_hue, hue, sat, val):
    im = img.convert('RGBA')
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if a < 20 or not is_target(r, g, b, src_hue): continue
            old_v = max(r, g, b) / 255.0
            new_v = min(0.98, max(0.12, old_v * 0.55 + val * 0.45))
            nr, ng, nb = colorsys.hsv_to_rgb(hue, sat, new_v)
            px[x, y] = (int(nr*255), int(ng*255), int(nb*255), a)
    return im

def dye_model(model_name, schemes=None):
    src = os.path.join(ROOT, model_name)
    if not os.path.isdir(src): return {"ok": False, "error": "模型不存在"}
    schemes = schemes or DEFAULT_SCHEMES
    textures = find_textures(src)
    if not textures: return {"ok": False, "error": "找不到纹理"}
    # 用第一张纹理检测主色相
    src_hue = dominant_cloth_hue(Image.open(textures[0]))
    results = []
    for sc in schemes:
        suffix, name = sc.get('suffix','x'), sc.get('name','配色')
        hue, sat, val = sc.get('hue',0.5), sc.get('sat',0.55), sc.get('val',0.7)
        dst = os.path.join(ROOT, f"{model_name}_{suffix}")
        if os.path.isdir(dst): shutil.rmtree(dst)
        shutil.copytree(src, dst)
        # 染所有纹理
        for tex in find_textures(dst):
            rel = os.path.relpath(tex, dst)
            dyed = dye_image(Image.open(os.path.join(src, rel)), src_hue, hue, sat, val)
            dyed.save(tex)
        results.append({"alias": f"{model_name}_{suffix}", "name": name + " " + model_name})
    return {"ok": True, "source": model_name, "srcHue": round(src_hue, 3), "variants": results}

if __name__ == '__main__':
    if len(sys.argv) < 2:
        print("用法: python dye_model.py <模型目录名> [方案JSON|-]  （'-' 表示从 stdin 读方案JSON）")
        sys.exit(1)
    model = sys.argv[1]
    schemes = None
    if len(sys.argv) > 2 and sys.argv[2] == '-':
        # 从 stdin 读方案 JSON（UTF-8，规避 Windows 命令行参数编码问题）
        schemes = json.loads(sys.stdin.buffer.read().decode('utf-8'))
    elif len(sys.argv) > 2:
        schemes = json.loads(sys.argv[2])
    r = dye_model(model, schemes)
    # ensure_ascii=True：输出纯 ASCII（\uXXXX 转义），彻底规避跨进程编码问题
    print(json.dumps(r, ensure_ascii=True))

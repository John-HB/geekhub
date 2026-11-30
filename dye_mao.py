#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""给 Mao 模型的衣服定向染色，生成不同配色的换装版本（仅改纹理，不改模型结构）"""
import os, shutil, colorsys
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(BASE, 'src', 'renderer', 'assets', 'live2d', 'Mao')
DST_ROOT = os.path.join(BASE, 'src', 'renderer', 'assets', 'live2d')

# 配色方案：(目录名, 显示名, 目标色相H 0-1, 目标饱和度S, 目标明度V)
# 原衣服是深蓝紫 H≈0.68。色相旋转到不同色系
SCHEMES = [
    ('mao_sakura', '樱花版 Mao',   0.95, 0.55, 0.72),   # 粉红
    ('mao_mint',   '薄荷版 Mao',   0.45, 0.50, 0.68),   # 青绿
    ('mao_crimson','绯红版 Mao',   0.00, 0.65, 0.65),   # 红
    ('mao_gold',   '鎏金版 Mao',   0.12, 0.60, 0.72),   # 金黄
]

def is_cloth(r, g, b):
    """判定是否为衣服的深蓝紫色区域（排除橙色头发/肉色皮肤/白色）"""
    mx, mn = max(r, g, b), min(r, g, b)
    if mx < 45: return False            # 太黑（描边/阴影）
    if r > g and g > b: return False    # 橙/肉色系（头发、皮肤）
    if b < r * 0.9: return False        # 蓝分量不占优
    if b < g * 0.85 and r > 150: return False  # 浅灰白
    # 蓝紫色：b 明显大于 r，或整体偏冷暗
    return (b > r * 1.15 or (b >= r and mx < 130))

def dye(src_img, hue, sat, val):
    im = src_img.convert('RGBA')
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if a < 20 or not is_cloth(r, g, b): continue
            # 保留原明度层次，只替换色相/饱和度
            old_v = max(r, g, b) / 255.0
            new_v = min(0.98, max(0.12, old_v * 0.55 + val * 0.45))
            nr, ng, nb = colorsys.hsv_to_rgb(hue, sat, new_v)
            px[x, y] = (int(nr*255), int(ng*255), int(nb*255), a)
    return im

if __name__ == '__main__':
    src_tex = os.path.join(SRC, 'Mao.2048', 'texture_00.png')
    original = Image.open(src_tex)
    for name, display, hue, sat, val in SCHEMES:
        dst = os.path.join(DST_ROOT, name)
        if os.path.isdir(dst): shutil.rmtree(dst)
        shutil.copytree(SRC, dst)
        # 复制后改纹理
        tex = os.path.join(dst, 'Mao.2048', 'texture_00.png')
        dyed = dye(original, hue, sat, val)
        dyed.save(tex)
        # 重命名 json 文件为目录名（findModelFile 需要能找到任意 json，其实不用改，但统一一下）
        print(name, display, '->', tex, os.path.getsize(tex)//1024, 'KB')
    print('done')

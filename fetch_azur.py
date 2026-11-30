#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""批量下载 Eikanya/live2d-model 的碧蓝航线与诺亚幻想角色（个人学习使用）"""
import json, os, urllib.request, urllib.parse

API = "https://api.github.com/repos/Eikanya/live2d-model/contents"
CDN = "https://cdn.jsdelivr.net/gh/Eikanya/live2d-model@master"
DST = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "src", "renderer", "assets", "live2d"))

TASKS = []
# 碧蓝航线知名角色 -> 本地别名
AL = {
    "lafei": "azur_lafei",           # 拉菲
    "biaoqiang": "azur_biaoqiang",   # 标枪
    "dujiaoshou_4": "azur_unicorn",  # 独角兽
    "guanghui_7": "azur_guanghui",   # 光辉
    "qiye_7": "azur_qiye",           # 企业
    "xinnong_3": "azur_xinnong",     # 信浓
    "lingbo": "azur_lingbo",         # 凌波
    "chuyue_2": "azur_chuyue",       # 初月
    "tiancheng_3": "azur_tiancheng", # 天城
    "ninghai_4": "azur_ninghai",     # 宁海
    "pinghai_4": "azur_pinghai",     # 平海
    "xuefeng": "azur_xuefeng",       # 雪风
}
for sub, alias in AL.items():
    TASKS.append((f"碧蓝航线 Azue Lane/Azue Lane(JP)/{sub}", alias))

def fetch(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": "geekhub"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()

def walk(sub, out):
    url = f"{API}/{urllib.parse.quote(sub)}"
    items = json.loads(fetch(url, 40))
    for it in items:
        rel = it["name"]
        full = f"{sub}/{rel}"
        if it["type"] == "dir":
            walk(full, out)
        else:
            out.append((full, it.get("size", 0)))
    return out

for sub, alias in TASKS:
    mdir = os.path.join(DST, alias)
    if os.path.isdir(mdir):
        js = [f for f in os.listdir(mdir) if f.endswith(".json")]
        if js:
            print(f"{alias}: 已存在，跳过"); continue
    try:
        files = walk(sub, [])
        os.makedirs(mdir, exist_ok=True)
    except Exception as e:
        print(f"{alias}: 列目录失败 {str(e)[:50]}"); continue
    ok = fail = 0
    for full, size in files:
        rel = full[len(sub)+1:]
        local = os.path.join(mdir, rel.replace("/", os.sep))
        if os.path.exists(local) and os.path.getsize(local) > 0:
            ok += 1; continue
        os.makedirs(os.path.dirname(local) or mdir, exist_ok=True)
        try:
            data = fetch(f"{CDN}/{urllib.parse.quote(full)}")
            open(local, "wb").write(data); ok += 1
        except Exception as e:
            print(f"  FAIL {rel}: {str(e)[:45]}"); fail += 1
    total = sum(os.path.getsize(os.path.join(dp,f)) for dp,_,fs in os.walk(mdir) for f in fs)//1024
    js = [f for f in os.listdir(mdir) if f.endswith(".json")]
    print(f"{alias}: ok={ok} fail={fail} {total}KB json={js[:2]}")
print("done")

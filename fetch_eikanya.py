#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""从 Eikanya/live2d-model 批量下载游戏角色 C2 模型（仅供个人本地学习使用）"""
import json, os, urllib.request, urllib.parse

API = "https://api.github.com/repos/Eikanya/live2d-model/contents"
CDN = "https://cdn.jsdelivr.net/gh/Eikanya/live2d-model@master"
DST = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "src", "renderer", "assets", "live2d"))

# (仓库子目录, 本地别名)
TASKS = []
# 崩坏学园2 全部角色
BH2 = ["BYC","Kiana","Kiro","Lita","Nina","Nindi","bronya","delisha","himeko","houraiji"]
for c in BH2:
    TASKS.append((f"崩坏学园2/{c}", f"bh2_{c.lower()}"))
# 战舰少女
for c in ["209_2","248_1","325_1"]:
    TASKS.append((f"战舰少女/{c}", f"zjs_{c}"))

def fetch(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": "geekhub"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()

def walk(sub, out):
    url = f"{API}/{urllib.parse.quote(sub)}"
    items = json.loads(fetch(url, 30))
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
    if os.path.isdir(mdir) and os.path.getsize(mdir) > 0:
        js = [f for f in os.listdir(mdir) if f.endswith((".model.json", ".json")) and "model" in f]
        if js:
            print(f"{alias}: 已存在，跳过"); continue
    os.makedirs(mdir, exist_ok=True)
    try:
        files = walk(sub, [])
    except Exception as e:
        print(f"{alias}: list FAIL {str(e)[:50]}"); continue
    ok = fail = 0
    for full, size in files:
        rel = full[len(sub)+1:]
        local = os.path.join(mdir, rel.replace("/", os.sep))
        if os.path.exists(local) and os.path.getsize(local) > 0:
            ok += 1; continue
        os.makedirs(os.path.dirname(local) or mdir, exist_ok=True)
        try:
            data = fetch(f"{CDN}/{urllib.parse.quote(full)}")
            open(local, "wb").write(data)
            ok += 1
        except Exception as e:
            print(f"  FAIL {rel}: {str(e)[:40]}"); fail += 1
    # 找 model json
    js = [f for f in os.listdir(mdir) if f.endswith(".json") and "model" in f.lower()]
    total = sum(os.path.getsize(os.path.join(dp,f)) for dp,_,fs in os.walk(mdir) for f in fs)//1024
    print(f"{alias}: ok={ok} fail={fail} {total}KB model={js[:1]}")
print("done")

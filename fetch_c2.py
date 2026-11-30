#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""下载 Cubism 2 模型（guansss/pixi-live2d-display test assets，官方 sample 授权）"""
import json, os, urllib.request, urllib.parse

REPO = "https://api.github.com/repos/guansss/pixi-live2d-display/contents/test/assets"
CDN = "https://cdn.jsdelivr.net/gh/guansss/pixi-live2d-display@master/test/assets"
DST = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "src", "renderer", "assets", "live2d"))
MODELS = ["shizuku", "haru"]

def fetch(url, timeout=90):
    req = urllib.request.Request(url, headers={"User-Agent": "geekhub"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()

def list_all(model):
    out = []
    def walk(sub):
        url = f"{REPO}/{model}/{sub}".rstrip("/")
        items = json.loads(fetch(url, 30))
        for it in items:
            rel = (sub + "/" + it["name"]).strip("/")
            if it["type"] == "dir":
                walk(rel)
            else:
                out.append(rel)
    walk("")
    return out

for model in MODELS:
    mdir = os.path.join(DST, model)
    os.makedirs(mdir, exist_ok=True)
    print(f"== {model} ==")
    files = list_all(model)
    ok = fail = 0
    for rel in files:
        local = os.path.join(mdir, rel.replace("/", os.sep))
        if os.path.exists(local) and os.path.getsize(local) > 0:
            ok += 1; continue
        os.makedirs(os.path.dirname(local) or mdir, exist_ok=True)
        try:
            data = fetch(f"{CDN}/{model}/{rel}")
            open(local, "wb").write(data)
            ok += 1
        except Exception as e:
            print(f"  FAIL {rel}: {str(e)[:60]}"); fail += 1
    total = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(mdir) for f in fs) // 1024
    print(f"  完成 {ok}, 失败 {fail}, 大小 {total}KB")

# C2 runtime
rt = os.path.join(os.path.dirname(os.path.abspath(__file__)), "src", "renderer", "lib", "live2d.min.js")
for url in ["https://cdn.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js",
            "https://cdn.jsdelivr.net/npm/live2d@0.0.2/dist/live2d.min.js"]:
    try:
        data = fetch(url, 60)
        if len(data) > 10000:
            open(rt, "wb").write(data)
            print(f"C2 runtime ok: {len(data)//1024}KB from {url}")
            break
    except Exception as e:
        print(f"runtime fail {url}: {str(e)[:50]}")
print("done")

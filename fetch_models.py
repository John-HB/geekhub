#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""从 jsdelivr CDN 批量下载 Live2D 官方示例模型，按 model3.json 引用清单下载"""
import json, os, urllib.request, sys

BASE = "https://cdn.jsdelivr.net/gh/Live2D/CubismWebSamples@develop/Samples/Resources"
REPO = "https://api.github.com/repos/Live2D/CubismWebSamples/contents/Samples/Resources"
DST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "src", "renderer", "assets", "live2d")
DST = os.path.normpath(DST)
MODELS = sys.argv[1:] if len(sys.argv) > 1 else ["Mao", "Haru", "Wanko", "Rice"]

def fetch(url, timeout=90):
    req = urllib.request.Request(url, headers={"User-Agent": "geekhub"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()

def list_dir(model):
    """列出模型目录全部文件（递归）"""
    import urllib.parse
    out = []
    def walk(sub):
        url = f"{REPO}/{urllib.parse.quote(model)}/{sub}".rstrip("/")
        try:
            items = json.loads(fetch(url, 30))
        except Exception as e:
            print(f"  ! list {sub}: {e}")
            return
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
    # 1) 拉文件清单（递归目录列表，比解析 model3.json 更全）
    files = list_dir(model)
    if not files:
        print("  无法获取清单，跳过")
        continue
    ok = fail = 0
    for rel in files:
        local = os.path.join(mdir, rel.replace("/", os.sep))
        if os.path.exists(local) and os.path.getsize(local) > 0:
            ok += 1
            continue
        os.makedirs(os.path.dirname(local), exist_ok=True)
        url = f"{BASE}/{model}/{rel}"
        try:
            data = fetch(url)
            with open(local, "wb") as f:
                f.write(data)
            ok += 1
        except Exception as e:
            print(f"  FAIL {rel}: {str(e)[:60]}")
            fail += 1
    print(f"  完成 {ok} 个文件, 失败 {fail} 个, 总大小 {sum(os.path.getsize(os.path.join(mdir,r.replace('/',os.sep))) for r in files if os.path.exists(os.path.join(mdir,r.replace('/',os.sep))))//1024}KB")

print("done")

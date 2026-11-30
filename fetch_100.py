#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""并行下载 100 个碧蓝航线 Live2D 少女模型（个人学习使用）"""
import json, os, urllib.request, urllib.parse, time
from concurrent.futures import ThreadPoolExecutor, as_completed

CDN = "https://cdn.jsdelivr.net/gh/Eikanya/live2d-model@master"
SUB = "碧蓝航线 Azue Lane/Azue Lane(JP)"
DST = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "src", "renderer", "assets", "live2d"))
NAMES = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "azur_names.json")))

def fetch(url, timeout=90, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "geekhub"})
            return urllib.request.urlopen(req, timeout=timeout).read()
        except Exception:
            if i == tries - 1: raise
            time.sleep(0.8 * (i + 1))

def cdn_url(rel):
    return f"{CDN}/{urllib.parse.quote(rel)}"

def get_model_json(name):
    for suf in [".model3.json", ".model.json"]:
        try:
            data = fetch(cdn_url(f"{SUB}/{name}/{name}{suf}"), 30, 2)
            return json.loads(data), name + suf
        except Exception:
            continue
    return None, None

def refs_of(j):
    out = []
    if "FileReferences" in j:
        fr = j["FileReferences"]
        out.append(fr.get("Moc"))
        out.extend(fr.get("Textures", []))
        for g in (fr.get("Motions") or {}).values():
            out.extend([x.get("File") if isinstance(x, dict) else x for x in g])
        out.extend([e.get("File") for e in fr.get("Expressions", []) if isinstance(e, dict)])
        out.append(fr.get("Physics"))
        out.append(fr.get("Pose"))
    else:
        m = j.get("model")
        out.append(m if isinstance(m, str) else (m or {}).get("file"))
        out.extend(j.get("textures", []))
        for g in (j.get("motions") or {}).values():
            out.extend([x["file"] if isinstance(x, dict) else x for x in g])
        out.extend([e["file"] for e in j.get("expressions", []) if isinstance(e, dict)])
        out.append(j.get("physics"))
    return [r for r in out if r]

def download_one(name):
    alias = "azur_" + name
    mdir = os.path.join(DST, alias)
    # 已有完整 json 则跳过
    if os.path.isdir(mdir):
        js = [f for f in os.listdir(mdir) if f.endswith(".json")]
        if js:
            try:
                ref = json.load(open(os.path.join(mdir, js[0]), encoding="utf-8"))
                refs = refs_of(ref)
                if all(os.path.exists(os.path.join(mdir, r)) for r in refs):
                    return (alias, "skip", 0, 0)
            except Exception:
                pass
    j, jname = get_model_json(name)
    if not j:
        return (alias, "nojson", 0, 0)
    os.makedirs(mdir, exist_ok=True)
    local_json = os.path.join(mdir, jname)
    if not os.path.exists(local_json):
        open(local_json, "w", encoding="utf-8").write(json.dumps(j, ensure_ascii=False))
    refs = refs_of(j)
    ok = fail = 0
    # 并行下载该模型的所有文件
    def dl(rel):
        p = os.path.join(mdir, rel.replace("/", os.sep))
        if os.path.exists(p) and os.path.getsize(p) > 0:
            return True
        try:
            data = fetch(cdn_url(f"{SUB}/{name}/{rel}"), 120, 3)
            os.makedirs(os.path.dirname(p) or mdir, exist_ok=True)
            open(p, "wb").write(data)
            return True
        except Exception:
            return False
    with ThreadPoolExecutor(max_workers=10) as ex:
        for r in ex.map(dl, refs):
            if r: ok += 1
            else: fail += 1
    # 校验
    missing = [r for r in refs if not os.path.exists(os.path.join(mdir, r))]
    status = "ok" if not missing else f"miss{len(missing)}"
    return (alias, status, ok, fail)

if __name__ == "__main__":
    # 跳过已下载的和名字过长的，取前 110 个候选
    todo = []
    for n in NAMES:
        alias = "azur_" + n
        mdir = os.path.join(DST, alias)
        if os.path.isdir(mdir):
            js = [f for f in os.listdir(mdir) if f.endswith(".json")]
            if js: continue
        todo.append(n)
        if len(todo) >= 110: break
    print(f"待下载 {len(todo)} 个模型", flush=True)
    done = 0
    with ThreadPoolExecutor(max_workers=6) as ex:
        futures = {ex.submit(download_one, n): n for n in todo}
        for fut in as_completed(futures):
            try:
                alias, status, ok, fail = fut.result()
            except Exception as e:
                alias, status, ok, fail = futures[fut], "error", 0, 0
            done += 1
            print(f"[{done}/{len(todo)}] {alias}: {status} (ok={ok} fail={fail})", flush=True)
    print("done", flush=True)

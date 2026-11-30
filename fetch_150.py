#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""并行下载诺亚幻想+食物语 Live2D 少女模型（个人学习使用）"""
import json, os, urllib.request, urllib.parse, time
from concurrent.futures import ThreadPoolExecutor, as_completed

CDN = "https://cdn.jsdelivr.net/gh/Eikanya/live2d-model@master"
DST = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "src", "renderer", "assets", "live2d"))

def fetch(url, timeout=90, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "geekhub"})
            return urllib.request.urlopen(req, timeout=timeout).read()
        except Exception:
            if i == tries - 1: raise
            time.sleep(0.6 * (i + 1))

def list_dir(sub):
    url = "https://api.github.com/repos/Eikanya/live2d-model/contents/" + urllib.parse.quote(sub)
    return json.loads(fetch(url, 40, 2))

def walk(sub, out):
    for it in list_dir(sub):
        full = f"{sub}/{it['name']}"
        if it["type"] == "dir": walk(full, out)
        else: out.append(full)

def refs_of(j):
    out=[]
    if "FileReferences" in j:
        fr=j["FileReferences"]; out.append(fr.get("Moc"))
        out += fr.get("Textures",[])
        for g in (fr.get("Motions") or {}).values():
            out += [x.get("File") if isinstance(x,dict) else x for x in g]
        out += [e.get("File") for e in fr.get("Expressions",[]) if isinstance(e,dict)]
        out.append(fr.get("Physics"))
    else:
        m=j.get("model"); out.append(m if isinstance(m,str) else (m or {}).get("file"))
        out += j.get("textures",[])
        for g in (j.get("motions") or {}).values():
            out += [x["file"] if isinstance(x,dict) else x for x in g]
        out += [e["file"] for e in j.get("expressions",[]) if isinstance(e,dict)]
        out.append(j.get("physics"))
    return [r for r in out if r]

def find_json(name, sub):
    """返回 (json路径, json对象)；直接猜文件名，不依赖 API"""
    cands = ["model.model.json", ".model.json", f"{name}.model.json", "model.json"]
    for c in cands:
        try:
            d = json.loads(fetch(f"{CDN}/{urllib.parse.quote(sub+'/'+c)}", 40, 2))
            if refs_of(d): return c, d
        except Exception: continue
    return None, None

def download_one(task):
    prefix, name, alias = task
    sub = f"{prefix}/{name}"
    mdir = os.path.join(DST, alias)
    os.makedirs(mdir, exist_ok=True)
    jname, j = find_json(name, sub)
    if not j:
        return (alias, "nojson", 0, 0)
    # 保存 json（用规范名）
    save_name = alias + ".model.json"
    open(os.path.join(mdir, save_name), "w", encoding="utf-8").write(json.dumps(j, ensure_ascii=False))
    refs = refs_of(j)
    def dl(rel):
        p = os.path.join(mdir, rel.replace("/", os.sep))
        if os.path.exists(p) and os.path.getsize(p)>0: return True
        try:
            data = fetch(f"{CDN}/{urllib.parse.quote(sub+'/'+rel)}", 90, 3)
            os.makedirs(os.path.dirname(p) or mdir, exist_ok=True)
            open(p,"wb").write(data)
            return True
        except Exception:
            return False
    ok=fail=0
    with ThreadPoolExecutor(max_workers=10) as ex:
        for r in ex.map(dl, refs):
            if r: ok+=1
            else: fail+=1
    miss = sum(1 for r in refs if not os.path.exists(os.path.join(mdir,r)))
    return (alias, "ok" if not miss else f"miss{miss}", ok, fail)

if __name__ == "__main__":
    tasks=[]
    # 从 noah_todo.json 读取待拉列表
    todo_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), "noah_todo.json")
    todo = json.load(open(todo_file)) if os.path.exists(todo_file) else []
    for n in todo:
        tasks.append(("诺亚幻想", n, "noah_" + n))
    print(f"待下载 {len(tasks)} 个模型", flush=True)
    done=0
    with ThreadPoolExecutor(max_workers=5) as ex:
        futs=[ex.submit(download_one,t) for t in tasks]
        for fut in as_completed(futs):
            try: alias,status,ok,fail=fut.result()
            except Exception as e: alias,status,ok,fail="?","error",0,0
            done+=1
            print(f"[{done}/{len(tasks)}] {alias}: {status} (ok={ok} fail={fail})",flush=True)
    print("done",flush=True)

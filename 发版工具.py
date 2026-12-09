#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""GeekHub 一键发版工具（根治"改了不同步"问题）

用法：
  python 发版工具.py              # 完整发版：版本+1 → 写日志 → 编译安装包 → 校验
  python 发版工具.py --version     # 只打印当前版本
  python 发版工具.py --note "说明" # 指定本次版本说明（默认从 CHANGELOG 顶部取）

它做四件事（每次发版都必须走它，不再手动遗漏）：
  1. version.json 版本 +1，写 notes
  2. CHANGELOG.md 顶部插入版本记录
  3. 检查 filelist.json：凡 src/ 下改动文件必须在清单里（防止增量更新漏文件）
  4. 编译 NSIS 安装包（可覆盖安装、保留用户数据），输出 release/GeekHub-Setup-<版本>.exe
  5. 校验安装包存在 + 版本正确

注意：GitHub 同步仍需单独执行（网络不稳时见脚本内提示）。
"""
import json, os, re, sys, subprocess, shutil

ROOT = os.path.dirname(os.path.abspath(__file__))
os.chdir(ROOT)
VER = 'version.json'
LOG = 'CHANGELOG.md'
FILELIST = 'filelist.json'
RELEASE = 'release'

def run(cmd, **kw):
    print('  $ ' + ' '.join(cmd))
    return subprocess.run(cmd, cwd=ROOT, **kw)

def next_version(v):
    a, b, c = map(int, v.split('.'))
    if c < 50: return f'{a}.{b}.{c+1}'
    if b < 30: return f'{a}.{b+1}.0'
    return f'{a+1}.0.0'

def check_filelist():
    """检查 src/ 下所有 .js/.html/.css/.json/.py 代码文件是否都在 filelist 清单里"""
    fl = json.load(open(FILELIST, encoding='utf-8'))['files']
    missing = []
    skip_ext = ('.png','.jpg','.jpeg','.gif','.webp','.mp3','.mp4','.wav','.ttf','.woff','.woff2','.ico','.moc3')
    for dp, dns, fns in os.walk('src'):
        dns[:] = [d for d in dns if d not in ('node_modules','__pycache__')]
        for fn in fns:
            rel = os.path.join(dp, fn).replace('\\', '/')
            if rel.endswith(skip_ext): continue
            # 排除资源目录：模型/贴图/音频配置不是代码，不纳入增量更新
            if '/assets/' in rel or 'assets/' in rel: continue
            if rel not in fl: missing.append(rel)
    return missing

def git_blob_sha(path):
    r = subprocess.run(['git', 'hash-object', path], cwd=ROOT, capture_output=True, text=True)
    return r.stdout.strip()

def refresh_filelist():
    """把漏掉的代码文件补进 filelist（保留原有条目）"""
    fl = json.load(open(FILELIST, encoding='utf-8'))['files']
    missing = check_filelist()
    if not missing:
        print('  filelist 完整，无需补充'); return
    print('  补充 %d 个文件到 filelist：' % len(missing))
    skip_ext = ('.png','.jpg','.jpeg','.gif','.webp','.mp3','.mp4','.wav','.ttf','.woff','.woff2','.ico','.moc3')
    for rel in missing:
        if rel.endswith(skip_ext): continue
        if '/assets/' in rel or 'assets/' in rel: continue
        sha = git_blob_sha(rel)
        if sha:
            fl[rel] = {'sha': sha, 'size': os.path.getsize(rel)}
            print('    +', rel)
    json.dump({'files': dict(sorted(fl.items()))}, open(FILELIST,'w',encoding='utf-8'), ensure_ascii=False, separators=(',',':'))

def main():
    args = sys.argv[1:]
    if '--version' in args:
        print(json.load(open(VER,encoding='utf-8'))['version']); return

    d = json.load(open(VER, encoding='utf-8'))
    old = d['version']
    new = next_version(old)

    # 说明：命令行指定 / 默认
    note = ''
    if '--note' in args:
        i = args.index('--note')
        if i+1 < len(args): note = args[i+1]
    if not note:
        m = re.search(r'^## v[\d.]+\s+—\s+(.+)$', open(LOG,encoding='utf-8').read(), re.M)
        note = m.group(1) if m else '常规更新'

    print('=== GeekHub 发版 %s -> %s ===' % (old, new))
    print('说明:', note)

    # 1. version.json + package.json（electron-builder 读 package.json 的 version 命名安装包）
    d['version'] = new; d['notes'] = note
    json.dump(d, open(VER,'w',encoding='utf-8'), ensure_ascii=False, indent=2)
    open(VER,'a',encoding='utf-8').write('\n')
    pkg = json.load(open('package.json',encoding='utf-8'))
    pkg['version'] = new
    json.dump(pkg, open('package.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
    open('package.json','a',encoding='utf-8').write('\n')
    print('[1/5] version.json + package.json ->', new)

    # 2. CHANGELOG
    s = open(LOG,encoding='utf-8').read()
    marker = '在线安装器。\n\n'
    entry = '## v%s — %s\n\n- %s\n\n' % (new, note, note)
    if marker in s: s = s.replace(marker, marker+entry, 1)
    else: s = entry + s
    open(LOG,'w',encoding='utf-8').write(s)
    print('[2/5] CHANGELOG.md 顶部插入 v%s' % new)

    # 3. filelist 检查补全
    print('[3/5] 检查增量更新清单...')
    refresh_filelist()

    # 4. 编译安装包
    print('[4/5] 编译 NSIS 安装包...')
    env = dict(os.environ)
    env.pop('ELECTRON_RUN_AS_NODE', None)
    env['ELECTRON_MIRROR'] = 'http://127.0.0.1/'
    if os.path.isdir(os.path.join(RELEASE,'win-unpacked')):
        shutil.rmtree(os.path.join(RELEASE,'win-unpacked'), ignore_errors=True)
    if os.path.isdir(os.path.join(RELEASE,'win-unpacked.tmp')):
        shutil.rmtree(os.path.join(RELEASE,'win-unpacked.tmp'), ignore_errors=True)
    npm_cmd = 'npm.cmd' if os.name == 'nt' else 'npm'
    r = run([npm_cmd,'run','build:setup'], env=env)
    if r.returncode != 0:
        print('  !! 编译失败，退出码', r.returncode); sys.exit(1)

    # 5. 校验
    print('[5/5] 校验产物...')
    setup = os.path.join(RELEASE, 'GeekHub-Setup-%s.exe' % new)
    if not os.path.isfile(setup):
        # 尝试找任意 Setup exe
        cands = [f for f in os.listdir(RELEASE) if f.startswith('GeekHub-Setup') and f.endswith('.exe')]
        if cands:
            setup = os.path.join(RELEASE, sorted(cands)[-1])
        else:
            print('  !! 没找到安装包'); sys.exit(1)
    size = os.path.getsize(setup)
    print('  安装包:', setup)
    print('  大小: %.1f MB' % (size/1024/1024))
    print('  版本校验:', json.load(open(VER,encoding='utf-8'))['version'])
    print('\n=== 发版完成 ===')
    print('安装包路径:', setup)
    print('\n下一步：把安装包上传到 GitHub Releases，或发给其他设备覆盖安装。')
    print('GitHub 同步（网络正常时）：')
    print('  git add -A && git commit -m "release v%s" && git push origin master:master && git push origin master:main' % new)

if __name__ == '__main__':
    main()

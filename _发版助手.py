#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""GeekHub 发版助手：两台机器通用。
用法：
  python 发版助手.py bump               # 计算下一个版本号并打印
  python 发版助手.py apply <版本> <说明>  # 改 version.json + CHANGELOG.md
  python 发版助手.py commit <sha>        # 把 HUB_COMMIT 改成指定 sha
"""
import json, re, sys, os

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'github-release')
VER = os.path.join(BASE, 'version.json')
LOG = os.path.join(BASE, 'CHANGELOG.md')
MAIN = os.path.join(BASE, 'src', 'main.js')

MARKER = '记录 GeekHub 的每次功能修改。软件内「设置 → 软件更新」可增量拉取代码更新；Releases 页提供基础包与在线安装器。\n\n'


def next_version(v):
    """版本号规则：补位最大50，次位最大30，到顶进位。"""
    a, b, c = map(int, v.split('.'))
    if c < 50:
        return f'{a}.{b}.{c + 1}'
    if b < 30:
        return f'{a}.{b + 1}.0'
    return f'{a + 1}.0.0'


def current_version():
    return json.load(open(VER, encoding='utf-8'))['version']


def cmd_bump():
    print(next_version(current_version()))


def cmd_apply(newv, note):
    d = json.load(open(VER, encoding='utf-8'))
    d['version'] = newv
    d['notes'] = note
    with open(VER, 'w', encoding='utf-8') as f:
        f.write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
    s = open(LOG, encoding='utf-8').read()
    entry = f'## v{newv} — {note}\n\n- {note}\n\n'
    if MARKER in s:
        s = s.replace(MARKER, MARKER + entry, 1)
    else:
        s = entry + s
    with open(LOG, 'w', encoding='utf-8') as f:
        f.write(s)
    print(f'已更新 version.json + CHANGELOG.md -> v{newv}')


def cmd_commit(sha):
    s = open(MAIN, encoding='utf-8').read()
    s2, n = re.subn(r"const HUB_COMMIT = '[0-9a-f]+'", f"const HUB_COMMIT = '{sha}'", s, count=1)
    if n == 0:
        print('错误：没找到 HUB_COMMIT 常量', file=sys.stderr)
        sys.exit(1)
    with open(MAIN, 'w', encoding='utf-8') as f:
        f.write(s2)
    print(f'已更新 HUB_COMMIT -> {sha}')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(0)
    cmd = sys.argv[1]
    if cmd == 'bump':
        cmd_bump()
    elif cmd == 'apply' and len(sys.argv) >= 4:
        cmd_apply(sys.argv[2], sys.argv[3])
    elif cmd == 'commit' and len(sys.argv) >= 3:
        cmd_commit(sys.argv[2])
    else:
        print(__doc__)
        sys.exit(1)

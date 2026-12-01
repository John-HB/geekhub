#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""GeekHub 在线安装器：小体积向导，按需从 GitHub 下载基础程序 / 工具 / 模型"""
import os, sys, json, shutil, threading, zipfile, tempfile, subprocess
import urllib.request, urllib.error, urllib.parse, hashlib
import tkinter as tk
from tkinter import ttk, filedialog, messagebox

REPO_OWNER, REPO_REPO, BRANCH = 'John-HB', 'geekhub', 'main'
TOOLS_OWNER, TOOLS_REPO, TOOLS_BRANCH = 'John-HB', 'geekhub-tools', 'main'
RELEASE_URL = f'https://github.com/{REPO_OWNER}/{REPO_REPO}/releases/latest/download/GeekHub-Windows-x64.zip'
UA = {'User-Agent': 'GeekHub-Installer'}

# ---------- 下载通道：CDN 优先，raw 兜底，blob API 最后；失败自动重试 ----------
def fetch(url, timeout=90, tries=3):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:
            last = e
    raise last

def fetch_repo_file(owner, repo, branch, path, sha=None):
    enc = urllib.parse.quote(path)
    for u in (f'https://cdn.jsdelivr.net/gh/{owner}/{repo}@{branch}/{enc}',
              f'https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{enc}'):
        try:
            return fetch(u, 120)
        except Exception:
            pass
    if sha:
        try:
            b = json.loads(fetch(f'https://api.github.com/repos/{owner}/{repo}/git/blobs/{sha}', 180))
            if b.get('content'):
                import base64
                return base64.b64decode(b['content'])
        except Exception:
            pass
    raise IOError('下载失败: ' + path)

def fetch_json(owner, repo, branch, path):
    return json.loads(fetch_repo_file(owner, repo, branch, path).decode('utf-8'))

def tools_file_tree():
    """geekhub-tools 全部文件清单（静态 JSON，CDN 通道，免 API 限流/截断）"""
    d = fetch_json(TOOLS_OWNER, TOOLS_REPO, TOOLS_BRANCH, 'tools-files.json')
    return {p: sha for p, sha in d.get('files', [])}

# ---------- 安装器 GUI ----------
class Installer(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('GeekHub 安装向导')
        self.geometry('680x560')
        self.minsize(620, 500)
        self.container = ttk.Frame(self)
        self.container.pack(fill='both', expand=True, padx=18, pady=14)
        self.install_dir = tk.StringVar(value=r'C:\GeekHub')
        self.sel_tools = {}    # {category: BooleanVar}
        self.sel_models = {}   # {category: BooleanVar}
        self.tools_cat = []    # [(category, count)]
        self.models_cat = []   # [(category, count)]
        self.logq = []
        self.page_welcome()

    def clear(self):
        for w in self.container.winfo_children():
            w.destroy()

    def nav(self, show_next=None, next_text='下一步 ▶', show_back=None):
        bar = ttk.Frame(self.container)
        bar.pack(side='bottom', fill='x', pady=(10, 0))
        if show_back:
            ttk.Button(bar, text='◀ 上一步', command=show_back).pack(side='left')
        if show_next:
            ttk.Button(bar, text=next_text, command=show_next).pack(side='right')

    # ---- 页1 欢迎 ----
    def page_welcome(self):
        self.clear()
        ttk.Label(self.container, text='GeekHub 安装向导', font=('Microsoft YaHei', 20, 'bold')).pack(pady=(60, 8))
        ttk.Label(self.container, text='工具聚合平台 + Live2D 桌面宠物', font=('Microsoft YaHei', 11)).pack()
        txt = ('本向导将从 GitHub 在线下载并安装所选组件：\n\n'
               '  • 基础程序（必选，约 355MB，含 5 个精选桌宠模型）\n'
               '  • 工具库：54 个分类 400+ 工具，按分类勾选\n'
               '  • 桌宠模型：200+ 角色按分类勾选\n\n'
               '只下载你勾选的内容，安装完成后可随时在软件内增补。')
        ttk.Label(self.container, text=txt, font=('Microsoft YaHei', 10), justify='left').pack(pady=24)
        self.nav(show_next=self.page_components)

    # ---- 页2 组件选择 ----
    def page_components(self):
        self.clear()
        ttk.Label(self.container, text='选择安装位置与组件', font=('Microsoft YaHei', 14, 'bold')).pack(anchor='w', pady=(0, 8))
        row = ttk.Frame(self.container); row.pack(fill='x')
        ttk.Label(row, text='安装目录:').pack(side='left')
        ttk.Entry(row, textvariable=self.install_dir).pack(side='left', fill='x', expand=True, padx=6)
        ttk.Button(row, text='浏览…', command=self.pick_dir).pack(side='left')

        ttk.Label(self.container, text='基础程序（必选）· GeekHub.exe + 5 个精选模型 · 约 355MB',
                  font=('Microsoft YaHei', 10)).pack(anchor='w', pady=(10, 2))
        v = tk.BooleanVar(value=True); v.set(True)
        cb = ttk.Checkbutton(self.container, text='GeekHub 基础程序', variable=v, state='disabled')
        cb.pack(anchor='w'); cb.state(['selected'])  # 显示为选中
        self.basic_var = v

        body = ttk.Frame(self.container); body.pack(fill='both', expand=True, pady=(8, 0))
        # 工具
        lf = ttk.LabelFrame(body, text=' 工具库（按分类勾选） ')
        lf.pack(side='left', fill='both', expand=True, padx=(0, 6))
        self.tools_box = tk.Listbox(lf, selectmode='none', exportselection=False)
        self.tools_box.pack(fill='both', expand=True, padx=6, pady=4)
        # 模型
        lm = ttk.LabelFrame(body, text=' 桌宠模型（按分类勾选） ')
        lm.pack(side='left', fill='both', expand=True, padx=(6, 0))
        self.models_box = tk.Listbox(lm, selectmode='none', exportselection=False)
        self.models_box.pack(fill='both', expand=True, padx=6, pady=4)
        ttk.Label(self.container, text='提示：列表项点击切换勾选（✓ = 安装）；也可以什么都不勾，装好后在软件内随时增补。',
                  font=('Microsoft YaHei', 9), foreground='#888').pack(anchor='w', pady=(6, 0))
        self.nav(show_back=self.page_welcome, show_next=self.start_install, next_text='开始安装 ▶')
        self.load_catalogs()

    def pick_dir(self):
        d = filedialog.askdirectory(initialdir=self.install_dir.get() or 'C:\\')
        if d: self.install_dir.set(d)

    def load_catalogs(self):
        def work():
            try:
                # 工具分类（catalog.json）
                cat = fetch_json(TOOLS_OWNER, TOOLS_REPO, TOOLS_BRANCH, 'catalog.json')
                self.tools_cat = [(c['category'], len(c['tools'])) for c in cat['catalog']]
            except Exception as e:
                self.tools_cat = []
                self.logq.append(('log', '工具清单获取失败: %s' % e))
            try:
                mc = fetch_json(REPO_OWNER, REPO_REPO, BRANCH, 'models-catalog.json')
                self.models_cat = [(c, len(mc['models'].get(c, []))) for c in mc.get('categories', [])]
                self._models_data = mc
            except Exception as e:
                self.models_cat = []
                self._models_data = {'models': {}}
                self.logq.append(('log', '模型清单获取失败: %s' % e))
            self.logq.append(('fill_lists',))
        threading.Thread(target=work, daemon=True).start()
        self.poll_log()

    def poll_log(self):
        try:
            while self.logq:
                item = self.logq.pop(0)
                if item[0] == 'fill_lists':
                    self.fill_lists()
                elif item[0] == 'log':
                    try: self.install_log.insert('end', item[1] + '\n'); self.install_log.see('end')
                    except Exception: pass
                elif item[0] == 'stage':
                    self.stage_var.set(item[1]); self.total_bar['value'] = item[2]
                elif item[0] == 'done':
                    self.page_done(item[1])
                    return
        except Exception:
            pass
        self.after(120, self.poll_log)

    def fill_lists(self):
        for box, cats, sel in ((self.tools_box, self.tools_cat, self.sel_tools),
                               (self.models_box, self.models_cat, self.sel_models)):
            box.delete(0, 'end')
            sel.clear()
            for name, n in cats:
                sel[name] = [False]
                box.insert('end', f'     {name}（{n} 个）')
            box.bind('<Button-1>', lambda e, b=box, s=sel: self.toggle_item(e, b, s))

    def toggle_item(self, event, box, sel):
        idx = box.nearest(event.y)
        if idx < 0: return
        name = list(sel.keys())[idx]
        sel[name][0] = not sel[name][0]
        cats = self.tools_cat if box is self.tools_box else self.models_cat
        cnt = dict(cats).get(name, 0)
        box.delete(idx)
        box.insert(idx, ('  ✓  ' if sel[name][0] else '     ') + f'{name}（{cnt} 个）')

    # ---- 页3 安装进度 ----
    def start_install(self):
        d = self.install_dir.get().strip()
        if not d or len(d) < 4:
            return messagebox.showwarning('提示', '请选择有效的安装目录')
        self.clear()
        ttk.Label(self.container, text='正在安装…', font=('Microsoft YaHei', 14, 'bold')).pack(anchor='w', pady=(0, 8))
        self.total_bar = ttk.Progressbar(self.container, maximum=100)
        self.total_bar.pack(fill='x')
        self.stage_var = tk.StringVar(value='准备中…')
        ttk.Label(self.container, textvariable=self.stage_var, font=('Microsoft YaHei', 10)).pack(anchor='w', pady=4)
        self.install_log = tk.Text(self.container, height=16, font=('Consolas', 9), state='normal')
        self.install_log.pack(fill='both', expand=True)
        self.poll_log()
        self.logq.append(('log', '安装目录: ' + d))
        threading.Thread(target=self.do_install, args=(d,), daemon=True).start()

    def set_stage(self, text, pct):
        self.logq.append(('stage', text, pct))

    def do_install(self, dest):
        try:
            os.makedirs(dest, exist_ok=True)
            total_steps = 3
            # ---- 1. 基础程序 ----
            self.set_stage('1/3 下载基础程序（约 355MB，取决于网速）…', 2)
            tmp = os.path.join(tempfile.gettempdir(), 'GeekHub-setup-%d.zip' % os.getpid())
            self.download_big(RELEASE_URL, tmp, base=2, span=45)   # 2%~47%
            self.set_stage('1/3 解压基础程序…', 48)
            with zipfile.ZipFile(tmp) as z:
                names = z.namelist()
                for i, n in enumerate(names):
                    z.extract(n, dest)
                    if i % 40 == 0:
                        self.set_stage('1/3 解压基础程序… %d/%d' % (i, len(names)), 48 + 12 * i / max(1, len(names)))
            os.remove(tmp)
            # zip 内顶层是 GeekHub/，若解压到了 dest/GeekHub 需上提一层
            inner = os.path.join(dest, 'GeekHub')
            if os.path.isdir(inner) and os.path.isfile(os.path.join(inner, 'GeekHub.exe')):
                for it in os.listdir(inner):
                    shutil.move(os.path.join(inner, it), os.path.join(dest, it))
                os.rmdir(inner)
            self.log('基础程序完成')
            # ---- 2. 工具（分类 zip 通道：一次下载整类，含 exe）----
            picked_t = [k for k, v in self.sel_tools.items() if v[0]]
            if picked_t:
                self.set_stage('2/3 下载工具库清单…', 62)
                cat = fetch_json(TOOLS_OWNER, TOOLS_REPO, TOOLS_BRANCH, 'catalog.json')
                troot = os.path.join(dest, 'resources', 'tools')
                for ci, c in enumerate([c for c in cat['catalog'] if c['category'] in picked_t]):
                    name = c['category']
                    pkg = c.get('package', 'packages/' + name + '.zip')
                    mb = c.get('packageMB', '?')
                    enc = urllib.parse.quote(pkg)
                    self.set_stage(f'2/3 下载工具分类 {name}（{mb}MB）…', 62 + 20 * ci / max(1, len(picked_t)))
                    buf = fetch(f'https://cdn.jsdelivr.net/gh/{TOOLS_OWNER}/{TOOLS_REPO}@{TOOLS_BRANCH}/{enc}', 600)
                    tmp = os.path.join(tempfile.gettempdir(), 'geekhub-cat.zip')
                    with open(tmp, 'wb') as f: f.write(buf)
                    self.set_stage(f'2/3 安装工具分类 {name}…', 62 + 20 * (ci + 0.5) / max(1, len(picked_t)))
                    # 包内路径 = <分类>/<工具>/<文件>（无 tools/ 前缀），解压直落 resources/tools/
                    with zipfile.ZipFile(tmp) as z:
                        z.extractall(troot)
                    os.remove(tmp)
                    self.log('工具分类完成: %s' % name)
                self.set_stage('2/3 工具安装完成', 82)
            else:
                self.log('未勾选工具，跳过')
            # ---- 3. 模型 ----
            picked_m = [k for k, v in self.sel_models.items() if v[0]]
            if picked_m:
                self.set_stage('3/3 下载模型清单…', 83)
                mc = getattr(self, '_models_data', None) or fetch_json(REPO_OWNER, REPO_REPO, BRANCH, 'models-catalog.json')
                files = []
                for c, models in mc['models'].items():
                    if c not in picked_m: continue
                    for m in models:
                        for f in m['files']:
                            files.append((f'models/{m["dir"]}/{f[0]}', f[1]))
                self.log('模型: %d 个分类, %d 个文件' % (len(picked_m), len(files)))
                dst_root = os.path.join(dest, 'resources', 'app', 'src', 'renderer', 'assets', 'live2d')
                for i, (p, sha) in enumerate(files):
                    rel = p[len('models/'):]
                    self.write_file(REPO_OWNER, REPO_REPO, BRANCH, p, sha, os.path.join(dst_root, rel))
                    self.set_stage('3/3 安装模型 %d/%d' % (i + 1, len(files)), 83 + 15 * (i + 1) / max(1, len(files)))
            else:
                self.log('未勾选额外模型，跳过')
            self.set_stage('安装完成！', 100)
            self.log('全部完成 → ' + dest)
            self.logq.append(('done', dest))
        except Exception as e:
            self.set_stage('安装失败', 0)
            self.log('错误: %s' % e)
            messagebox.showerror('安装失败', str(e) + '\n\n多为网络问题，请检查网络后重试。')

    def download_big(self, url, dst, base, span):
        """大文件下载（支持进度与重试）"""
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers=UA)
                with urllib.request.urlopen(req, timeout=120) as r, open(dst, 'wb') as f:
                    total = int(r.headers.get('Content-Length') or 0)
                    got = 0
                    while True:
                        chunk = r.read(1 << 20)
                        if not chunk: break
                        f.write(chunk); got += len(chunk)
                        if total:
                            self.set_stage('1/3 下载基础程序… %.1f/%.1f MB' % (got / 1048576, total / 1048576),
                                           base + span * got / total)
                if os.path.getsize(dst) > 0:
                    return
            except Exception as e:
                self.log('下载重试 %d/3: %s' % (attempt + 1, e))
        raise IOError('基础程序下载失败（3 次重试后）')

    def write_file(self, owner, repo, branch, path, sha, dst):
        if os.path.isfile(dst) and os.path.getsize(dst) > 0:
            return  # 断点续装：已存在跳过
        buf = fetch_repo_file(owner, repo, branch, path, sha)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, 'wb') as f:
            f.write(buf)

    def log(self, s):
        self.logq.append(('log', s))

    # ---- 页4 完成 ----
    def page_done(self, dest):
        self.clear()
        ttk.Label(self.container, text='🎉 安装完成', font=('Microsoft YaHei', 18, 'bold')).pack(pady=(40, 10))
        ttk.Label(self.container, text='安装目录: ' + dest).pack()
        ttk.Label(self.container, text='双击 GeekHub.exe 即可使用；工具与模型可随时在软件内增补。').pack(pady=6)
        bar = ttk.Frame(self.container); bar.pack(pady=16)
        ttk.Button(bar, text='打开安装目录', command=lambda: os.startfile(dest)).pack(side='left', padx=6)
        ttk.Button(bar, text='创建桌面快捷方式', command=lambda: self.make_shortcut(dest)).pack(side='left', padx=6)
        ttk.Button(bar, text='立即启动 GeekHub', command=lambda: subprocess.Popen([os.path.join(dest, 'GeekHub.exe')], cwd=dest)).pack(side='left', padx=6)

    def make_shortcut(self, dest):
        try:
            desk = os.path.join(os.environ['USERPROFILE'], 'Desktop')
            ps = ('$s=(New-Object -COM WScript.Shell).CreateShortcut(\'%s\\GeekHub.lnk\');'
                  '$s.TargetPath=\'%s\\GeekHub.exe\';$s.WorkingDirectory=\'%s\';$s.Save()'
                  % (desk, dest.rstrip('\\'), dest))
            subprocess.run(['powershell', '-NoProfile', '-Command', ps], capture_output=True, timeout=30)
            messagebox.showinfo('完成', '桌面快捷方式已创建')
        except Exception as e:
            messagebox.showerror('失败', str(e))

    def poll_done(self):
        self.poll_log()

if __name__ == '__main__':
    Installer().mainloop()

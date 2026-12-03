#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""GeekHub 在线安装器：现代简约向导，按需从 GitHub 下载基础程序 / 工具 / 模型"""
import os, sys, json, shutil, threading, zipfile, tempfile, subprocess
import urllib.request, urllib.error, urllib.parse, hashlib
import tkinter as tk
from tkinter import filedialog, messagebox

REPO_OWNER, REPO_REPO, BRANCH = 'John-HB', 'geekhub', 'main'
TOOLS_OWNER, TOOLS_REPO, TOOLS_BRANCH = 'John-HB', 'geekhub-tools', 'main'
RELEASE_URL = f'https://github.com/{REPO_OWNER}/{REPO_REPO}/releases/latest/download/GeekHub-Windows-x64.zip'
UA = {'User-Agent': 'GeekHub-Installer'}

# ---------- 配色（现代简约，白底 + 蓝色主色） ----------
BG       = '#FFFFFF'   # 主背景：白
BG_SOFT  = '#F5F7FA'   # 次背景：浅灰白
PRIMARY  = '#2563EB'   # 主蓝
PRIMARY_D= '#1D4ED8'   # 深蓝（hover）
TEXT     = '#1F2937'   # 主文字
TEXT_SUB = '#6B7280'   # 次文字
BORDER   = '#E5E7EB'   # 描边
HEADER_H = 84

def res_icon():
    """图标路径：打包后在 _MEIPASS，源码运行时按相对路径"""
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    for p in (os.path.join(base, 'assets', 'icon-setup.ico'),
              os.path.join(base, 'assets', 'icon.ico')):
        if os.path.isfile(p): return p
    return None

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

# ---------- 安装器 GUI ----------
class Installer(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title('GeekHub 安装向导')
        self.geometry('700x640')
        self.minsize(640, 600)
        self.configure(bg=BG)
        ico = res_icon()
        if ico:
            try: self.iconbitmap(ico)
            except Exception: pass

        # 顶部品牌横幅（蓝色渐变感：纯色 + 底部细线）
        self.header = tk.Frame(self, bg=PRIMARY, height=HEADER_H)
        self.header.pack(fill='x', side='top')
        self.header.pack_propagate(False)
        hl = tk.Frame(self.header, bg=PRIMARY)
        hl.pack(fill='both', expand=True, padx=28, pady=14)
        # logo 图（若有）
        self._header_img = None
        ico = res_icon()
        if ico:
            try:
                from PIL import Image, ImageTk
                im = Image.open(ico).convert('RGBA').resize((48, 48), Image.LANCZOS)
                self._header_img = ImageTk.PhotoImage(im)
                tk.Label(hl, image=self._header_img, bg=PRIMARY).pack(side='left', padx=(0, 12))
            except Exception:
                pass
        tx = tk.Frame(hl, bg=PRIMARY)
        tx.pack(side='left')
        tk.Label(tx, text='GeekHub', font=('Microsoft YaHei UI', 20, 'bold'),
                 fg='#FFFFFF', bg=PRIMARY).pack(anchor='w')
        tk.Label(tx, text='工具聚合平台  ·  Live2D 桌面宠物', font=('Microsoft YaHei UI', 10),
                 fg='#DBEAFE', bg=PRIMARY).pack(anchor='w')

        # 内容区（白底）
        self.container = tk.Frame(self, bg=BG)
        self.container.pack(fill='both', expand=True, padx=28, pady=18)

        self.install_dir = tk.StringVar(value=os.path.join(os.environ.get('LOCALAPPDATA', r'C:\Users\Public'), 'GeekHub'))
        self.sel_tools = {}
        self.sel_models = {}
        self.tools_cat = []
        self.models_cat = []
        self.shortcut_var = tk.BooleanVar(value=True)
        self.autostart_var = tk.BooleanVar(value=False)
        self.logq = []
        self.page_welcome()

    def clear(self):
        for w in self.container.winfo_children():
            w.destroy()

    def btn(self, parent, text, cmd, primary=False, width=None):
        """统一按钮样式：primary=蓝底白字，否则白底描边"""
        return tk.Button(parent, text=text, command=cmd,
                         font=('Microsoft YaHei UI', 10),
                         bg=PRIMARY if primary else BG,
                         fg='#FFFFFF' if primary else TEXT,
                         activebackground=PRIMARY_D if primary else BG_SOFT,
                         activeforeground='#FFFFFF' if primary else TEXT,
                         relief='flat', bd=0, highlightthickness=1,
                         highlightbackground=PRIMARY if primary else BORDER,
                         highlightcolor=PRIMARY if primary else BORDER,
                         padx=16, pady=7, width=width, cursor='hand2')

    def label(self, parent, text, size=11, bold=False, color=TEXT, **kw):
        return tk.Label(parent, text=text, font=('Microsoft YaHei UI', size, 'bold' if bold else 'normal'),
                        fg=color, bg=BG, **kw)

    def nav(self, show_next=None, next_text='下一步', show_back=None, back_text='上一步'):
        bar = tk.Frame(self.container, bg=BG)
        bar.pack(side='bottom', fill='x', pady=(14, 0))
        tk.Frame(bar, bg=BORDER, height=1).pack(fill='x', side='top', pady=(0, 10))
        if show_back:
            self.btn(bar, back_text, show_back).pack(side='left')
        if show_next:
            self.btn(bar, next_text, show_next, primary=True).pack(side='right')

    # ---- 页1 欢迎 ----
    def page_welcome(self):
        self.clear()
        f = tk.Frame(self.container, bg=BG)
        f.pack(fill='both', expand=True)
        self.label(f, '欢迎安装 GeekHub', 22, True).pack(anchor='w', pady=(26, 6))
        self.label(f, '一个集工具聚合与 Live2D 桌面宠物于一体的效率工具箱', 11, color=TEXT_SUB).pack(anchor='w')
        card = tk.Frame(f, bg=BG_SOFT, highlightthickness=1, highlightbackground=BORDER)
        card.pack(fill='x', pady=(28, 0), ipadx=8, ipady=8)
        intro = [
            ('◆  基础程序', 'GeekHub 主程序 + 7 个精选桌宠模型，约 160MB'),
            ('◆  工具库', '54 个分类、400+ 实用工具，按分类自由勾选'),
            ('◆  桌宠模型', '200+ 角色按分类勾选，装好后也能随时增补'),
        ]
        for title, desc in intro:
            row = tk.Frame(card, bg=BG_SOFT)
            row.pack(fill='x', padx=14, pady=7)
            self.label(row, title, 11, True, PRIMARY).pack(side='left', anchor='w', padx=(0, 6))
            self.label(row, desc, 10, color=TEXT_SUB).pack(side='left')
        self.label(f, '只下载你勾选的内容；安装后可在软件内随时增补工具与模型。',
                   10, color=TEXT_SUB).pack(anchor='w', pady=(18, 0))
        self.nav(show_next=self.page_components)

    # ---- 页2 组件选择 ----
    def page_components(self):
        self.clear()
        self.label(self.container, '选择安装位置与组件', 16, True).pack(anchor='w', pady=(0, 14))

        # 安装目录
        row = tk.Frame(self.container, bg=BG)
        row.pack(fill='x')
        self.label(row, '安装目录', 10, True).pack(side='left')
        ent = tk.Entry(row, textvariable=self.install_dir, font=('Microsoft YaHei UI', 10),
                       relief='flat', highlightthickness=1, highlightbackground=BORDER,
                       highlightcolor=PRIMARY, bg=BG, fg=TEXT)
        ent.pack(side='left', fill='x', expand=True, padx=10, ipady=5)
        self.btn(row, '浏览…', self.pick_dir).pack(side='left')

        # 基础程序（必选）
        base = tk.Frame(self.container, bg=BG_SOFT, highlightthickness=1, highlightbackground=BORDER)
        base.pack(fill='x', pady=(14, 0), ipady=6)
        inner = tk.Frame(base, bg=BG_SOFT)
        inner.pack(fill='x', padx=14, pady=6)
        tk.Label(inner, text='✓', font=('Microsoft YaHei UI', 13, 'bold'), fg=PRIMARY, bg=BG_SOFT).pack(side='left')
        self.label(inner, 'GeekHub 基础程序（必选）', 11, True).pack(side='left', padx=(6, 0))
        self.label(inner, '主程序 + 7 个精选桌宠模型 · 约 160MB', 10, color=TEXT_SUB).pack(side='left', padx=10)

        # 勾选框（真正 Checkbutton，不再是按钮）
        opts = tk.Frame(self.container, bg=BG)
        opts.pack(fill='x', pady=(12, 0))
        cbstyle = dict(font=('Microsoft YaHei UI', 10), fg=TEXT, bg=BG,
                       activebackground=BG, selectcolor=BG, anchor='w')
        tk.Checkbutton(opts, text='创建桌面快捷方式', variable=self.shortcut_var, **cbstyle).pack(side='left', padx=(0, 20))
        tk.Checkbutton(opts, text='开机自动启动', variable=self.autostart_var, **cbstyle).pack(side='left')

        # 工具 / 模型分类（列表勾选）
        body = tk.Frame(self.container, bg=BG, height=210)
        body.pack(fill='both', pady=(12, 0))   # 不 expand：给底部导航条留空间
        body.pack_propagate(False)
        lf = tk.LabelFrame(body, text=' 工具库（点击切换勾选） ', font=('Microsoft YaHei UI', 10),
                           fg=TEXT, bg=BG, highlightthickness=1, highlightbackground=BORDER)
        lf.pack(side='left', fill='both', expand=True, padx=(0, 6))
        self.tools_box = tk.Listbox(lf, selectmode='none', exportselection=False,
                                    font=('Microsoft YaHei UI', 10), bg=BG, fg=TEXT,
                                    highlightthickness=0, relief='flat')
        self.tools_box.pack(fill='both', expand=True, padx=6, pady=6)
        lm = tk.LabelFrame(body, text=' 桌宠模型（点击切换勾选） ', font=('Microsoft YaHei UI', 10),
                           fg=TEXT, bg=BG, highlightthickness=1, highlightbackground=BORDER)
        lm.pack(side='left', fill='both', expand=True, padx=(6, 0))
        self.models_box = tk.Listbox(lm, selectmode='none', exportselection=False,
                                     font=('Microsoft YaHei UI', 10), bg=BG, fg=TEXT,
                                     highlightthickness=0, relief='flat')
        self.models_box.pack(fill='both', expand=True, padx=6, pady=6)
        self.label(self.container, '提示：点击列表项切换勾选（✓ = 安装）；不勾选也能装好后在软件内增补。',
                   9, color=TEXT_SUB).pack(anchor='w', pady=(6, 0))
        self.nav(show_back=self.page_welcome, show_next=self.start_install, next_text='开始安装')
        self.load_catalogs()

    def pick_dir(self):
        d = filedialog.askdirectory(initialdir=self.install_dir.get() or 'C:\\')
        if d: self.install_dir.set(d)

    def load_catalogs(self):
        def work():
            try:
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
                    self.stage_var.set(item[1]); self._set_progress(item[2])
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
        self.label(self.container, '正在安装…', 16, True).pack(anchor='w', pady=(0, 14))
        self.total_bar = tk.Canvas(self.container, height=8, bg=BORDER, highlightthickness=0)
        self.total_bar.pack(fill='x')
        self._bar_fill = self.total_bar.create_rectangle(0, 0, 0, 8, fill=PRIMARY, outline='')
        self.stage_var = tk.StringVar(value='准备中…')
        self.label(self.container, '', 10, color=TEXT_SUB).pack(anchor='w', pady=(6, 0))
        tk.Label(self.container, textvariable=self.stage_var, font=('Microsoft YaHei UI', 10),
                 fg=TEXT_SUB, bg=BG).pack(anchor='w', pady=(4, 6))
        self.install_log = tk.Text(self.container, height=12, font=('Consolas', 9),
                                   bg=BG_SOFT, fg=TEXT_SUB, relief='flat', highlightthickness=1,
                                   highlightbackground=BORDER)
        self.install_log.pack(fill='both', expand=True)
        # 兼容 set_stage 里的 value 赋值（现在 self.total_bar 是 Canvas）
        self._orig_poll = True
        self.poll_log()
        self.logq.append(('log', '安装目录: ' + d))
        threading.Thread(target=self.do_install, args=(d,), daemon=True).start()

    def set_stage(self, text, pct):
        self.logq.append(('stage', text, pct))

    def _set_progress(self, pct):
        try:
            w = max(1, int(self.total_bar.winfo_width()))
            self.total_bar.coords(self._bar_fill, 0, 0, int(w * max(0, min(100, pct)) / 100), 8)
        except Exception:
            pass

    def do_install(self, dest):
        try:
            os.makedirs(dest, exist_ok=True)
            # ---- 1. 基础程序 ----
            self.set_stage('1/3 下载基础程序（约 160MB，取决于网速）…', 2)
            tmp = os.path.join(tempfile.gettempdir(), 'GeekHub-setup-%d.zip' % os.getpid())
            self.download_big(RELEASE_URL, tmp, base=2, span=45)
            self.set_stage('1/3 解压基础程序…', 48)
            with zipfile.ZipFile(tmp) as z:
                names = z.namelist()
                for i, n in enumerate(names):
                    z.extract(n, dest)
                    if i % 40 == 0:
                        self.set_stage('1/3 解压基础程序… %d/%d' % (i, len(names)), 48 + 12 * i / max(1, len(names)))
            os.remove(tmp)
            inner = os.path.join(dest, 'GeekHub')
            if os.path.isdir(inner) and os.path.isfile(os.path.join(inner, 'GeekHub.exe')):
                for it in os.listdir(inner):
                    shutil.move(os.path.join(inner, it), os.path.join(dest, it))
                os.rmdir(inner)
            self.log('基础程序完成')
            # ---- 2. 工具 ----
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
            # ---- 快捷方式 / 开机启动（按勾选自动完成）----
            if self.shortcut_var.get():
                self.make_shortcut(dest, quiet=True)
                self.log('已创建桌面快捷方式')
            if self.autostart_var.get():
                self.add_autostart(dest)
                self.log('已设置开机启动')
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
            return
        buf = fetch_repo_file(owner, repo, branch, path, sha)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, 'wb') as f:
            f.write(buf)

    def log(self, s):
        self.logq.append(('log', s))

    def make_shortcut(self, dest, quiet=False):
        try:
            desk = os.path.join(os.environ['USERPROFILE'], 'Desktop')
            if not os.path.isdir(desk):
                desk = os.path.join(os.environ.get('PUBLIC', r'C:\Users\Public'), 'Desktop')
            ico = os.path.join(dest, 'assets', 'icon.ico')
            ps = ("$ws=New-Object -COM WScript.Shell;"
                  "$s=$ws.CreateShortcut('%s\\GeekHub.lnk');"
                  "$s.TargetPath='%s\\GeekHub.exe';"
                  "$s.WorkingDirectory='%s';"
                  "$s.Description='GeekHub 工具箱与桌面宠物';"
                  + ("$s.IconLocation='%s';" % ico if os.path.isfile(ico) else "")
                  + "$s.Save()") % (desk, dest.rstrip('\\'), dest)
            subprocess.run(['powershell', '-NoProfile', '-Command', ps], capture_output=True, timeout=30)
            if not quiet: messagebox.showinfo('完成', '桌面快捷方式已创建')
            return True
        except Exception as e:
            if not quiet: messagebox.showerror('失败', str(e))
            return False

    def add_autostart(self, dest):
        try:
            ps = ("$ws=New-Object -COM WScript.Shell;"
                  "$s=$ws.CreateShortcut($ws.StartupPath+'\\GeekHub.lnk');"
                  "$s.TargetPath='%s\\GeekHub.exe';"
                  "$s.WorkingDirectory='%s';$s.Save()") % (dest.rstrip('\\'), dest)
            subprocess.run(['powershell', '-NoProfile', '-Command', ps], capture_output=True, timeout=30)
            return True
        except Exception:
            return False

    # ---- 页4 完成 ----
    def page_done(self, dest):
        self._done_dir = dest
        self.clear()
        f = tk.Frame(self.container, bg=BG)
        f.pack(fill='both', expand=True)
        # 完成图标（用 ✓ 圆圈）
        tk.Label(f, text='✓', font=('Segoe UI', 54, 'bold'), fg=PRIMARY, bg=BG).pack(pady=(40, 4))
        self.label(f, '安装完成', 22, True).pack()
        self.label(f, 'GeekHub 已安装到：' + dest, 10, color=TEXT_SUB).pack(pady=(10, 0))
        tips = '双击桌面快捷方式即可启动。工具与模型可随时在软件内增补。'
        self.label(f, tips, 10, color=TEXT_SUB).pack(pady=(6, 0))
        bar = tk.Frame(f, bg=BG)
        bar.pack(pady=(28, 0))
        self.btn(bar, '打开安装目录', lambda: os.startfile(dest)).pack(side='left', padx=5)
        self.btn(bar, '立即启动 GeekHub', self.launch_and_close, primary=True).pack(side='left', padx=5)

    def launch_and_close(self):
        """启动 GeekHub 后自动关闭安装窗口"""
        dest = getattr(self, '_done_dir', '')
        try:
            subprocess.Popen([os.path.join(dest, 'GeekHub.exe')], cwd=dest)
        finally:
            self.destroy()

if __name__ == '__main__':
    Installer().mainloop()

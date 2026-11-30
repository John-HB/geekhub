# -*- coding: utf-8 -*-
"""GeekToolbox 桌面悬浮壳 —— 插件式工具箱。

两个独立窗口：
  悬浮球 = 圆形（Windows 透明色键剔掉四角）
  展开面板 = 普通矩形窗口
新增工具：在 plugins/ 下放一个文件夹（plugin.json + plugin.py），重启即可。
"""
from __future__ import annotations

import os
import sys
import time
import tkinter as tk
from tkinter import ttk
from typing import Optional

if getattr(sys, "frozen", False):
    # PyInstaller 打包后：代码在临时目录，数据（plugins/config/logs）在 exe 旁边
    APP_DIR = os.path.dirname(sys.executable)
    BUNDLE_DIR = getattr(sys, "_MEIPASS", APP_DIR)
else:
    APP_DIR = os.path.dirname(os.path.abspath(__file__))
    BUNDLE_DIR = APP_DIR
HERE = APP_DIR
for _p in (APP_DIR, BUNDLE_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from plugin_api import PluginLoader, LoadedPlugin

PANEL_W, PANEL_H = 460, 640
BALL_SIZE = 76
TRANSPARENT = "#FF00FF"          # 仅用于悬浮球的透明色键
LOG_PATH = os.path.join(HERE, "logs", "app.log")

BG = "#0F131C"
PANEL_BG = "#151923"
SIDE_BG = "#101620"
CARD = "#1E2431"
TEXT = "#E6EAF2"
MUTED = "#8C9AB0"
PRIMARY = "#2F6BFF"


def log(msg: str) -> None:
    try:
        os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}\n")
    except OSError:
        pass


def memory_percent() -> float:
    import ctypes

    class MEM(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]
    try:
        mem = MEM()
        mem.dwLength = ctypes.sizeof(MEM)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem))
        return float(mem.dwMemoryLoad)
    except Exception:
        return 0.0


class FloatingToolbox:
    def __init__(self, root: tk.Tk):
        self.root = root
        root.withdraw()  # 只作主控，不显示

        self.current: Optional[LoadedPlugin] = None
        self._expanded = False
        self._drag_win: Optional[tk.Toplevel] = None
        self._drag_offset = (0, 0)
        self._moved = False

        # --- 悬浮球窗口（圆形）
        self.ball_win = tk.Toplevel(root)
        self.ball_win.overrideredirect(True)
        self.ball_win.attributes("-topmost", True)
        self.ball_win.attributes("-transparentcolor", TRANSPARENT)
        self.ball_win.configure(bg=TRANSPARENT)

        # --- 面板窗口（矩形，无透明色键）
        self.panel_win = tk.Toplevel(root)
        self.panel_win.overrideredirect(True)
        self.panel_win.attributes("-topmost", True)
        self.panel_win.configure(bg=BG)

        self._build_ball()
        self._build_panel()

        self.menu = tk.Menu(root, tearoff=0, bg=CARD, fg=TEXT, activebackground=PRIMARY)
        self.menu.add_command(label="显示 / 隐藏", command=self.toggle)
        self.menu.add_command(label="重新加载插件", command=self.reload_plugins)
        self.menu.add_separator()
        self.menu.add_command(label="退出", command=self.quit)
        for w in (self.ball_win, self.panel_win):
            w.bind("<Button-3>", lambda e: self.menu.post(e.x_root, e.y_root))

        # 插件目录：优先 exe 旁边（用户可改），其次打包内置
        plugin_dir = os.path.join(APP_DIR, "plugins")
        if not os.path.isdir(plugin_dir):
            plugin_dir = os.path.join(BUNDLE_DIR, "plugins")
        self.loader = PluginLoader(plugin_dir, self)
        log(f"启动 APP_DIR={APP_DIR} BUNDLE_DIR={BUNDLE_DIR} plugins={plugin_dir}")
        self.reload_plugins()
        log(f"插件扫描完成 {len(self.loader.plugins)} 个 errors={self.loader.errors}")
        self.show_ball()
        self._tick_ball()

    # ---------------------------------------------------------- 宿主能力
    def log(self, msg: str) -> None:
        log(msg)

    def notify(self, msg: str) -> None:
        if hasattr(self, "lbl_status"):
            self.lbl_status.configure(text=msg)

    # ---------------------------------------------------------- 悬浮球（圆形）
    def _build_ball(self) -> None:
        self.ball_canvas = tk.Canvas(self.ball_win, width=BALL_SIZE, height=BALL_SIZE,
                                     bg=TRANSPARENT, highlightthickness=0)
        self.ball_canvas.pack()
        self.ball_canvas.bind("<ButtonPress-1>", lambda e: self._drag_start(e, self.ball_win))
        self.ball_canvas.bind("<B1-Motion>", lambda e: self._drag_move(e, self.ball_win))
        self.ball_canvas.bind("<ButtonRelease-1>", self._ball_release)

    def _draw_ball(self) -> None:
        c = self.ball_canvas
        c.delete("all")
        s = BALL_SIZE
        pct = memory_percent()
        c.create_arc(3, 3, s - 3, s - 3, start=90, extent=-360,
                     outline="#2A3346", width=5, style="arc")
        c.create_arc(3, 3, s - 3, s - 3, start=90, extent=-360 * pct / 100,
                     outline=PRIMARY if pct < 85 else "#E5484D", width=5, style="arc")
        c.create_oval(11, 11, s - 11, s - 11, fill="#1B2230", outline="")
        c.create_text(s / 2, s / 2 - 7, text=f"{pct:.0f}%", fill=TEXT,
                      font=("Microsoft YaHei UI", 15, "bold"))
        c.create_text(s / 2, s / 2 + 13, text="内存", fill=MUTED,
                      font=("Microsoft YaHei UI", 8))

    def _tick_ball(self) -> None:
        self._draw_ball()
        self.root.after(5000, self._tick_ball)

    def _ball_release(self, event) -> None:
        if not self._moved:
            self.show_panel()
        self._moved = False

    # ---------------------------------------------------------- 面板（矩形）
    def _build_panel(self) -> None:
        title = tk.Frame(self.panel_win, bg="#121927", height=42)
        title.pack(fill="x")
        title.pack_propagate(False)
        tk.Label(title, text=" ⚡ 极客工具箱", bg="#121927", fg=TEXT,
                 font=("Microsoft YaHei UI", 11, "bold")).pack(side="left", padx=10)
        tk.Button(title, text="×", bg="#121927", fg=MUTED, bd=0, activebackground="#E5484D",
                  activeforeground="white", font=("Microsoft YaHei UI", 15),
                  command=self.quit).pack(side="right", padx=10)
        tk.Button(title, text="—", bg="#121927", fg=MUTED, bd=0, activebackground="#252F44",
                  font=("Microsoft YaHei UI", 13), command=self.show_ball).pack(side="right")
        for w in (title,) + tuple(title.winfo_children()):
            w.bind("<ButtonPress-1>", lambda e: self._drag_start(e, self.panel_win))
            w.bind("<B1-Motion>", lambda e: self._drag_move(e, self.panel_win))

        body = tk.Frame(self.panel_win, bg=BG)
        body.pack(fill="both", expand=True)

        self.sidebar = tk.Frame(body, bg=SIDE_BG, width=58)
        self.sidebar.pack(side="left", fill="y")
        self.sidebar.pack_propagate(False)

        self.content = tk.Frame(body, bg=PANEL_BG)
        self.content.pack(side="left", fill="both", expand=True)

        self.lbl_status = tk.Label(self.panel_win, text="就绪", bg="#121927", fg=MUTED,
                                   font=("Microsoft YaHei UI", 8), anchor="w",
                                   padx=10, height=1)
        self.lbl_status.pack(fill="x", side="bottom")

    def reload_plugins(self) -> None:
        for child in self.sidebar.winfo_children():
            child.destroy()
        for child in self.content.winfo_children():
            child.destroy()
        self.loader.scan()
        self.current = None
        for plugin in self.loader.plugins:
            btn = tk.Button(self.sidebar, text=plugin.icon, bg=SIDE_BG, fg=MUTED, bd=0,
                            activebackground="#1C2638", activeforeground=TEXT,
                            font=("Segoe UI Symbol", 17), height=2,
                            command=lambda p=plugin: self.activate(p))
            btn.pack(fill="x", pady=(6, 0))
            self._tip(btn, f"{plugin.name}  —  {plugin.description}")
        if self.loader.plugins:
            self.activate(self.loader.plugins[0])
        else:
            tk.Label(self.content, text="没有找到插件\n请在 plugins/ 下放置插件文件夹",
                     bg=PANEL_BG, fg=MUTED, font=("Microsoft YaHei UI", 10)).pack(pady=60)
        if self.loader.errors:
            self.lbl_status.configure(text="插件加载错误：" + self.loader.errors[0][:60])
            log("插件错误：" + "; ".join(self.loader.errors))
        else:
            self.lbl_status.configure(text=f"已加载 {len(self.loader.plugins)} 个插件　·　右键菜单可重新加载")

    def _tip(self, widget: tk.Widget, text: str) -> None:
        widget.bind("<Enter>", lambda e: self.lbl_status.configure(text=text))

    def activate(self, plugin: LoadedPlugin) -> None:
        if self.current is plugin:
            return
        if self.current:
            try:
                self.current.instance.on_hide()
            except Exception as exc:
                log(f"插件隐藏失败 {self.current.id}: {exc}")
        for child in self.content.winfo_children():
            child.destroy()
        self.current = plugin
        try:
            frame = plugin.instance.build(self.content)
            frame.pack(fill="both", expand=True)
            plugin.frame = frame
            plugin.instance.on_show()
        except Exception as exc:
            tk.Label(self.content, text=f"插件加载失败：{exc}", bg=PANEL_BG,
                     fg="#FF6B6B", font=("Microsoft YaHei UI", 10)).pack(pady=40)
            log(f"插件构建失败 {plugin.id}: {exc}")

    # ---------------------------------------------------------- 显隐 / 拖动
    def _place(self, win: tk.Toplevel, w: int, h: int) -> None:
        x, y = win.winfo_x(), win.winfo_y()
        sw, sh = win.winfo_screenwidth(), win.winfo_screenheight()
        win.geometry(f"{w}x{h}+{max(0, min(x, sw - w))}+{max(0, min(y, sh - h))}")

    def show_ball(self) -> None:
        self.panel_win.withdraw()
        self._place(self.ball_win, BALL_SIZE, BALL_SIZE)
        self.ball_win.deiconify()
        self.ball_win.lift()
        self._expanded = False

    def show_panel(self) -> None:
        self.ball_win.withdraw()
        # 面板尽量开在球原来的位置附近
        bx, by = self.ball_win.winfo_x(), self.ball_win.winfo_y()
        sw, sh = self.panel_win.winfo_screenwidth(), self.panel_win.winfo_screenheight()
        x = max(0, min(bx - 40, sw - PANEL_W))
        y = max(0, min(by - 20, sh - PANEL_H))
        self.panel_win.geometry(f"{PANEL_W}x{PANEL_H}+{x}+{y}")
        self.panel_win.deiconify()
        self.panel_win.lift()
        self._expanded = True

    def toggle(self) -> None:
        self.show_ball() if self._expanded else self.show_panel()

    def _drag_start(self, event, win: tk.Toplevel) -> None:
        self._drag_win = win
        self._drag_offset = (event.x_root - win.winfo_x(), event.y_root - win.winfo_y())
        self._moved = False

    def _drag_move(self, event, win: tk.Toplevel) -> None:
        self._moved = True
        win.geometry(f"+{event.x_root - self._drag_offset[0]}"
                     f"+{event.y_root - self._drag_offset[1]}")

    def quit(self) -> None:
        for p in self.loader.plugins:
            try:
                p.instance.on_close()
            except Exception:
                pass
        log("退出")
        self.root.destroy()


def main() -> None:
    root = tk.Tk()
    try:
        ttk.Style().theme_use("clam")
    except Exception:
        pass
    FloatingToolbox(root)
    root.mainloop()


if __name__ == "__main__":
    main()

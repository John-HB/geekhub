# -*- coding: utf-8 -*-
"""进程与内存优化插件。"""
from __future__ import annotations

import os
import sys
import time
import tkinter as tk
from tkinter import ttk
from typing import Dict, List, Set

HERE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if HERE_DIR not in sys.path:
    sys.path.insert(0, HERE_DIR)

from plugin_api import BasePlugin
from app import theme
from app.sysinfo import available_mb
from tools.process_optimizer import logic, winproc

MODE_COMPRESS = "compress"
MODE_TERMINATE = "terminate"
TARGET_NAMES = ["WorkBuddy.exe"]
EXTRA_NAMES = ["node.exe"]


def fmt_mb(v: float) -> str:
    return f"{v / 1024:.1f} GB" if v >= 1024 else f"{v:.0f} MB"


class ConfirmDialog(tk.Toplevel):
    def __init__(self, parent, targets, on_ok):
        super().__init__(parent)
        self.title("确认结束后台进程")
        self.attributes("-topmost", True)
        self.resizable(False, False)
        f = ttk.Frame(self, padding=14)
        f.pack(fill="both", expand=True)
        ttk.Label(f, text=f"即将结束 {len(targets)} 个后台进程",
                  font=("Microsoft YaHei UI", 11, "bold")).pack(anchor="w")
        ttk.Label(f, text=("警告：对应功能可能暂时不可用；主程序与界面会被保留。\n"
                           "若界面异常，重启 WorkBuddy 即可恢复。"),
                  foreground=theme.DANGER, wraplength=380,
                  justify="left").pack(anchor="w", pady=(6, 8))
        txt = tk.Text(f, height=8, width=54, font=("Consolas", 9), relief="solid", borderwidth=1)
        txt.pack(fill="both", expand=True)
        for it in targets:
            txt.insert("end", f"{it.name} PID {it.pid} {logic.display_kind(it)} "
                              f"{it.memory_mb:.1f} MB → {it.impact}\n")
        txt.configure(state="disabled")
        bar = ttk.Frame(f)
        bar.pack(fill="x", pady=(10, 0))
        cancel = ttk.Button(bar, text="取消", width=10, command=self.destroy)
        cancel.pack(side="right", padx=(6, 0))
        ttk.Button(bar, text="确认结束", width=10, command=self._ok).pack(side="right")
        self.bind("<Escape>", lambda e: self.destroy())
        self.update_idletasks()
        self.geometry(f"+{parent.winfo_rootx() + 30}+{parent.winfo_rooty() + 60}")
        self.grab_set()
        cancel.focus_set()

    def _ok(self):
        self.destroy()
        self._on_ok()

    def _on_ok(self):
        pass


class ProcessOptimizerPlugin(BasePlugin):
    plugin_id = "process_optimizer"
    name = "进程优化"
    icon = "⚡"
    description = "释放 WorkBuddy 后台进程占用的内存"

    def __init__(self, host):
        super().__init__(host)
        self.items: List = []
        self.checked: Dict[str, Set[int]] = {MODE_COMPRESS: set(), MODE_TERMINATE: set()}
        self.defaults: Dict[str, Set[int]] = {MODE_COMPRESS: set(), MODE_TERMINATE: set()}
        self.touched: Dict[str, bool] = {MODE_COMPRESS: False, MODE_TERMINATE: False}
        self.mode = MODE_COMPRESS
        self.rows: Dict[str, object] = {}
        self.var_select_all = tk.IntVar(value=0)

    # ---------------------------------------------------------- UI
    def build(self, parent: tk.Widget) -> tk.Widget:
        bg = "#151923"
        root = tk.Frame(parent, bg=bg)
        root.columnconfigure(0, weight=1)

        head = tk.Frame(root, bg=bg)
        head.pack(fill="x", padx=12, pady=(10, 4))
        self.lbl_summary = tk.Label(head, text="读取中…", bg=bg, fg="#E6EAF2",
                                    font=("Microsoft YaHei UI", 9), justify="left", anchor="w")
        self.lbl_summary.pack(fill="x")

        actions = tk.Frame(root, bg=bg)
        actions.pack(fill="x", padx=12, pady=(6, 4))
        tk.Button(actions, text="⚡ 轻量优化（不结束进程）", bg="#2F6BFF", fg="white",
                  bd=0, activebackground="#1F55E0", height=2,
                  font=("Microsoft YaHei UI", 10, "bold"),
                  command=self.on_compress).pack(side="left", fill="x", expand=True, padx=(0, 3))
        tk.Button(actions, text="结束后台进程", bg="#E5484D", fg="white",
                  bd=0, activebackground="#C93B40", height=2,
                  font=("Microsoft YaHei UI", 10, "bold"),
                  command=self.on_terminate).pack(side="left", fill="x", expand=True, padx=(3, 0))

        # 全选行
        sel = tk.Frame(root, bg=bg)
        sel.pack(fill="x", padx=12, pady=(4, 4))
        tk.Checkbutton(sel, text="全选 / 取消全选", variable=self.var_select_all,
                       command=self.toggle_all, bg=bg, fg="#B9C2D0", selectcolor="#2F6BFF",
                       activebackground=bg, activeforeground="white",
                       font=("Microsoft YaHei UI", 9)).pack(side="left")
        tk.Button(sel, text="仅低风险", bg="#252B3A", fg="#B9C2D0", bd=0,
                  font=("Microsoft YaHei UI", 8), command=self.select_low).pack(side="left", padx=6)
        tk.Button(sel, text="刷新", bg="#252B3A", fg="#B9C2D0", bd=0,
                  font=("Microsoft YaHei UI", 8), command=self.refresh).pack(side="left")
        self.lbl_mode = tk.Label(sel, text="", bg=bg, fg="#7C8DA8",
                                 font=("Microsoft YaHei UI", 8))
        self.lbl_mode.pack(side="right")

        table_box = tk.Frame(root, bg="#1E2431")
        table_box.pack(fill="both", expand=True, padx=12, pady=4)
        style = ttk.Style()
        style.theme_use("clam")
        style.configure("Dark.Treeview", background="#1E2431", fieldbackground="#1E2431",
                        foreground="#DDE3EC", rowheight=23, borderwidth=0,
                        font=("Microsoft YaHei UI", 9))
        style.configure("Dark.Treeview.Heading", background="#262E3E", foreground="#9FB0C9",
                        font=("Microsoft YaHei UI", 9, "bold"), relief="flat")
        style.map("Dark.Treeview", background=[("selected", "#2F6BFF")])

        cols = ("sel", "proc", "kind", "mem")
        self.tree = ttk.Treeview(table_box, columns=cols, show="headings", height=6,
                                 style="Dark.Treeview")
        for c, t, w in (("sel", "选", 34), ("proc", "进程 / PID", 150),
                        ("kind", "类型", 96), ("mem", "MB", 56)):
            self.tree.heading(c, text=t)
            self.tree.column(c, width=w, anchor="w")
        for tag, color in (("protect", "#667085"), ("high", "#FF6B6B"),
                           ("medium", "#FFA94D"), ("low", "#69DB7C")):
            self.tree.tag_configure(tag, foreground=color)
        sb = ttk.Scrollbar(table_box, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.tree.bind("<Button-1>", self.on_row_click)

        self.lbl_status = tk.Label(root, text="就绪", bg=bg, fg="#8C9AB0",
                                   font=("Microsoft YaHei UI", 8), anchor="w",
                                   wraplength=340, justify="left")
        self.lbl_status.pack(fill="x", padx=12, pady=(4, 10))
        return root

    # ---------------------------------------------------------- 数据
    def on_show(self):
        self.refresh()

    def refresh(self):
        try:
            _, self.items = winproc.collect_analysis(
                target_names=TARGET_NAMES, extra_names=EXTRA_NAMES, self_pid=os.getpid())
            self.defaults[MODE_TERMINATE] = {i.pid for i in self.items
                                             if i.is_operable and i.default_checked}
            self.defaults[MODE_COMPRESS] = {
                i.pid for i in self.items
                if i.is_operable and not i.is_protected and not i.is_unknown
                and i.default_checked_compress}
            for m in (MODE_COMPRESS, MODE_TERMINATE):
                if not self.touched[m]:
                    self.checked[m] = set(self.defaults[m])
                else:
                    alive = {i.pid for i in self.items if i.is_operable}
                    self.checked[m] &= alive
            self.render()
            self.lbl_status.configure(text=f"已刷新 {time.strftime('%H:%M:%S')}")
            self.log(f"刷新 {len(self.items)} 个进程")
        except Exception as exc:
            self.lbl_status.configure(text=f"刷新失败：{exc}")

    def render(self):
        self.tree.delete(*self.tree.get_children())
        self.rows.clear()
        for it in self.items:
            if it.is_protected:
                glyph = "🔒"
            elif it.is_unknown:
                glyph = "–"
            else:
                glyph = "[x]" if it.pid in self.checked[self.mode] else "[ ]"
            tag = ("protect" if it.is_protected else
                   "high" if it.risk == logic.RISK_HIGH else
                   "medium" if it.risk == logic.RISK_MEDIUM else
                   "low" if it.risk == logic.RISK_LOW else "")
            rid = self.tree.insert("", "end", values=(
                glyph, f"{it.name}  {it.pid}", logic.display_kind(it), f"{it.memory_mb:.1f}"),
                tags=(tag,))
            self.rows[rid] = it
        total = sum(i.memory_mb for i in self.items if i.is_operable)
        n = len(self.checked[self.mode])
        mb = sum(i.memory_mb for i in self.items if i.pid in self.checked[self.mode])
        self.lbl_summary.configure(
            text=f"纳管 {len(self.items)} 个 · 合计 {fmt_mb(total)}\n"
                 f"系统可用 {fmt_mb(available_mb())}")
        self.lbl_mode.configure(text=f"已选 {n} 项 · {fmt_mb(mb)}")
        self.lbl_status.configure(text=("当前适用于：轻量优化（不结束进程）" if self.mode == MODE_COMPRESS
                                        else "当前适用于：结束后台进程（谨慎）"))
        # 全选状态
        operable = [i for i in self.items if i.is_operable and not i.is_protected and not i.is_unknown]
        self.var_select_all.set(1 if operable and all(i.pid in self.checked[self.mode] for i in operable) else 0)

    def selectable(self) -> List:
        return [i for i in self.items
                if i.is_operable and not i.is_protected and not i.is_unknown]

    def on_row_click(self, event):
        row = self.tree.identify_row(event.y)
        it = self.rows.get(row)
        if it is None:
            return
        if it.is_protected:
            self.lbl_status.configure(text=f"PID {it.pid} 受保护，不能操作")
            return "break"
        if it.is_unknown:
            self.lbl_status.configure(text=f"PID {it.pid} 未识别，禁止操作")
            return "break"
        chosen = self.checked[self.mode]
        if it.pid in chosen:
            chosen.discard(it.pid)
        else:
            chosen.add(it.pid)
        self.touched[self.mode] = True
        self.render()
        return "break"

    def toggle_all(self):
        chosen = self.checked[self.mode]
        if self.var_select_all.get():
            chosen.update(i.pid for i in self.selectable())
        else:
            chosen.clear()
        self.touched[self.mode] = True
        self.render()

    def select_low(self):
        self.checked[self.mode] = {i.pid for i in self.selectable() if i.risk == logic.RISK_LOW}
        self.touched[self.mode] = True
        self.render()

    # ---------------------------------------------------------- 操作
    def on_compress(self):
        self.mode = MODE_COMPRESS
        targets = [i for i in self.selectable() if i.pid in self.checked[MODE_COMPRESS]]
        if not targets:
            self.lbl_status.configure(text="没有勾选可压缩的进程")
            return
        before = available_mb()
        ok = 0
        fails = []
        for it in targets:
            good, msg = winproc.compress_working_set(it.pid)
            if good:
                ok += 1
            else:
                fails.append(f"{it.name}({it.pid}) {msg}")
        gain = available_mb() - before
        self.lbl_status.configure(
            text=f"已压缩 {ok} 个进程，可用内存 {gain:+.0f} MB（不结束进程，会再次占用）"
                 + (f"；失败 {fails[0]}" if fails else ""))
        self.log(f"压缩 {ok} 个，{gain:.1f} MB")

    def on_terminate(self):
        self.mode = MODE_TERMINATE
        targets = [i for i in self.selectable() if i.pid in self.checked[MODE_TERMINATE]]
        if not targets:
            self.lbl_status.configure(text="没有勾选可结束的进程")
            return
        before = available_mb()

        def confirm():
            ok = 0
            fails = []
            for it in targets:
                good, msg = winproc.terminate_process(it.pid, it.exe_path, it.create_time)
                if good:
                    ok += 1
                    self.log(f"结束 PID {it.pid} {it.name}")
                else:
                    fails.append(f"{it.name}({it.pid}) {msg}")
            gain = available_mb() - before
            self.lbl_status.configure(
                text=f"已结束 {ok} 个，可用内存 {gain:+.0f} MB"
                     + (f"；失败 {fails[0]}" if fails else "")
                     + "。界面异常请重启 WorkBuddy。")
            self.host.root.after(5000, self.refresh)

        dlg = ConfirmDialog(self.host.root, targets, confirm)
        dlg._on_ok = confirm

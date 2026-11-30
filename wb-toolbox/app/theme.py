"""全局主题常量与 ttk 样式（浅色 / 图吧工具箱风格）。

本模块只负责「长什么样」，不含任何业务逻辑，也不持有窗口引用。
"""

from __future__ import annotations

import tkinter as tk
from tkinter import font as tkfont
from tkinter import ttk

# ---------------------------------------------------------------- 文字
APP_TITLE = "极客工具箱 · GeekToolbox v0.1"
APP_SUBTITLE = "Windows 实用工具集合"
FONT_FAMILY = "Microsoft YaHei UI"
FONT_BODY = 10
FONT_SMALL = 9
FONT_TITLE = 12

# ---------------------------------------------------------------- 颜色
BG = "#F4F6FA"            # 窗口背景
CARD = "#FFFFFF"          # 卡片背景
PRIMARY = "#2F6BFF"       # 主色
PRIMARY_HOVER = "#1F55E0"
PRIMARY_SOFT = "#EAF0FF"
DANGER = "#E5484D"        # 危险色
DANGER_HOVER = "#C93B40"
DANGER_SOFT = "#FDECEC"
TEXT = "#1B1F26"          # 正文
MUTED = "#6B7280"         # 次要文字
BORDER = "#E5E8EF"        # 边框
ZEBRA = "#F9FAFE"         # 斑马纹（偶数行）
HOVER = "#F2F5FD"
OK = "#2FA36B"
WARN = "#E8892B"
LOW = "#7C8F7F"           # 低风险：灰绿
DISABLED = "#B9BEC9"
NAV_ACTIVE_BG = "#EEF3FF"
HEADER_BG = "#F0F3F9"

# 风险等级 -> 文字颜色
RISK_COLORS = {
    "保护": MUTED,
    "高": DANGER,
    "中": WARN,
    "低": LOW,
}

# ---------------------------------------------------------------- 尺寸
WIN_WIDTH = 1080
WIN_HEIGHT = 680
WIN_MIN_WIDTH = 900
WIN_MIN_HEIGHT = 560
NAV_WIDTH = 200
TOPBAR_HEIGHT = 64
STATUSBAR_HEIGHT = 30
TABLE_ROW_HEIGHT = 28


def apply(root: tk.Misc) -> ttk.Style:
    """应用主题：命名字体 + ttk 样式，返回 Style 对象。

    Args:
        root: 任意 Tk 根窗口（用于创建 Style）。

    Returns:
        已配置好的 ``ttk.Style`` 实例。
    """
    style = ttk.Style(root)
    try:
        # clam 主题对自定义配色（Treeview 行背景/前景）支持最稳定
        style.theme_use("clam")
    except tk.TclError:
        pass

    for name, size, weight in (
        ("TkDefaultFont", FONT_BODY, "normal"),
        ("TkTextFont", FONT_BODY, "normal"),
        ("TkMenuFont", FONT_BODY, "normal"),
        ("TkHeadingFont", FONT_BODY, "bold"),
    ):
        try:
            named = tkfont.nametofont(name)
            named.configure(family=FONT_FAMILY, size=size, weight=weight)
        except tk.TclError:
            continue

    style.configure(
        "Treeview",
        background=CARD,
        fieldbackground=CARD,
        foreground=TEXT,
        rowheight=TABLE_ROW_HEIGHT,
        borderwidth=0,
        font=(FONT_FAMILY, FONT_BODY),
    )
    style.map(
        "Treeview",
        background=[("selected", PRIMARY_SOFT)],
        foreground=[("selected", TEXT)],
    )
    style.configure(
        "Treeview.Heading",
        background=HEADER_BG,
        foreground=MUTED,
        relief="flat",
        borderwidth=0,
        font=(FONT_FAMILY, FONT_SMALL, "bold"),
        padding=(6, 7),
    )
    style.map("Treeview.Heading", background=[("active", "#E8EDF7")])

    style.configure(
        "Mem.Horizontal.TProgressbar",
        troughcolor=BORDER,
        background=PRIMARY,
        borderwidth=0,
        thickness=8,
    )
    style.configure(
        "Vertical.TScrollbar",
        background="#D8DEEA",
        troughcolor=CARD,
        bordercolor=CARD,
        arrowcolor=MUTED,
        borderwidth=0,
        width=10,
    )
    style.map("Vertical.TScrollbar", background=[("active", "#C3CBDB")])
    return style

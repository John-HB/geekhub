"""可复用控件：圆角卡片、按钮、风险徽章、指标卡。

全部基于 tkinter 标准控件手工绘制，不依赖第三方库。
"""

from __future__ import annotations

import math
import tkinter as tk
from typing import Callable, Optional

from . import theme


def parent_bg(widget: tk.Misc) -> str:
    """安全获取父控件背景色（某些控件不支持 cget('bg')）。"""
    try:
        return str(widget.cget("bg"))
    except Exception:  # noqa: BLE001 - tkinter 控件类型不可控
        return theme.BG


def mix(color: str, base: str = "#FFFFFF", ratio: float = 0.88) -> str:
    """把 ``color`` 与 ``base`` 按比例混合，得到淡色底（ratio 越大越接近 base）。"""
    try:
        c = color.lstrip("#")
        b = base.lstrip("#")
        out = []
        for i in (0, 2, 4):
            cv = int(c[i:i + 2], 16)
            bv = int(b[i:i + 2], 16)
            out.append(f"{int(round(cv * (1 - ratio) + bv * ratio)):02X}")
        return "#" + "".join(out)
    except (ValueError, IndexError):
        return base


def rounded_points(x1: float, y1: float, x2: float, y2: float, radius: float,
                   steps: int = 8) -> list[float]:
    """生成圆角矩形多边形顶点（配合 ``smooth=True`` 使用）。"""
    r = max(0.0, min(radius, (x2 - x1) / 2.0, (y2 - y1) / 2.0))
    points: list[float] = []
    corners = (
        (x1 + r, y1 + r, 180.0),  # 左上
        (x2 - r, y1 + r, 270.0),  # 右上
        (x2 - r, y2 - r, 0.0),    # 右下
        (x1 + r, y2 - r, 90.0),   # 左下
    )
    for cx, cy, start in corners:
        for i in range(steps + 1):
            angle = math.radians(start + 90.0 * i / steps)
            points.extend((cx + r * math.cos(angle), cy + r * math.sin(angle)))
    return points


class Card(tk.Canvas):
    """圆角卡片容器：背景由 Canvas 绘制，内容放在 ``self.body``（一个 Frame）里。"""

    def __init__(
        self,
        master: tk.Misc,
        *,
        radius: int = 12,
        fill: str = theme.CARD,
        border: str = theme.BORDER,
        padding: int = 14,
        width: int = 10,
        height: int = 10,
        **kwargs,
    ) -> None:
        background = kwargs.pop("bg", None) or parent_bg(master)
        super().__init__(master, bg=background, highlightthickness=0, bd=0,
                         width=width, height=height, **kwargs)
        self._radius = radius
        self._fill = fill
        self._border = border
        self._padding = padding
        self._shape = self.create_polygon(
            0, 0, 1, 0, 1, 1, 0, 1,
            fill=fill, outline=border, width=1, smooth=True, splinesteps=12,
        )
        self.body = tk.Frame(self, bg=fill)
        self._window = self.create_window(padding, padding, anchor="nw", window=self.body)
        self.bind("<Configure>", self._on_configure)

    def _on_configure(self, _event: Optional[tk.Event] = None) -> None:
        width = self.winfo_width()
        height = self.winfo_height()
        if width <= 2 or height <= 2:
            return
        self.coords(self._shape, *rounded_points(1, 1, width - 1, height - 1, self._radius))
        self.itemconfigure(
            self._window,
            width=max(1, width - 2 * self._padding),
            height=max(1, height - 2 * self._padding),
        )


class MetricCard(Card):
    """指标卡：小标题 + 大号数值 + 单位。"""

    def __init__(
        self,
        master: tk.Misc,
        title: str,
        value: str = "--",
        unit: str = "",
        accent: str = theme.PRIMARY,
        **kwargs,
    ) -> None:
        kwargs.setdefault("height", 92)
        super().__init__(master, padding=14, **kwargs)
        self.body.grid_columnconfigure(0, weight=1)
        self._title = tk.Label(
            self.body, text=title, bg=theme.CARD, fg=theme.MUTED,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), anchor="w",
        )
        self._title.grid(row=0, column=0, sticky="w")
        line = tk.Frame(self.body, bg=theme.CARD)
        line.grid(row=1, column=0, sticky="w", pady=(6, 0))
        self._value = tk.Label(
            line, text=value, bg=theme.CARD, fg=accent,
            font=(theme.FONT_FAMILY, 18, "bold"), anchor="w",
        )
        self._value.pack(side="left")
        self._unit = tk.Label(
            line, text=unit, bg=theme.CARD, fg=theme.MUTED,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), anchor="w",
        )
        self._unit.pack(side="left", padx=(4, 0), pady=(6, 0))

    def set(self, value: str, unit: Optional[str] = None, accent: Optional[str] = None) -> None:
        """更新数值/单位/强调色。"""
        self._value.configure(text=value)
        if unit is not None:
            self._unit.configure(text=unit)
        if accent is not None:
            self._value.configure(fg=accent)


class FlatButton(tk.Button):
    """扁平按钮，支持 primary / danger / ghost / soft 四种外观。"""

    _SCHEMES = {
        "primary": {"bg": theme.PRIMARY, "fg": "#FFFFFF", "hover": theme.PRIMARY_HOVER},
        "danger": {"bg": theme.DANGER, "fg": "#FFFFFF", "hover": theme.DANGER_HOVER},
        "ghost": {"bg": theme.CARD, "fg": theme.TEXT, "hover": theme.HOVER},
        "soft": {"bg": theme.PRIMARY_SOFT, "fg": theme.PRIMARY, "hover": "#DCE6FF"},
    }

    def __init__(
        self,
        master: tk.Misc,
        text: str,
        command: Optional[Callable[[], None]] = None,
        kind: str = "primary",
        **kwargs,
    ) -> None:
        scheme = self._SCHEMES.get(kind, self._SCHEMES["primary"])
        self._normal = scheme["bg"]
        self._hover = scheme["hover"]
        super().__init__(
            master,
            text=text,
            command=command,
            bg=scheme["bg"],
            fg=scheme["fg"],
            activebackground=scheme["hover"],
            activeforeground=scheme["fg"],
            disabledforeground=theme.DISABLED,
            relief="flat",
            bd=0,
            highlightthickness=1,
            highlightbackground=scheme["bg"],
            highlightcolor=scheme["bg"],
            font=(theme.FONT_FAMILY, theme.FONT_BODY),
            cursor="hand2",
            padx=int(kwargs.pop("padx", 14)),
            pady=int(kwargs.pop("pady", 6)),
            **kwargs,
        )
        self.bind("<Enter>", self._on_enter)
        self.bind("<Leave>", self._on_leave)

    def _on_enter(self, _event: Optional[tk.Event] = None) -> None:
        if str(self["state"]) != "disabled":
            self.configure(bg=self._hover)

    def _on_leave(self, _event: Optional[tk.Event] = None) -> None:
        if str(self["state"]) != "disabled":
            self.configure(bg=self._normal)

    def set_enabled(self, enabled: bool) -> None:
        """启用/禁用按钮（禁用态光标与配色同步降级）。"""
        self.configure(state="normal" if enabled else "disabled",
                       cursor="hand2" if enabled else "arrow",
                       bg=self._normal if enabled else theme.BORDER)


class RiskBadge(tk.Label):
    """风险徽章：淡色底 + 对应风险色文字。"""

    def __init__(self, master: tk.Misc, risk: str = "低", **kwargs) -> None:
        super().__init__(master, bd=0, padx=8, pady=2,
                         font=(theme.FONT_FAMILY, theme.FONT_SMALL, "bold"), **kwargs)
        self.set_risk(risk)

    def set_risk(self, risk: str) -> None:
        """设置风险等级并同步颜色。"""
        color = theme.RISK_COLORS.get(risk, theme.MUTED)
        self.configure(text=risk, fg=color, bg=mix(color))

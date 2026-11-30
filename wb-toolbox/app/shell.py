"""主窗口外壳：顶栏 + 左侧工具导航 + 右侧内容区 + 状态栏。

职责边界：
- 只负责「框架」与「切换工具」，不认识任何具体工具的业务；
- 具体工具通过 ``app.toolbox.load_tools()`` 动态发现，按 ``ToolSpec.group`` 分组展示；
- 规划中的工具灰显，点击只弹提示，不伪装成可用。
"""

from __future__ import annotations

import logging
import tkinter as tk
from pathlib import Path
from tkinter import font as tkfont
from tkinter import messagebox, ttk
from typing import Dict, List, Optional, Sequence

from . import sysinfo, theme, toolbox
from .widgets import FlatButton

LOGGER = logging.getLogger(__name__)

#: 顶栏时钟（内存条）默认刷新间隔（毫秒），可由配置 ``process_optimizer.ui_clock_ms`` 覆盖
MEMORY_TICK_MS = 2000


class NavItem(tk.Frame):
    """左侧导航项：选中时高亮左侧竖条 + 主色文字。"""

    def __init__(self, master: tk.Misc, spec: toolbox.ToolSpec,
                 command) -> None:  # noqa: ANN001
        super().__init__(master, bg=theme.CARD)
        self.spec = spec
        self._command = command
        self._active = False

        self._bar = tk.Frame(self, bg=theme.CARD, width=3)
        self._bar.pack(side="left", fill="y")
        self._label = tk.Label(
            self,
            text=f"{spec.icon}  {spec.name}",
            bg=theme.CARD,
            fg=theme.TEXT if spec.available else theme.DISABLED,
            font=(theme.FONT_FAMILY, theme.FONT_BODY),
            anchor="w",
        )
        self._label.pack(side="left", fill="x", expand=True, padx=(13, 8), pady=9)

        widgets: List[tk.Misc] = [self, self._label, self._bar]
        if not spec.available:
            badge = tk.Label(
                self, text="规划中", bg=theme.CARD, fg=theme.DISABLED,
                font=(theme.FONT_FAMILY, 8),
            )
            badge.pack(side="right", padx=(0, 12))
            widgets.append(badge)

        for widget in widgets:
            widget.bind("<Button-1>", self._on_click)
            if spec.available:
                widget.bind("<Enter>", self._on_enter)
                widget.bind("<Leave>", self._on_leave)
                try:
                    widget.configure(cursor="hand2")
                except tk.TclError:
                    continue

    def _on_click(self, _event: Optional[tk.Event] = None) -> str:
        self._command(self.spec)
        return "break"

    def _on_enter(self, _event: Optional[tk.Event] = None) -> None:
        if not self._active:
            for widget in (self, self._label, self._bar):
                widget.configure(bg=theme.HOVER)

    def _on_leave(self, _event: Optional[tk.Event] = None) -> None:
        if not self._active:
            for widget in (self, self._label, self._bar):
                widget.configure(bg=theme.CARD)

    def set_active(self, active: bool) -> None:
        """切换选中态外观。"""
        self._active = active
        background = theme.NAV_ACTIVE_BG if active else theme.CARD
        for widget in (self, self._label, self._bar):
            widget.configure(bg=background)
        self._bar.configure(bg=theme.PRIMARY if active else background)
        if self.spec.available:
            self._label.configure(
                fg=theme.PRIMARY if active else theme.TEXT,
                font=(theme.FONT_FAMILY, theme.FONT_BODY, "bold" if active else "normal"),
            )


class MainWindow(tk.Tk):
    """工具箱主窗口。"""

    def __init__(self, config_path: Path) -> None:
        super().__init__()
        self.settings = toolbox.Settings(config_path)
        self._tools: List[toolbox.ToolSpec] = toolbox.load_tools()
        self._nav_items: Dict[str, NavItem] = {}
        self._current_tool: Optional[toolbox.ToolSpec] = None
        self._tool_frame: Optional[tk.Widget] = None
        self._alive = True
        self._tick_ms = self._resolve_tick_ms()
        self._tick_after_id: Optional[str] = None

        self.title(theme.APP_TITLE)
        self.configure(bg=theme.BG)
        self._apply_geometry()
        theme.apply(self)

        self._build()
        self._select_first_available()
        self._tick_memory()
        self.protocol("WM_DELETE_WINDOW", self._on_close)

    # ------------------------------------------------------------ 窗口尺寸
    def _resolve_tick_ms(self) -> int:
        """读取顶栏时钟间隔（``process_optimizer.ui_clock_ms``）。

        缺键 / 非法值时回退默认值，绝不因配置缺失而崩溃。
        """
        raw = self.settings.get("process_optimizer.ui_clock_ms", MEMORY_TICK_MS)
        try:
            value = int(raw)
        except (TypeError, ValueError):
            LOGGER.warning("ui_clock_ms 配置非法（%r），使用默认 %d ms", raw, MEMORY_TICK_MS)
            return MEMORY_TICK_MS
        if value < 200 or value > 60_000:
            LOGGER.warning("ui_clock_ms 超出合理范围（%d），已夹紧到 200~60000", value)
            value = max(200, min(60_000, value))
        return value

    def _apply_geometry(self) -> None:
        """按配置尺寸居中显示（并设置最小尺寸）。"""
        width = int(self.settings.get("window.width", theme.WIN_WIDTH))
        height = int(self.settings.get("window.height", theme.WIN_HEIGHT))
        min_width = int(self.settings.get("window.min_width", theme.WIN_MIN_WIDTH))
        min_height = int(self.settings.get("window.min_height", theme.WIN_MIN_HEIGHT))
        self.minsize(min_width, min_height)
        screen_w = self.winfo_screenwidth()
        screen_h = self.winfo_screenheight()
        x = max(0, (screen_w - width) // 2)
        y = max(0, (screen_h - height) // 3)
        self.geometry(f"{width}x{height}+{x}+{y}")

    # ------------------------------------------------------------ 布局
    def _build(self) -> None:
        self.grid_rowconfigure(1, weight=1)
        self.grid_columnconfigure(0, weight=1)
        self._build_topbar()
        self._build_body()
        self._build_statusbar()

    def _build_topbar(self) -> None:
        bar = tk.Frame(self, bg=theme.CARD, height=theme.TOPBAR_HEIGHT)
        bar.grid(row=0, column=0, sticky="ew")
        bar.grid_propagate(False)

        left = tk.Frame(bar, bg=theme.CARD)
        left.pack(side="left", padx=20, pady=10)
        tk.Label(
            left, text="极客工具箱", bg=theme.CARD, fg=theme.TEXT,
            font=(theme.FONT_FAMILY, 16, "bold"), anchor="w",
        ).pack(anchor="w")
        tk.Label(
            left, text=theme.APP_SUBTITLE, bg=theme.CARD, fg=theme.MUTED,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), anchor="w",
        ).pack(anchor="w")

        right = tk.Frame(bar, bg=theme.CARD)
        right.pack(side="right", padx=20)
        self._mem_label = tk.Label(
            right, text="内存 --%", bg=theme.CARD, fg=theme.TEXT,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL, "bold"), anchor="e",
        )
        self._mem_label.pack(side="left", padx=(0, 10))
        self._mem_bar = ttk.Progressbar(
            right, style="Mem.Horizontal.TProgressbar",
            length=150, maximum=100.0, mode="determinate", value=0,
        )
        self._mem_bar.pack(side="left", pady=(2, 0))
        self._mem_detail = tk.Label(
            right, text="", bg=theme.CARD, fg=theme.MUTED,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL),
        )
        self._mem_detail.pack(side="left", padx=(10, 12))
        self._btn_refresh = FlatButton(right, "刷新", self._on_refresh_click, "ghost", padx=12, pady=3)
        self._btn_refresh.pack(side="left")

        tk.Frame(bar, bg=theme.BORDER, height=1).pack(side="bottom", fill="x")

    def _build_body(self) -> None:
        body = tk.Frame(self, bg=theme.BG)
        body.grid(row=1, column=0, sticky="nsew")
        body.grid_rowconfigure(0, weight=1)
        body.grid_columnconfigure(2, weight=1)

        nav = tk.Frame(body, bg=theme.CARD, width=theme.NAV_WIDTH)
        nav.grid(row=0, column=0, sticky="ns")
        nav.grid_propagate(False)

        nav_container = tk.Frame(nav, bg=theme.CARD)
        nav_container.pack(fill="both", expand=True, pady=(10, 0))
        for group in toolbox.NAV_GROUPS:
            group_tools = [spec for spec in self._tools if spec.group == group]
            if not group_tools:
                continue
            tk.Label(
                nav_container, text=group, bg=theme.CARD, fg=theme.MUTED,
                font=(theme.FONT_FAMILY, theme.FONT_SMALL, "bold"), anchor="w",
            ).pack(fill="x", padx=18, pady=(12, 4))
            for spec in group_tools:
                item = NavItem(nav_container, spec, self._on_nav_click)
                item.pack(fill="x")
                self._nav_items[spec.tool_id] = item

        tk.Frame(body, bg=theme.BORDER, width=1).grid(row=0, column=1, sticky="ns")

        self._content = tk.Frame(body, bg=theme.BG)
        self._content.grid(row=0, column=2, sticky="nsew")
        self._content.pack_propagate(False)
        self._content_inner = tk.Frame(self._content, bg=theme.BG)
        self._content_inner.pack(fill="both", expand=True, padx=16, pady=14)

    def _build_statusbar(self) -> None:
        bar = tk.Frame(self, bg=theme.CARD, height=theme.STATUSBAR_HEIGHT)
        bar.grid(row=2, column=0, sticky="ew")
        bar.grid_propagate(False)
        self._statusbar = bar
        tk.Frame(bar, bg=theme.BORDER, height=1).pack(side="top", fill="x")
        self._status_var = tk.StringVar(master=self, value="就绪")
        self._updated_var = tk.StringVar(master=self, value="上次刷新：--")
        self._note_var = tk.StringVar(master=self, value="")
        self._note_candidates: List[str] = []

        # 右对齐区域先占位（刷新时间最右，其次是常驻附注），避免被左侧长文案挤掉
        self._updated_label = tk.Label(
            bar, textvariable=self._updated_var, bg=theme.CARD, fg=theme.MUTED,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), anchor="e",
        )
        self._updated_label.pack(side="right", padx=16, pady=(4, 0))
        self._note_label = tk.Label(
            bar, textvariable=self._note_var, bg=theme.CARD, fg=theme.MUTED,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), anchor="e",
        )
        self._note_label.pack(side="right", padx=(0, 12), pady=(4, 0))
        self._status_label = tk.Label(
            bar, textvariable=self._status_var, bg=theme.CARD, fg=theme.TEXT,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), anchor="w",
        )
        self._status_label.pack(side="left", fill="x", expand=True, padx=16, pady=(4, 0))
        bar.bind("<Configure>", self._on_statusbar_configure)

    def _on_statusbar_configure(self, _event: Optional[tk.Event] = None) -> None:
        """状态栏宽度变化时重新挑选附注文案的详略。"""
        self._refresh_note()

    def _note_available_width(self) -> int:
        """附注可用宽度 = 状态栏宽度 - 刷新时间 - 给左侧状态文案预留的空间。"""
        bar = getattr(self, "_statusbar", None)
        if bar is None:
            return 10 ** 6
        try:
            total = bar.winfo_width()
            updated = self._updated_label.winfo_reqwidth()
        except (tk.TclError, AttributeError):  # pragma: no cover
            return 10 ** 6
        if total <= 1:
            return 10 ** 6
        # 左侧状态文案至少保留 160px，避免附注把它挤没
        return max(0, total - updated - 160 - 40)

    def _refresh_note(self) -> None:
        """从候选文案里挑第一条放得下的（放不下就整段隐藏，绝不显示半截字）。"""
        candidates = getattr(self, "_note_candidates", None)
        note_var = getattr(self, "_note_var", None)
        if note_var is None:
            return
        if not candidates:
            try:
                note_var.set("")
            except tk.TclError:  # pragma: no cover
                pass
            return
        available = self._note_available_width()
        chosen = ""
        try:
            font = tkfont.Font(font=self._note_label.cget("font"))
            for candidate in candidates:
                if font.measure(candidate) + 8 <= available:
                    chosen = candidate
                    break
            note_var.set(chosen)
        except tk.TclError:      # pragma: no cover - 闭窗瞬间
            return

    # ------------------------------------------------------------ 导航
    def _select_first_available(self) -> None:
        for spec in self._tools:
            if spec.available:
                self._activate(spec)
                return
        tk.Label(
            self._content_inner, text="暂无可用的工具模块。", bg=theme.BG, fg=theme.MUTED,
            font=(theme.FONT_FAMILY, theme.FONT_BODY),
        ).pack(expand=True)

    def _on_nav_click(self, spec: toolbox.ToolSpec) -> None:
        if not spec.available:
            messagebox.showinfo(
                "提示", f"「{spec.name}」该工具规划中，敬请期待。", parent=self
            )
            return
        self._activate(spec)

    def _activate(self, spec: toolbox.ToolSpec) -> None:
        """切换到指定工具（重建内容区，工厂异常不影响外壳）。"""
        if self._current_tool is not None and self._current_tool.tool_id == spec.tool_id:
            return
        for tool_id, item in self._nav_items.items():
            item.set_active(tool_id == spec.tool_id)

        if self._tool_frame is not None:
            try:
                self._tool_frame.destroy()
            except tk.TclError:  # pragma: no cover
                pass
            self._tool_frame = None

        frame = tk.Frame(self._content_inner, bg=theme.BG)
        frame.pack(fill="both", expand=True)
        widget: Optional[tk.Widget] = None
        if spec.factory is not None:
            try:
                widget = spec.factory(frame, self)
            except Exception:  # noqa: BLE001 - 单个工具崩溃不能拖垮外壳
                LOGGER.exception("工具初始化失败：%s", spec.tool_id)
                widget = None
        if widget is None:
            tk.Label(
                frame,
                text=f"工具「{spec.name}」加载失败，详见 logs/app.log",
                bg=theme.BG, fg=theme.DANGER,
                font=(theme.FONT_FAMILY, theme.FONT_BODY),
            ).pack(pady=40)
        else:
            widget.pack(fill="both", expand=True)

        self._tool_frame = frame
        self._current_tool = spec
        self.set_status(f"{spec.name}：{spec.desc}")

    # ------------------------------------------------------------ 状态 / 顶栏
    def set_status(self, text: str) -> None:
        """更新状态栏左侧的操作结果文案。"""
        try:
            self._status_var.set(text)
        except tk.TclError:  # pragma: no cover
            pass

    def set_updated(self, text: str) -> None:
        """更新状态栏右侧的「上次刷新」文案。"""
        try:
            self._updated_var.set(text)
        except tk.TclError:  # pragma: no cover
            pass

    def set_note(self, text: str) -> None:
        """更新状态栏常驻附注（单条文案；超宽时自动隐藏）。"""
        self.set_note_candidates([text] if text else [])

    def set_note_candidates(self, candidates: Sequence[str]) -> None:
        """更新状态栏常驻附注的候选文案（从详尽到精简，自动挑放得下的一条）。

        放在状态栏而不是工具条，是为了在 125% / 150% DPI 下也不被裁切：
        状态栏一条横向空间远大于工具条剩余空间。
        """
        self._note_candidates = [text for text in candidates if text]
        self._refresh_note()

    def _on_refresh_click(self) -> None:
        """顶栏刷新：更新全局内存 + 转发给当前工具。"""
        self._update_memory()
        refresh = getattr(self._current_tool_frame_widget(), "refresh", None)
        if callable(refresh):
            try:
                refresh()
            except Exception:  # noqa: BLE001
                LOGGER.exception("工具刷新失败")
        else:
            self.set_status("已刷新系统内存信息。")

    def _current_tool_frame_widget(self) -> Optional[tk.Widget]:
        """返回当前工具界面的第一个子控件（即工具对象本身）。"""
        if self._tool_frame is None:
            return None
        children = self._tool_frame.winfo_children()
        return children[0] if children else None

    def _tick_memory(self) -> None:
        """定时刷新顶栏内存条（不阻塞 UI）。"""
        if not self._alive:
            return
        try:
            self._update_memory()
        except Exception:  # noqa: BLE001
            LOGGER.exception("内存刷新失败")
        finally:
            if self._alive:
                self._tick_after_id = self.after(self._tick_ms, self._tick_memory)

    def _update_memory(self) -> None:
        memory = sysinfo.memory_info()
        self._mem_label.configure(text=f"内存 {memory.percent:.0f}%")
        self._mem_bar.configure(value=memory.percent)
        self._mem_detail.configure(
            text=f"可用 {memory.avail_mb / 1024.0:.1f} / {memory.total_mb / 1024.0:.1f} GB"
        )

    # ------------------------------------------------------------ 收尾
    def _cancel_tick(self) -> None:
        """取消未执行的顶栏时钟回调（避免销毁后 Tk 报 invalid command name）。"""
        self._alive = False
        pending = getattr(self, "_tick_after_id", None)
        self._tick_after_id = None
        if pending is None:
            return
        try:
            self.after_cancel(pending)
        except tk.TclError:  # pragma: no cover
            pass

    def destroy(self) -> None:
        """销毁窗口前先停掉定时器（任何调用方直接 ``destroy()`` 也不会残留回调）。"""
        self._cancel_tick()
        super().destroy()

    def _on_close(self) -> None:
        """关闭窗口：停止定时器并退出。"""
        self._cancel_tick()
        LOGGER.info("主窗口关闭")
        try:
            self.destroy()
        except tk.TclError:  # pragma: no cover
            pass

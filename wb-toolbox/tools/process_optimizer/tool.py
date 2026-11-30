"""「进程与内存」工具的界面与交互。

只做三件事：
1. 展示 WorkBuddy 相关进程（主进程 / 界面进程强制保护）；
2. 提供「压缩工作集」（不结束进程）与「结束后台进程（保留应用）」两种方案；
3. 所有写操作前二次确认、写日志、执行前做 PID 复用校验。

**两套独立选择集**：方案 A（压缩）与方案 B（结束）各自维护一份勾选集合，
互不干扰；工具条上的「当前选择适用于：…」标签会明确提示当前集合属于哪个按钮。
切换模式时按该模式自己的默认集重置勾选，避免「为压缩全选，然后误点结束」。

本模块不直接调用任何 Win32 API，全部经 ``winproc``；分类逻辑全部在 ``logic``。
"""

from __future__ import annotations

import logging
import os
import time
import tkinter as tk
from tkinter import font as tkfont
from tkinter import messagebox, ttk
from typing import Dict, List, Optional, Sequence, Tuple

from app import sysinfo, theme
from app.toolbox import ToolSpec
from app.widgets import Card, FlatButton, MetricCard

from . import logic, winproc
from .logic import BIG_RENDERER_MB, display_kind  # 展示名与阈值统一由 logic 提供
from .model import AnalyzedProc

LOGGER = logging.getLogger(__name__)

#: 表格列定义： (列 id, 标题, 宽度, 对齐)
COLUMN_SPECS: Tuple[Tuple[str, str, int, str], ...] = (
    ("check", "☑", 40, "center"),
    ("proc", "进程名 / PID", 196, "w"),
    ("kind", "类型", 124, "w"),
    ("risk", "风险", 62, "center"),
    ("mem", "内存(MB)", 86, "e"),
    ("impact", "影响说明", 250, "w"),
)

#: 风险 -> tag 后缀
_RISK_TAG = {"保护": "prot", "高": "high", "中": "mid", "低": "low", "不可操作": "off"}

CHECKED_GLYPH = "☑"
UNCHECKED_GLYPH = "☐"
LOCKED_GLYPH = "🔒"
#: 未识别类型：勾选列用短横线表示「不可操作」，与「可勾选但未勾」区分开
UNSUPPORTED_GLYPH = "–"

#: 操作模式（两套独立选择集）
MODE_COMPRESS = "compress"
MODE_TERMINATE = "terminate"
#: 模式 -> 完整名称（用于提示）
MODE_LABELS = {
    MODE_COMPRESS: "轻量优化（不结束进程）",
    MODE_TERMINATE: "结束后台进程",
}
#: 模式 -> 短名称（窄窗口下退化显示用）
MODE_SHORT_LABELS = {
    MODE_COMPRESS: "轻量优化",
    MODE_TERMINATE: "结束后台",
}
#: 模式 -> 提示文字颜色（颜色提示不占宽度）
MODE_COLORS = {
    MODE_COMPRESS: theme.PRIMARY,
    MODE_TERMINATE: theme.DANGER,
}

#: 大类渲染进程（内存 >= ``logic.BIG_RENDERER_MB``）在表格/弹窗里显示为「渲染进程(界面)」
BIG_RENDERER_ALERT = "注意：包含占用较大的界面渲染进程，结束后主界面会重新加载。"
BIG_RENDERER_ALERT_MULTI = (
    "注意：包含 {count} 个占用较大的界面渲染进程（最大 PID {pid} 占 {mb:.0f} MB），"
    "结束后主界面会重新加载。"
)

RED_WARNING = (
    "结束这些进程可能导致对应功能暂时不可用；主程序与界面会被保留。"
    "若出现界面异常，请重启 WorkBuddy。"
)


def _format_delta(delta_mb: float) -> str:
    """内存差值格式化：正数带 + 号。"""
    return f"+{delta_mb:.0f} MB" if delta_mb >= 0 else f"{delta_mb:.0f} MB"


def _format_size(mb: float) -> str:
    """内存容量格式化：>= 1024 MB 时用 GB，便于一眼看出量级（如 ``约 1.7GB``）。"""
    if mb >= 1024.0:
        return f"约 {mb / 1024.0:.1f}GB"
    return f"约 {mb:.0f}MB"


def _format_size_compact(mb: float) -> str:
    """紧凑容量格式（窄窗口用）：``1.1G`` / ``57M``。"""
    if mb >= 1024.0:
        return f"{mb / 1024.0:.1f}G"
    return f"{mb:.0f}M"


class ConfirmTerminateDialog(tk.Toplevel):
    """结束进程前的模态二次确认框（默认焦点在「取消」）。"""

    def __init__(self, master: tk.Misc, targets: Sequence[AnalyzedProc]) -> None:
        super().__init__(master)
        self.result = False
        self.title("确认结束后台进程")
        self.configure(bg=theme.CARD)
        self.resizable(False, False)
        self.transient(master.winfo_toplevel())

        header = tk.Label(
            self, text=f"即将结束以下 {len(targets)} 个后台进程",
            bg=theme.CARD, fg=theme.TEXT, font=(theme.FONT_FAMILY, theme.FONT_TITLE, "bold"),
            anchor="w",
        )
        header.pack(fill="x", padx=20, pady=(18, 6))

        warning = tk.Label(
            self, text=RED_WARNING, bg=theme.CARD, fg=theme.DANGER,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), justify="left",
            wraplength=560, anchor="w",
        )
        warning.pack(fill="x", padx=20, pady=(0, 10))

        big_renderers = [
            item for item in targets
            if item.kind == logic.KIND_RENDERER and item.memory_mb >= BIG_RENDERER_MB
        ]
        if big_renderers:
            # 占用较大的界面渲染进程：单独一行加粗红字，避免用户为了省内存误勾
            if len(big_renderers) == 1:
                alert_text = (
                    f"{BIG_RENDERER_ALERT}（{big_renderers[0].name} / PID "
                    f"{big_renderers[0].pid} 占 {big_renderers[0].memory_mb:.0f} MB）"
                )
            else:
                biggest = max(big_renderers, key=lambda item: item.memory_mb)
                alert_text = BIG_RENDERER_ALERT_MULTI.format(
                    count=len(big_renderers), pid=biggest.pid, mb=biggest.memory_mb
                )
            alert = tk.Label(
                self,
                text=alert_text,
                bg=theme.CARD, fg=theme.DANGER,
                font=(theme.FONT_FAMILY, theme.FONT_SMALL, "bold"),
                justify="left", wraplength=560, anchor="w",
            )
            alert.pack(fill="x", padx=20, pady=(0, 10))

        text_frame = tk.Frame(self, bg=theme.BORDER, padx=1, pady=1)
        text_frame.pack(fill="both", expand=True, padx=20)
        listbox = tk.Text(
            text_frame, height=min(14, max(4, len(targets) + 1)), width=70,
            bg=theme.CARD, fg=theme.TEXT, relief="flat", bd=0,
            font=(theme.FONT_FAMILY, theme.FONT_SMALL), wrap="word", padx=10, pady=8,
            cursor="arrow",
        )
        scrollbar = ttk.Scrollbar(text_frame, orient="vertical", command=listbox.yview)
        listbox.configure(yscrollcommand=scrollbar.set)
        listbox.pack(side="left", fill="both", expand=True)
        scrollbar.pack(side="right", fill="y")
        for item in targets:
            listbox.insert(
                "end",
                f"• {item.name}　PID {item.pid}　{display_kind(item)}　{item.memory_mb:.0f} MB\n"
                f"    {item.impact}\n",
            )
        listbox.configure(state="disabled")

        buttons = tk.Frame(self, bg=theme.CARD)
        buttons.pack(fill="x", padx=20, pady=18)
        self._cancel_button = FlatButton(buttons, "取消", self._on_cancel, "ghost", padx=20)
        self._cancel_button.pack(side="right")
        self._ok_button = FlatButton(buttons, "确认结束", self._on_confirm, "danger", padx=20)
        self._ok_button.pack(side="right", padx=(0, 10))

        self.bind("<Escape>", lambda _event: self._on_cancel())
        self._center_over(master)
        self.grab_set()
        self._cancel_button.focus_set()

    def _center_over(self, master: tk.Misc) -> None:
        """相对父窗口居中。"""
        self.update_idletasks()
        width = self.winfo_width()
        height = self.winfo_height()
        try:
            parent = master.winfo_toplevel()
            x = parent.winfo_rootx() + max(0, (parent.winfo_width() - width) // 2)
            y = parent.winfo_rooty() + max(0, (parent.winfo_height() - height) // 3)
        except tk.TclError:
            x = y = 200
        self.geometry(f"{width}x{height}+{max(0, x)}+{max(0, y)}")

    def _on_cancel(self) -> None:
        self.result = False
        self.destroy()

    def _on_confirm(self) -> None:
        self.result = True
        self.destroy()

    @classmethod
    def ask(cls, master: tk.Misc, targets: Sequence[AnalyzedProc]) -> bool:
        """弹出确认框并阻塞等待用户选择。"""
        dialog = cls(master, targets)
        dialog.wait_window()
        return dialog.result


class ProcessOptimizerTool(tk.Frame):
    """「进程与内存」工具主界面。"""

    def __init__(self, master: tk.Misc, shell) -> None:  # noqa: ANN001 - 避免循环导入
        super().__init__(master, bg=theme.BG)
        self.shell = shell
        self.settings = shell.settings
        self._analyzed: List[AnalyzedProc] = []
        self._visible: List[AnalyzedProc] = []
        # 两套独立选择集：compress（方案 A） / terminate（方案 B）
        self._mode: str = MODE_COMPRESS
        self._checked_sets: Dict[str, set[int]] = {MODE_COMPRESS: set(), MODE_TERMINATE: set()}
        self._touched_modes: Dict[str, bool] = {MODE_COMPRESS: False, MODE_TERMINATE: False}
        #: 每个模式是否已经用「默认集」初始化过（初始化后永不回填，尊重用户清空）
        self._initialized: Dict[str, bool] = {MODE_COMPRESS: False, MODE_TERMINATE: False}
        #: 当前模式下生效的勾选集合（普通 set 属性，外部可读写，便于测试替换）
        self._checked: set[int] = self._checked_sets[MODE_COMPRESS]
        self._rows: Dict[str, AnalyzedProc] = {}
        self._excluded = 0
        self._only_background = tk.BooleanVar(master=self, value=False)
        #: 工具条提示是否正在显示（宽度不足时隐藏，避免出现半截文字）
        self._hint_visible = True
        #: 工具条密度档位（0 最宽松；DPI 越高/窗口越窄越紧凑）
        self._toolbar_level = 0
        self._fitting = False
        self._build()
        self.refresh()

    # ------------------------------------------------------------ 构建界面
    def _build(self) -> None:
        self.grid_columnconfigure(0, weight=1)
        self.grid_rowconfigure(2, weight=1)
        self._build_metrics()
        self._build_toolbar()
        self._build_table()

    def _build_metrics(self) -> None:
        frame = tk.Frame(self, bg=theme.BG)
        frame.grid(row=0, column=0, sticky="ew", pady=(0, 10))
        for index in range(4):
            frame.grid_columnconfigure(index, weight=1, uniform="metric")
        self.card_count = MetricCard(frame, "WorkBuddy 进程数", "--", "个")
        self.card_count.grid(row=0, column=0, sticky="ew", padx=(0, 10))
        self.card_mem = MetricCard(frame, "合计内存", "--", "MB")
        self.card_mem.grid(row=0, column=1, sticky="ew", padx=(0, 10))
        self.card_avail = MetricCard(frame, "系统可用内存", "--", "MB", accent=theme.OK)
        self.card_avail.grid(row=0, column=2, sticky="ew", padx=(0, 10))
        self.card_prot = MetricCard(frame, "受保护进程数", "--", "个", accent=theme.DANGER)
        self.card_prot.grid(row=0, column=3, sticky="ew")

    def _build_toolbar(self) -> None:
        """工具条：三个按钮 + 「仅显示后台」筛选 + （空间允许时）当前模式/已选提示。

        DPI 自适应策略：
        - 按钮与筛选框是「硬需求」：先 pack（按钮 left / 筛选 right），并按可用宽度
          自动切到更紧凑的密度档，**绝不会被压到 reqwidth 以下**；
        - 提示文字是「软需求」：最后 pack、放不下就 ``pack_forget()`` 直接隐藏，
          绝不显示半截字；此时「模式 + 已选 N 项 · 容量」由状态栏常驻承载。
        """
        bar = tk.Frame(self, bg=theme.BG)
        bar.grid(row=1, column=0, sticky="ew", pady=(0, 10))
        self._toolbar = bar

        self.btn_refresh = FlatButton(bar, "刷新", self.refresh, "ghost")
        self.btn_refresh.pack(side="left")
        self.btn_compress = FlatButton(
            bar, "轻量优化 · 压缩工作集", self._on_compress, "soft", padx=14
        )
        self.btn_compress.pack(side="left", padx=(8, 0))
        self.btn_terminate = FlatButton(
            bar, "结束后台进程（保留应用）", self._on_terminate, "danger", padx=14
        )
        self.btn_terminate.pack(side="left", padx=(8, 0))

        # 筛选框在提示之前 pack（右侧优先占位），保证任何 DPI 下都不被提示挤掉
        self._only_background_check = tk.Checkbutton(
            bar, text="仅显示后台", variable=self._only_background,
            command=self._render, bg=theme.BG, fg=theme.MUTED,
            activebackground=theme.BG, activeforeground=theme.TEXT,
            selectcolor=theme.CARD, bd=0, highlightthickness=0, cursor="hand2",
            font=(theme.FONT_FAMILY, theme.FONT_SMALL),
        )
        self._only_background_check.pack(side="right", padx=(0, 2))

        self._hint_font = tkfont.Font(
            family=theme.FONT_FAMILY, size=theme.FONT_SMALL, weight="bold"
        )
        self._hint_var = tk.StringVar(master=self, value="已选 0 项")
        self._hint_label = tk.Label(
            bar, textvariable=self._hint_var, bg=theme.BG, fg=theme.PRIMARY,
            font=self._hint_font, anchor="w",
        )
        #: 提示的 pack 参数集中在这里，隐藏后重新显示时保持一致
        self._hint_pack_options: Dict[str, object] = {
            "side": "left", "fill": "x", "expand": True, "padx": (12, 8),
        }
        self._hint_label.pack(**self._hint_pack_options)  # type: ignore[arg-type]
        self._hint_visible = True
        bar.bind("<Configure>", self._on_toolbar_configure)

    def _build_table(self) -> None:
        card = Card(self, padding=10)
        card.grid(row=2, column=0, sticky="nsew")
        card.body.grid_rowconfigure(0, weight=1)
        card.body.grid_columnconfigure(0, weight=1)

        self.tree = ttk.Treeview(
            card.body,
            columns=[spec[0] for spec in COLUMN_SPECS],
            show="headings",
            selectmode="none",
        )
        for column_id, title, width, anchor in COLUMN_SPECS:
            self.tree.heading(column_id, text=title, anchor=anchor)
            self.tree.column(
                column_id, width=width, minwidth=width, anchor=anchor,
                stretch=(column_id == "impact"),
            )
        scrollbar = ttk.Scrollbar(card.body, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=scrollbar.set)
        self.tree.grid(row=0, column=0, sticky="nsew")
        scrollbar.grid(row=0, column=1, sticky="ns")

        self.tree.tag_configure("row_odd", background=theme.CARD)
        self.tree.tag_configure("row_even", background=theme.ZEBRA)
        self.tree.tag_configure("risk_low", foreground=theme.LOW)
        self.tree.tag_configure("risk_mid", foreground=theme.WARN)
        self.tree.tag_configure("risk_high", foreground=theme.DANGER)
        self.tree.tag_configure("risk_prot", foreground=theme.MUTED)
        self.tree.tag_configure("risk_off", foreground=theme.DISABLED)

        self.tree.bind("<Button-1>", self._on_row_click)

    # ------------------------------------------------------------ 数据刷新
    def refresh(self, initial: bool = False) -> None:
        """刷新进程快照（异常统一落到状态栏 + 日志，不向 UI 线程抛出）。"""
        try:
            self._do_refresh(initial)
        except Exception as exc:  # noqa: BLE001 - UI 线程不能被异常打断
            LOGGER.exception("刷新进程列表失败")
            self.shell.set_status(f"刷新失败：{exc}")

    def _do_refresh(self, initial: bool = False) -> None:
        target_names = self._get_list(
            "process_optimizer.target_names", list(logic.DEFAULT_TARGET_NAMES)
        )
        extra_names = self._get_list(
            "process_optimizer.extra_names", list(logic.DEFAULT_EXTRA_NAMES)
        )
        root_dir = str(self.settings.get("process_optimizer.root_dir", "") or "")

        started = time.time()
        _raw, items = winproc.collect_analysis(
            target_names, extra_names, os.getpid(), root_dir
        )
        self._analyzed = items
        operable = [item for item in items if item.is_operable]
        self._excluded = len(items) - len(operable)
        alive = {item.pid for item in operable}

        # 两套选择集各自独立刷新：每个模式只在**首次**用默认集初始化，
        # 之后一律沿用用户当前选择（哪怕被用户清空），只剔除已消失的 PID。
        current = self._checked
        in_sync = current is self._checked_sets.get(self._mode)
        init = self._initialized_state()
        defaults = self._mode_defaults()
        for mode in (MODE_COMPRESS, MODE_TERMINATE):
            if not init.get(mode):
                selected = set(defaults.get(mode, set()))
                init[mode] = True
            else:
                selected = set(self._checked_sets.get(mode, set())) & alive
            if mode == self._mode and not in_sync:
                # 外部直接替换过 _checked（工具/测试注入），以注入的集合为准
                selected = set(current)
            self._checked_sets[mode] = selected
        self._checked = self._checked_sets[self._mode]

        self._render()
        self._update_metrics()
        self.shell.set_updated("上次刷新：" + time.strftime("%H:%M:%S"))
        self._update_excluded_note()
        LOGGER.info(
            "刷新完成：进程 %d 个（可操作 %d，排除 %d），耗时 %.0f ms；"
            "当前模式 %s，勾选 %d 项",
            len(items), len(operable), self._excluded,
            (time.time() - started) * 1000.0, self._mode, len(self._checked),
        )
        if initial:
            self.shell.set_status("已加载进程列表，主进程与界面进程已自动保护。")

    def _initialized_state(self) -> Dict[str, bool]:
        """取（必要时创建）「各模式是否已初始化」标记表。"""
        init = getattr(self, "_initialized", None)
        if not isinstance(init, dict):
            init = {MODE_COMPRESS: False, MODE_TERMINATE: False}
            self._initialized = init
        return init

    def _mode_defaults(self) -> Dict[str, set[int]]:
        """两套默认勾选集合：方案 A（压缩）与方案 B（结束）互不相同。"""
        operable = [item for item in self._analyzed if item.is_operable]
        return {
            MODE_COMPRESS: {item.pid for item in operable if item.default_checked_compress},
            MODE_TERMINATE: {item.pid for item in operable if item.default_checked},
        }

    def _update_excluded_note(self) -> None:
        """把「已排除 N 个非 WorkBuddy 目录进程」常驻到状态栏（不占工具条宽度）。"""
        set_note = getattr(self.shell, "set_note", None)
        if not callable(set_note):
            return
        if self._excluded:
            set_note(f"已排除 {self._excluded} 个非 WorkBuddy 目录 / 非树后代进程")
        else:
            set_note("")

    def _render(self) -> None:
        """按当前筛选条件重绘表格（保留勾选状态）。"""
        if not self.tree.winfo_exists():
            return
        self.tree.delete(*self.tree.get_children())
        self._rows.clear()

        only_background = bool(self._only_background.get())
        rows: List[AnalyzedProc] = []
        for item in self._analyzed:
            if not item.is_operable:
                continue
            if only_background and not item.is_background:
                continue
            rows.append(item)
        self._visible = rows

        for index, item in enumerate(rows):
            item_id = str(item.pid)
            tags: List[str] = ["row_even" if index % 2 else "row_odd"]
            tags.append("risk_" + _RISK_TAG.get(item.risk, "low"))
            self.tree.insert(
                "", "end", iid=item_id,
                values=(
                    self._glyph_for(item),
                    f"{item.name} / {item.pid}",
                    display_kind(item),
                    item.risk,
                    f"{item.memory_mb:.1f}",
                    item.impact,
                ),
                tags=tuple(tags),
            )
            self._rows[item_id] = item

        self._update_hint()

    def _glyph_for(self, item: AnalyzedProc) -> str:
        """勾选列的文字。

        - 保护项 → 🔒（点击无效）
        - 未识别类型 → –（点击无效，禁止任何写操作）
        - 其余 → ☑ / ☐
        """
        if item.is_protected:
            return LOCKED_GLYPH
        if item.kind == logic.KIND_UNKNOWN:
            return UNSUPPORTED_GLYPH
        return CHECKED_GLYPH if item.pid in self._checked else UNCHECKED_GLYPH

    def _update_metrics(self) -> None:
        operable = [item for item in self._analyzed if item.is_operable]
        stats = logic.summarize(operable)
        memory = sysinfo.memory_info()
        self.card_count.set(f"{int(stats['count'])}", "个")
        self.card_mem.set(f"{stats['total_mb']:.0f}", "MB")
        self.card_avail.set(f"{memory.avail_mb:.0f}", "MB", accent=theme.OK)
        self.card_prot.set(f"{int(stats['protected'])}", "个", accent=theme.DANGER)

    def _selected_items(self) -> List[AnalyzedProc]:
        """当前模式下真正被勾选的进程（不含保护项 / 未识别项）。"""
        return [
            item for item in self._analyzed
            if item.is_operable
            and not item.is_protected
            and item.kind != logic.KIND_UNKNOWN
            and item.pid in self._checked
        ]

    def _on_toolbar_configure(self, _event: Optional[tk.Event] = None) -> None:
        """工具条宽度变化时重新排布（密度档 + 提示显隐）。

        Configure 期间兄弟控件往往还没完成布局，因此在空闲期再校正一次，
        保证「先量后定」而不是用半初始化的尺寸做决策。
        """
        self._update_hint()
        try:
            self.after_idle(self._update_hint)
        except tk.TclError:  # pragma: no cover
            pass

    # -------------------------------------------------- 工具条自适应（DPI）
    def _toolbar_hard_children(self) -> Tuple[tk.Misc, ...]:
        """工具条上的「硬需求」控件：三个按钮 + 仅显示后台筛选框。"""
        return (
            self.btn_refresh,
            self.btn_compress,
            self.btn_terminate,
            self._only_background_check,
        )

    def _apply_toolbar_level(self, level: int) -> None:
        """把工具条切到指定密度档（0 宽松 → 3 紧凑）。幂等、可反复调用。

        注意：**只改控件自身属性（padx / text），绝不重新 pack**。
        对已 pack 的控件再调 ``pack_configure`` 会把它挪到打包顺序末尾，
        导致提示标签不再「最后打包」而错位/被挤扁（125% DPI 下踩过）。
        """
        if level == getattr(self, "_toolbar_level", 0):
            return
        level = max(0, min(3, level))
        padx = (14, 10, 6, 6)[level]
        # 第 3 档才缩短按钮文案（优先保留「完整文案 + 收紧内边距」）
        short_labels = level >= 3
        try:
            for button in (self.btn_refresh, self.btn_compress, self.btn_terminate):
                button.configure(padx=padx)
            self.btn_compress.configure(
                text="轻量优化" if short_labels else "轻量优化 · 压缩工作集"
            )
            self.btn_terminate.configure(
                text="结束进程" if short_labels else "结束后台进程（保留应用）"
            )
        except tk.TclError:  # pragma: no cover - 窗口销毁过程中
            return
        self._toolbar_level = level

    def _fit_toolbar(self) -> None:
        """选择合适的密度档，让按钮与筛选框完整可见（任何 DPI 下都不被压缩）。"""
        bar = getattr(self, "_toolbar", None)
        if bar is None or getattr(self, "_fitting", False):
            return
        try:
            total = bar.winfo_width()
        except tk.TclError:  # pragma: no cover
            return
        if total <= 1:
            return
        self._fitting = True
        try:
            chosen = 3
            for level in (0, 1, 2, 3):
                self._apply_toolbar_level(level)
                try:
                    bar.update_idletasks()
                except tk.TclError:  # pragma: no cover
                    return
                needed = sum(
                    child.winfo_reqwidth() for child in self._toolbar_hard_children()
                )
                needed += 2      # 复选框右侧留白
                if needed <= total:
                    chosen = level
                    break
            self._apply_toolbar_level(chosen)
            try:
                bar.update_idletasks()
            except tk.TclError:  # pragma: no cover
                return
        finally:
            self._fitting = False

    def _hint_available_width(self) -> int:
        """提示文字可用宽度 = 工具条宽度 - 硬需求控件占用（用请求宽度，稳定可测）。"""
        bar = getattr(self, "_toolbar", None)
        label = getattr(self, "_hint_label", None)
        if bar is None or label is None:
            return 10 ** 6
        try:
            total = bar.winfo_width()
        except tk.TclError:  # pragma: no cover
            return 10 ** 6
        if total <= 1:      # 尚未布局：先用最详尽的文案
            return 10 ** 6
        used = 0
        for child in self._toolbar_hard_children():
            try:
                used += child.winfo_reqwidth() + 4
            except tk.TclError:  # pragma: no cover
                continue
        return max(0, total - used - 20 - 8)            # 20 = hint 自身 padx

    def _set_hint_visible(self, visible: bool) -> None:
        """显示/隐藏工具条提示；用 ``_hint_visible`` 去抖，避免反复 pack 抖动。"""
        label = getattr(self, "_hint_label", None)
        if label is None or visible == getattr(self, "_hint_visible", None):
            return
        try:
            if visible:
                label.pack(**self._hint_pack_options)  # type: ignore[arg-type]
            else:
                label.pack_forget()
        except tk.TclError:  # pragma: no cover
            return
        self._hint_visible = visible

    def _measure(self, text: str) -> int:
        """测量文本像素宽度（窗口销毁过程中静默返回 0）。"""
        font = getattr(self, "_hint_font", None)
        if font is None:
            return 0
        try:
            return int(font.measure(text))
        except tk.TclError:      # pragma: no cover - 闭窗瞬间字体已被释放
            return 0

    def _hint_candidates(self) -> List[str]:
        """工具条提示的候选文案（从详尽到精简）。"""
        selected = self._selected_items()
        total_mb = sum(item.memory_mb for item in selected)
        count = len(selected)
        count_part = f"已选 {count} 项"
        size_full = _format_size(total_mb)
        size_compact = _format_size_compact(total_mb)
        mode = getattr(self, "_mode", MODE_COMPRESS)
        full = MODE_LABELS.get(mode, MODE_LABELS[MODE_COMPRESS])
        short = MODE_SHORT_LABELS.get(mode, MODE_SHORT_LABELS[MODE_COMPRESS])
        return [
            f"当前选择适用于：{full} ｜ {count_part} · {size_full}",
            f"{full} ｜ {count_part} · {size_full}",
            f"{short} ｜ {count_part} · {size_full}",
            f"{short}｜{count_part}·{size_compact}",
            f"{count_part} · {size_full}",
            f"{count_part} · {size_compact}",
            f"{count} 项 · {size_compact}",
            f"{count}项·{size_compact}",
            count_part,
        ]

    def _note_candidates(self) -> List[str]:
        """状态栏常驻附注的候选文案（模式 + 已选 + 容量 + 已排除）。

        顺序即优先级：空间不足时**从右往左**砍，先砍「已排除」，再砍容量，
        最后只保留「已选 N 项」——保证关键信息永不丢失。
        """
        selected = self._selected_items()
        total_mb = sum(item.memory_mb for item in selected)
        count = len(selected)
        mode = getattr(self, "_mode", MODE_COMPRESS)
        short = MODE_SHORT_LABELS.get(mode, MODE_SHORT_LABELS[MODE_COMPRESS])
        full = MODE_LABELS.get(mode, MODE_LABELS[MODE_COMPRESS])
        excluded = f"已排除 {self._excluded} 个进程" if self._excluded else ""
        primary = f"{full} · 已选 {count} 项 · {_format_size(total_mb)}"
        candidates = [f"{primary} ｜ {excluded}" if excluded else primary,
                      primary,
                      f"{short} · 已选 {count} 项 · {_format_size_compact(total_mb)}",
                      f"{short} · 已选 {count} 项",
                      f"已选 {count} 项"]
        return candidates

    def _update_hint(self) -> None:
        """一次搞定「工具条提示显隐 + 文案」与「状态栏常驻附注」。

        关键约定：工具条提示**宁可隐藏也不显示半截字**；被隐藏时「模式 + 已选 N 项」
        由状态栏常驻承载，两条路径共用同一份数据。
        """
        self._push_note()
        hint_var = getattr(self, "_hint_var", None)
        label = getattr(self, "_hint_label", None)
        if hint_var is None or label is None:
            return
        try:
            self._fit_toolbar()
            available = self._hint_available_width()
            chosen = ""
            for candidate in self._hint_candidates():
                if self._measure(candidate) + 4 <= available:
                    chosen = candidate
                    break
            if not chosen:
                # 连「已选 N 项」都放不下 → 直接隐藏，绝不显示半截文字
                self._set_hint_visible(False)
                return
            self._set_hint_visible(True)
            hint_var.set(chosen)
            label.configure(fg=MODE_COLORS.get(self._mode, theme.PRIMARY))
        except tk.TclError:      # pragma: no cover - 窗口销毁过程中
            return

    def _push_note(self) -> None:
        """把「模式 + 已选 + 排除数」推给状态栏（优先 set_note_candidates）。"""
        set_candidates = getattr(self.shell, "set_note_candidates", None)
        if callable(set_candidates):
            set_candidates(self._note_candidates())
            return
        set_note = getattr(self.shell, "set_note", None)
        if callable(set_note):
            set_note(self._note_candidates()[0])

    def _update_excluded_note(self) -> None:
        """兼容旧接口：刷新状态栏附注（已并入 ``_push_note``）。"""
        self._push_note()

    def _refresh_check_column(self) -> None:
        """只刷新勾选列（切换模式用，不重建表格、不丢滚动位置）。"""
        tree = getattr(self, "tree", None)
        if tree is not None:
            try:
                for pid_text, item in self._rows.items():
                    tree.set(pid_text, "check", self._glyph_for(item))
            except tk.TclError:  # pragma: no cover
                LOGGER.debug("刷新勾选列失败", exc_info=True)
        self._update_hint()

    def _ensure_mode(self, mode: str) -> bool:
        """切换到指定操作模式；返回是否发生了切换。

        每个模式各自一份勾选集合。切过去时**只有该模式从未初始化过**才用它的默认集
        填充（方案 A 默认全选、方案 B 默认只勾低风险）；一旦初始化过就完全尊重用户
        当前选择——用户主动清空后切走再切回，仍然是空的（不会偷偷勾回来）。
        """
        current_mode = getattr(self, "_mode", MODE_COMPRESS)
        if mode == current_mode:
            return False
        sets = getattr(self, "_checked_sets", None)
        if not isinstance(sets, dict):
            # 极端情况（未经 __init__ 构造的实例）：只切模式，不动勾选
            self._mode = mode
            return True
        init = self._initialized_state()
        sets[current_mode] = set(getattr(self, "_checked", set()))
        if not init.get(mode):
            sets[mode] = set(self._mode_defaults().get(mode, set()))
            init[mode] = True
        elif mode not in sets:
            sets[mode] = set()
        self._mode = mode
        self._checked = sets[mode]
        self._refresh_check_column()
        self.shell.set_status(f"已按「{MODE_LABELS.get(mode, mode)}」重置勾选")
        LOGGER.info("切换操作模式 -> %s（勾选 %d 项）", mode, len(self._checked))
        return True

    # ------------------------------------------------------------ 交互
    def _on_row_click(self, event: tk.Event) -> Optional[str]:
        """点击整行切换勾选；保护项与未识别类型不响应。"""
        row_id = self.tree.identify_row(event.y)
        if not row_id:
            return None
        item = self._rows.get(row_id)
        if item is None:
            return None
        if item.is_protected:
            self.shell.set_status(
                f"PID {item.pid}（{display_kind(item)}）受保护：{item.protected_reason}"
            )
            return "break"
        if item.kind == logic.KIND_UNKNOWN:
            # 未识别类型不做任何写操作：可能是正在运行的 shell / 编辑器会话
            self.shell.set_status(
                f"PID {item.pid}（{item.name}）未识别类型，不支持操作"
            )
            return "break"
        if item.pid in self._checked:
            self._checked.discard(item.pid)
        else:
            self._checked.add(item.pid)
        touched = getattr(self, "_touched_modes", None)
        if isinstance(touched, dict):
            touched[self._mode] = True
        self.tree.set(row_id, "check", self._glyph_for(item))
        self._update_hint()
        return "break"

    def _protected_pids(self) -> set[int]:
        """读取配置里额外强制保护的 PID（非法值忽略并记日志）。"""
        result: set[int] = set()
        for raw in self._get_list("process_optimizer.protect_pids", [], allow_empty=True):
            try:
                result.add(int(raw))
            except ValueError:
                LOGGER.warning("protect_pids 配置项非法，已忽略：%s", raw)
        return result

    def _selected_targets(self) -> List[AnalyzedProc]:
        """当前勾选且允许操作的进程（保护项与配置保护 PID 一律剔除）。"""
        protected_config = self._protected_pids()
        targets: List[AnalyzedProc] = []
        for item in self._analyzed:
            if not item.is_operable or item.is_protected:
                continue
            if item.kind == logic.KIND_UNKNOWN:
                # 未识别类型永不进入执行队列（双击保护，界面已禁止勾选）
                continue
            if item.pid not in self._checked:
                continue
            if item.pid in protected_config:
                LOGGER.info("跳过配置保护 PID %s", item.pid)
                continue
            targets.append(item)
        return targets

    def _on_compress(self) -> None:
        """方案 A：压缩工作集（不结束任何进程）。"""
        self._ensure_mode(MODE_COMPRESS)
        targets = self._selected_targets()
        if not targets:
            messagebox.showinfo(
                "没有可优化的进程",
                "请先勾选要压缩的进程（保护项与未识别类型不可选）。",
                parent=self,
            )
            return
        before = sysinfo.available_mb()
        success = 0
        failures: List[Tuple[AnalyzedProc, str]] = []
        for item in targets:
            ok, message = winproc.compress_working_set(item.pid)
            LOGGER.info(
                "压缩工作集 pid=%s name=%s ok=%s msg=%s", item.pid, item.name, ok, message
            )
            if ok:
                success += 1
            else:
                failures.append((item, message))
        after = sysinfo.available_mb()
        delta = after - before
        result = f"已压缩 {success} 个进程工作集，可用内存 {_format_delta(delta)}"
        if failures:
            result += f"（{len(failures)} 个失败）"
        self.shell.set_status(result)
        LOGGER.info("压缩完成：%s", result)
        self.refresh()
        if failures:
            detail = "\n".join(f"PID {item.pid} {item.name}：{msg}" for item, msg in failures[:8])
            messagebox.showwarning(
                "部分进程未能压缩",
                f"{result}\n\n压缩失败明细：\n{detail}",
                parent=self,
            )

    def _on_terminate(self) -> None:
        """方案 B：结束后台进程（保留应用），必须先二次确认。"""
        self._ensure_mode(MODE_TERMINATE)
        targets = self._selected_targets()
        if not targets:
            messagebox.showinfo(
                "没有可结束的进程",
                "请先勾选要结束的后台进程（受保护的进程不会被结束）。",
                parent=self,
            )
            return
        if not ConfirmTerminateDialog.ask(self, targets):
            self.shell.set_status("已取消结束进程操作。")
            return

        before_avail = sysinfo.available_mb()
        background_before = sum(
            1 for item in self._analyzed if item.is_operable and item.is_background
        )
        success: List[AnalyzedProc] = []
        failures: List[Tuple[AnalyzedProc, str]] = []
        for item in targets:
            ok, message = winproc.terminate_process(item.pid, item.exe_path, item.create_time)
            LOGGER.info(
                "终止进程 pid=%s name=%s kind=%s ok=%s msg=%s",
                item.pid, item.name, item.kind, ok, message,
            )
            if ok:
                success.append(item)
            else:
                failures.append((item, message))
        self._checked.difference_update({item.pid for item in success})
        self.after(800, lambda: self._finish_terminate(
            success, failures, before_avail, background_before
        ))

    def _finish_terminate(
        self,
        success: Sequence[AnalyzedProc],
        failures: Sequence[Tuple[AnalyzedProc, str]],
        before_avail: float,
        background_before: int,
    ) -> None:
        """收尾：刷新列表、汇报内存变化、安排 5 秒后的「服务重建」检查。"""
        try:
            if not self.winfo_exists():
                return
            after_avail = sysinfo.available_mb()
            delta = after_avail - before_avail
            self.refresh()
            result = f"已结束 {len(success)} 个后台进程，系统可用内存 {_format_delta(delta)}"
            if failures:
                result += f"（{len(failures)} 个失败）"
            self.shell.set_status(result)
            LOGGER.info("结束进程完成：%s", result)
            if failures:
                detail = "\n".join(
                    f"PID {item.pid} {item.name}：{msg}" for item, msg in list(failures)[:8]
                )
                messagebox.showwarning(
                    "部分进程未能结束",
                    f"{result}\n\n失败明细：\n{detail}",
                    parent=self,
                )
            self.after(5000, lambda: self._check_rebuild(background_before, len(success)))
        except Exception:  # noqa: BLE001
            LOGGER.exception("结束进程收尾失败")

    def _check_rebuild(self, background_before: int, killed: int) -> None:
        """5 秒后检查同类后台进程是否被 Electron 自动重建。"""
        try:
            if not self.winfo_exists():
                return
            self.refresh()
        except Exception:  # noqa: BLE001
            LOGGER.exception("重建检查刷新失败")
            return
        background_now = sum(
            1 for item in self._analyzed if item.is_operable and item.is_background
        )
        expected = max(0, background_before - killed)
        if background_now > expected:
            self.shell.set_status(
                "后台服务已自动重建（Electron 行为），内存可能回升 —— 如需长期降占用，"
                "可重复「压缩工作集」。"
            )

    # ------------------------------------------------------------ 配置辅助
    def _get_list(self, key: str, default: List[str], allow_empty: bool = False) -> List[str]:
        """读取字符串列表配置（类型不符时回退默认值）。"""
        value = self.settings.get(key, default)
        if isinstance(value, (list, tuple)):
            items = [str(entry).strip() for entry in value if str(entry).strip()]
            if items or allow_empty:
                return items
        return list(default)


def create_tool(parent: tk.Misc, shell) -> tk.Widget:  # noqa: ANN001
    """工具工厂：由 ``app.shell`` 调用。"""
    return ProcessOptimizerTool(parent, shell)


TOOL_SPEC = ToolSpec(
    tool_id="process_optimizer",
    name="进程与内存",
    desc="识别 WorkBuddy 进程树，安全释放内存",
    icon="⚡",
    group="性能",
    available=True,
    planned=False,
    factory=create_tool,
)

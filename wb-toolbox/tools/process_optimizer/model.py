"""「进程与内存」工具的数据模型。

``ProcInfo`` 是来自 Win32 快照的原始信息；``AnalyzedProc`` 是经过 ``logic.analyze``
加工后的展示 / 决策对象。两者都是纯数据，不含任何行为副作用。

本模块刻意保持「零依赖」：``KIND_UNKNOWN`` 等需要被 ``logic`` 复用的常量和
``is_unknown`` 判定都定义在这里，避免 ``model`` ↔ ``logic`` 互相导入。
"""

from __future__ import annotations

from dataclasses import dataclass

#: 未识别类型的单一权威常量（``logic`` 与本模块共用，避免字符串散落各处）
KIND_UNKNOWN = "未知"


@dataclass
class ProcInfo:
    """进程原始信息（来自 Win32 快照）。

    Attributes:
        pid: 进程 ID。
        ppid: 父进程 ID（用于建树，判定 Electron 主进程）。
        name: 映像名（如 ``WorkBuddy.exe``），大小写保持系统返回值。
        exe_path: 可执行文件完整路径；权限不足时为空串。
        cmdline: 命令行；读取失败（跨位数/权限）时为空串，分类需按名称兜底。
        create_time: 创建时间（Unix 时间戳，秒）；用于 PID 复用防护。
        memory_mb: 工作集内存（MB）。
        has_window: 是否拥有可见顶层窗口（会被 ``logic.analyze`` 覆盖为权威值）。
    """

    pid: int
    ppid: int
    name: str
    exe_path: str = ""
    cmdline: str = ""
    create_time: float = 0.0
    memory_mb: float = 0.0
    has_window: bool = False

    @property
    def name_lower(self) -> str:
        """小写映像名，便于比较。"""
        return (self.name or "").lower()


@dataclass
class AnalyzedProc:
    """分析后的进程条目（供 UI 展示与执行决策使用）。

    Attributes:
        pid: 进程 ID。
        ppid: 父进程 ID。
        name: 映像名。
        exe_path: 可执行文件路径（空串表示读取失败）。
        cmdline: 命令行（空串表示读取失败）。
        create_time: 创建时间戳，终止前用于 PID 复用校验。
        memory_mb: 工作集内存（MB）。
        has_window: 是否拥有可见顶层窗口。
        is_root: 是否为同映像名集合中的树根（Electron 主进程）。
        kind: 类型名称（主进程 / 界面进程 / GPU 进程 ...）。
        risk: ``保护`` / ``高`` / ``中`` / ``低``。
        impact: 影响说明（面向用户的自然语言描述）。
        is_protected: 是否不可结束（复选框禁用）。
        protected_reason: 保护原因（用于提示与日志）。
        default_checked: 是否默认勾选（方案 B「结束后台进程」用；仅低风险且可操作项）。
        is_operable: 是否满足目录白名单/树后代条件（False 时不展示为可操作项）。
        default_checked_compress: 是否在方案 A「压缩工作集」下默认勾选
            （压缩不结束进程，故除保护项与未识别项外默认全选；与
            ``default_checked`` 是两套独立选择集，互不影响）。
    """

    pid: int
    ppid: int
    name: str
    exe_path: str
    cmdline: str
    create_time: float
    memory_mb: float
    has_window: bool
    is_root: bool
    kind: str
    risk: str
    impact: str
    is_protected: bool
    protected_reason: str
    default_checked: bool
    is_operable: bool = True
    default_checked_compress: bool = False

    @property
    def is_unknown(self) -> bool:
        """是否为未识别类型（禁止任何写操作）。"""
        return self.kind == KIND_UNKNOWN

    @property
    def is_background(self) -> bool:
        """是否为「后台进程」（非主进程、非界面进程）。"""
        return not self.is_root and not self.has_window

    @property
    def label(self) -> str:
        """展示用标签：``WorkBuddy.exe / 1234``。"""
        return f"{self.name} / {self.pid}"

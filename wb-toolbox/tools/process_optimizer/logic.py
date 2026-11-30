"""进程分析的纯函数层：建树、分类、保护判定、默认勾选。

设计约束：
- **不接触任何 Win32 API**，只吃 ``ProcInfo`` 列表 + 窗口 PID 集合 + 目录白名单，
  因此可以脱离 Windows 直接单测（构造假数据即可）。
- 所有函数无副作用，不修改入参列表中的对象（``analyze`` 只读取）。
"""

from __future__ import annotations

import os
from collections import defaultdict
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple

from .model import AnalyzedProc, ProcInfo
from .model import KIND_UNKNOWN  # noqa: F401 - 公开给 UI/CLI 复用（单一权威定义在 model）

# ---------------------------------------------------------------- 分类常量
KIND_MAIN = "主进程"
KIND_UI = "界面进程"
KIND_RENDERER = "渲染进程(无窗口)"
KIND_GPU = "GPU 进程"
KIND_NETWORK = "网络服务"
KIND_UTILITY = "其他 utility"
KIND_CRASH = "崩溃上报"
KIND_NODE = "后台服务"
# KIND_UNKNOWN 来自 model（上方已 import），此处不再重复定义字面量

RISK_PROTECT = "保护"
RISK_HIGH = "高"
RISK_MEDIUM = "中"
RISK_LOW = "低"

#: 各类型的影响说明（面向用户）
IMPACTS: Dict[str, str] = {
    KIND_MAIN: "Electron 主进程，结束即整个应用退出",
    KIND_UI: "承载主窗口，结束会黑屏 / 退界面",
    KIND_RENDERER: "界面内容区会重载，未发送的输入可能丢失",
    KIND_GPU: "界面可能短暂卡顿 / 闪烁，通常自动重建",
    KIND_NETWORK: "AI 请求 / 网络可能短暂中断",
    KIND_UTILITY: "对应子服务重建",
    KIND_CRASH: "仅影响崩溃转储",
    KIND_NODE: "对应 MCP / 技能服务中断，重开应用可恢复",
    KIND_UNKNOWN: "未识别，禁止操作",
}

#: 「占用较大的界面渲染进程」阈值（MB）：用于界面区分与确认框加强告知
BIG_RENDERER_MB: float = 500.0
#: 大类渲染进程的展示名（GUI 与 CLI 共用，保证两边一致）
BIG_RENDERER_KIND_LABEL = "渲染进程(界面)"
#: 未识别类型的展示名
UNKNOWN_KIND_LABEL = "未知（禁止操作）"


def display_kind(item: AnalyzedProc) -> str:
    """展示用类型名（纯函数，GUI 与 CLI 共用）。

    - 占用较大的渲染进程（>= ``BIG_RENDERER_MB``）→ ``渲染进程(界面)``，
      提示用户「这一项就是主界面内容区」；
    - 未识别类型 → ``未知（禁止操作）``；
    - 其余原样返回。

    注意：只改**展示名**，``item.kind`` 数据不变，统计与分类口径不受影响。
    """
    if item.kind == KIND_RENDERER and item.memory_mb >= BIG_RENDERER_MB:
        return BIG_RENDERER_KIND_LABEL
    if item.kind == KIND_UNKNOWN:
        return UNKNOWN_KIND_LABEL
    return item.kind

#: 展示排序：越靠前越「核心」
KIND_ORDER: Dict[str, int] = {
    KIND_MAIN: 0,
    KIND_UI: 1,
    KIND_RENDERER: 2,
    KIND_GPU: 3,
    KIND_NETWORK: 4,
    KIND_UTILITY: 5,
    KIND_CRASH: 6,
    KIND_NODE: 7,
    KIND_UNKNOWN: 8,
}

#: 默认目标（Electron 主程序映像名）
DEFAULT_TARGET_NAMES: Tuple[str, ...] = ("workbuddy.exe",)
#: 默认允许纳管的额外进程名
DEFAULT_EXTRA_NAMES: Tuple[str, ...] = ("node.exe",)

#: PID <= 4 为系统保留进程，永不操作
MIN_SAFE_PID = 4


# ---------------------------------------------------------------- 路径工具
def is_under(path: str, root_dir: str) -> bool:
    """判断 ``path`` 是否位于 ``root_dir`` 目录之下（大小写不敏感）。"""
    if not path or not root_dir:
        return False
    try:
        normalized_path = os.path.normcase(os.path.abspath(path))
        normalized_root = os.path.normcase(os.path.abspath(root_dir)).rstrip("\\/")
    except (OSError, ValueError):
        return False
    return normalized_path == normalized_root or normalized_path.startswith(
        normalized_root + os.sep
    )


def detect_root_dir(
    procs: Sequence[ProcInfo], target_names: Optional[Iterable[str]] = None
) -> str:
    """从目标进程的可执行路径推导安装目录（取出现次数最多的父目录）。"""
    names = _normalize_names(target_names or DEFAULT_TARGET_NAMES)
    counters: Dict[str, int] = defaultdict(int)
    for proc in procs:
        if proc.name_lower in names and proc.exe_path:
            directory = os.path.dirname(proc.exe_path)
            if directory:
                counters[directory] += 1
    if not counters:
        return ""
    return max(counters.items(), key=lambda item: item[1])[0]


# ---------------------------------------------------------------- 建树
def build_tree(procs: Sequence[ProcInfo]) -> Dict[int, List[int]]:
    """构建父子关系：``ppid -> [子进程 pid, ...]``。"""
    children: Dict[int, List[int]] = defaultdict(list)
    for proc in procs:
        children[proc.ppid].append(proc.pid)
    return dict(children)


def find_roots(
    procs: Sequence[ProcInfo], target_names: Optional[Iterable[str]] = None
) -> List[ProcInfo]:
    """找出「同映像名集合内、父进程不在该集合内」的进程 = Electron 主进程。

    这是判定主进程的唯一依据：不靠名字（同名进程很多），只靠进程树。
    """
    names = _normalize_names(target_names or DEFAULT_TARGET_NAMES)
    target_pids = {proc.pid for proc in procs if proc.name_lower in names}
    return [
        proc for proc in procs
        if proc.pid in target_pids and proc.ppid not in target_pids
    ]


def collect_descendants(roots: Iterable[int], children: Dict[int, List[int]]) -> Set[int]:
    """广度优先收集所有后代 PID（不含根本身）。"""
    result: Set[int] = set()
    queue: List[int] = list(roots)
    visited: Set[int] = set(queue)
    while queue:
        current = queue.pop(0)
        for child in children.get(current, ()):
            if child in visited:
                continue
            visited.add(child)
            result.add(child)
            queue.append(child)
    return result


def candidate_pids(
    procs: Sequence[ProcInfo], target_names: Optional[Iterable[str]] = None
) -> Set[int]:
    """需要补齐详细信息（内存/路径/命令行）的 PID 集合 = 目标进程 + 其后代。"""
    names = _normalize_names(target_names or DEFAULT_TARGET_NAMES)
    roots = {proc.pid for proc in procs if proc.name_lower in names}
    if not roots:
        return set()
    children = build_tree(procs)
    return roots | collect_descendants(roots, children)


def ancestors(pid: int, by_pid: Dict[int, ProcInfo], limit: int = 32) -> Set[int]:
    """沿 PPID 上溯，返回所有祖先 PID（不含自身）。"""
    result: Set[int] = set()
    current = int(pid)
    for _ in range(max(1, limit)):
        proc = by_pid.get(current)
        if proc is None:
            break
        parent = int(proc.ppid)
        if parent <= 0 or parent == current or parent in result:
            break
        result.add(parent)
        current = parent
    return result


# ---------------------------------------------------------------- 分类
def classify(proc: ProcInfo, is_root: bool, has_window: bool) -> Tuple[str, str, str]:
    """按命令行（缺失时按名称）判定类型 / 风险 / 影响说明。

    Returns:
        ``(kind, risk, impact)`` 三元组。
    """
    if is_root:
        return KIND_MAIN, RISK_PROTECT, IMPACTS[KIND_MAIN]
    if has_window:
        return KIND_UI, RISK_PROTECT, IMPACTS[KIND_UI]

    cmd = (proc.cmdline or "").lower()
    name = proc.name_lower

    if "--type=crashpad-handler" in cmd or name.startswith("crashpad"):
        return KIND_CRASH, RISK_LOW, IMPACTS[KIND_CRASH]
    if "--type=gpu-process" in cmd:
        return KIND_GPU, RISK_MEDIUM, IMPACTS[KIND_GPU]
    if "--type=utility" in cmd and (
        "network.mojom.networkservice" in cmd or "networkservice" in cmd
    ):
        return KIND_NETWORK, RISK_HIGH, IMPACTS[KIND_NETWORK]
    if "--type=utility" in cmd:
        return KIND_UTILITY, RISK_MEDIUM, IMPACTS[KIND_UTILITY]
    if "--type=renderer" in cmd:
        return KIND_RENDERER, RISK_MEDIUM, IMPACTS[KIND_RENDERER]
    if name == "node.exe":
        return KIND_NODE, RISK_MEDIUM, IMPACTS[KIND_NODE]
    if _looks_like_node_child(cmd):
        # WorkBuddy.exe 承载的 Node 子服务（sidecar / daemon / 预热的 agent CLI 池）
        return KIND_NODE, RISK_MEDIUM, IMPACTS[KIND_NODE]
    return KIND_UNKNOWN, RISK_LOW, IMPACTS[KIND_UNKNOWN]


def _looks_like_node_child(cmd: str) -> bool:
    """判断是否为「以 WorkBuddy.exe 宿主运行的 Node 子服务」。

    这类进程没有 Electron 的 ``--type=`` 标记，但会出现在 WorkBuddy 进程树里
    （sidecar、app-server daemon、预热的 codebuddy CLI 池等），单独识别出来
    可以避免全部落到「未知」而让用户无从判断。
    """
    if not cmd or "--type=" in cmd:
        return False
    markers = (
        "sidecar-entry.js",
        "daemon-app-server-entry.js",
        "app.asar.unpacked",
        "--prewarm",
        "cli\\bin\\codebuddy",
        "cli/bin/codebuddy",
        ".mjs",
    )
    return any(marker in cmd for marker in markers)


def sort_key(item: AnalyzedProc) -> Tuple[int, float, int]:
    """展示排序键：类型优先级 → 内存降序 → PID。"""
    return (KIND_ORDER.get(item.kind, 99), -item.memory_mb, item.pid)


# ---------------------------------------------------------------- 主分析入口
def analyze(
    procs: Sequence[ProcInfo],
    window_pids: Iterable[int],
    self_pid: int,
    root_dir: str,
    *,
    target_names: Optional[Iterable[str]] = None,
    extra_names: Optional[Iterable[str]] = None,
) -> List[AnalyzedProc]:
    """把原始进程列表分析成「可展示 + 可决策」的条目列表。

    判定顺序（先命中先返回）：
    1. 树根 → 主进程，强制保护；
    2. 拥有可见顶层窗口 → 界面进程，强制保护；
    3. 位于工具箱自身进程链 → 保护；
    4. 其余按命令行分类。

    目录白名单：可执行路径必须位于 ``root_dir`` 下才 ``is_operable=True``；
    路径读取失败（权限不足）时，仅保留「名称在目标/额外名单内」的进程。
    非可操作项不从列表中删除，但 ``is_operable=False``，界面不得展示为可操作项。

    Args:
        procs: 进程快照。
        window_pids: 拥有可见顶层窗口的 PID 集合。
        self_pid: 工具箱自身 PID（其父链一并保护）。
        root_dir: 目录白名单（空串表示无法推导，退化为「全部后代可操作」）。
        target_names: 目标映像名列表（默认 ``workbuddy.exe``）。
        extra_names: 额外纳管映像名列表（默认 ``node.exe``）。

    Returns:
        已按 ``sort_key`` 排序的 ``AnalyzedProc`` 列表。
    """
    target_set = _normalize_names(target_names or DEFAULT_TARGET_NAMES)
    extra_set = _normalize_names(extra_names or DEFAULT_EXTRA_NAMES)
    windows = {int(pid) for pid in window_pids}

    by_pid: Dict[int, ProcInfo] = {proc.pid: proc for proc in procs}
    children = build_tree(procs)
    root_pids = {proc.pid for proc in find_roots(procs, target_set)}
    tree_pids = set(root_pids) | collect_descendants(root_pids, children)
    self_chain = ancestors(self_pid, by_pid) | {int(self_pid)}

    results: List[AnalyzedProc] = []
    for pid in sorted(tree_pids):
        proc = by_pid.get(pid)
        if proc is None:
            continue

        is_root = pid in root_pids
        has_window = pid in windows
        kind, risk, impact = classify(proc, is_root, has_window)

        protected_reason = ""
        if is_root:
            protected_reason = "Electron 主进程（树根），结束即整个应用退出"
        elif has_window:
            protected_reason = "拥有可见窗口，结束会黑屏 / 界面消失"
        elif pid in self_chain:
            protected_reason = "工具箱自身进程或其父链，不可结束"

        is_protected = bool(protected_reason)
        if is_protected:
            risk = RISK_PROTECT

        operable = _is_operable(proc, root_dir, target_set | extra_set, extra_set)
        # 方案 B 默认勾选：仅低风险、未被保护、且类型已识别（保守）
        default_checked = (
            not is_protected
            and risk == RISK_LOW
            and kind != KIND_UNKNOWN
            and operable
        )
        # 方案 A 默认勾选：压缩不结束进程，损失极小 → 除保护项与未识别项外全选
        default_checked_compress = (
            operable and not is_protected and kind != KIND_UNKNOWN
        )

        results.append(
            AnalyzedProc(
                pid=proc.pid,
                ppid=proc.ppid,
                name=proc.name,
                exe_path=proc.exe_path,
                cmdline=proc.cmdline,
                create_time=proc.create_time,
                memory_mb=round(proc.memory_mb, 1),
                has_window=has_window,
                is_root=is_root,
                kind=kind,
                risk=risk,
                impact=impact,
                is_protected=is_protected,
                protected_reason=protected_reason,
                default_checked=default_checked,
                is_operable=operable,
                default_checked_compress=default_checked_compress,
            )
        )

    results.sort(key=sort_key)
    return results


def summarize(items: Sequence[AnalyzedProc]) -> Dict[str, float]:
    """汇总统计（用于指标卡）。

    Returns:
        含 ``count`` / ``total_mb`` / ``protected`` / ``terminable`` /
        ``default_checked`` / ``default_checked_compress`` / ``background`` 的字典。
    """
    operable = [item for item in items if item.is_operable]
    return {
        "count": float(len(operable)),
        "total_mb": round(sum(item.memory_mb for item in operable), 1),
        "protected": float(sum(1 for item in operable if item.is_protected)),
        "terminable": float(sum(1 for item in operable if not item.is_protected)),
        "default_checked": float(sum(1 for item in operable if item.default_checked)),
        "default_checked_compress": float(
            sum(1 for item in operable if item.default_checked_compress)
        ),
        "background": float(sum(1 for item in operable if item.is_background)),
    }


# ---------------------------------------------------------------- 内部工具
def _normalize_names(names: Iterable[str]) -> Set[str]:
    """统一小写，便于跨平台比较。"""
    return {str(name).lower() for name in names if str(name).strip()}


def _is_operable(
    proc: ProcInfo,
    root_dir: str,
    known_names: Set[str],
    extra_names: Optional[Set[str]] = None,
) -> bool:
    """可操作性判定：目录白名单为主，多来源进程（如 node.exe）按「树后代」放行。

    ``analyze`` 只会把 WorkBuddy 进程树内的进程送进来，因此能走到这里就已满足
    「树后代」条件；对 ``extra_names`` 中的多来源进程（node.exe 常装在
    ``~/.workbuddy/binaries`` 等目录）不再要求位于安装目录下。
    """
    if proc.pid <= MIN_SAFE_PID:
        return False
    if extra_names and proc.name_lower in extra_names:
        return True
    if proc.exe_path:
        if not root_dir:
            # 无法推导安装目录时退化为「树后代即可操作」，但仍受保护规则约束
            return True
        return is_under(proc.exe_path, root_dir)
    # 路径读取失败：只保留名单内的进程（它们已确认位于 WorkBuddy 进程树内）
    return proc.name_lower in known_names

"""工具注册表 / 插件发现 / 用户配置读写。

插件约定：
- 每个工具是 ``tools/`` 下的一个包；
- 包内提供 ``tool.py``，其中导出 ``TOOL_SPEC``（``ToolSpec`` 实例）；
- ``ToolSpec.factory(parent, shell) -> tk.Widget`` 负责创建工具界面。

左侧导航的分组顺序由 ``NAV_GROUPS`` 决定；暂未实现的工具用 ``planned=True`` 标记，
界面会灰显并提示「规划中」，不会伪装成可用。
"""

from __future__ import annotations

import copy
import importlib
import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

LOGGER = logging.getLogger(__name__)

#: 左侧导航分组顺序
NAV_GROUPS: tuple[str, ...] = ("性能", "系统", "维护", "网络")

#: 根目录（wb-toolbox/）
BASE_DIR = Path(__file__).resolve().parent.parent

#: 默认配置
DEFAULT_SETTINGS: Dict[str, Any] = {
    "window": {
        "width": 1080,
        "height": 680,
        "min_width": 900,
        "min_height": 560,
    },
    "process_optimizer": {
        # 目标进程映像名（Electron 主程序）
        "target_names": ["WorkBuddy.exe"],
        # 允许作为「树后代」一并纳管的额外进程名
        "extra_names": ["node.exe"],
        # 允许操作的目录白名单；留空则自动从主进程可执行路径推导
        "root_dir": "",
        # 额外强制保护的 PID
        "protect_pids": [],
        # 顶栏时钟（内存条）刷新间隔（毫秒）；不影响进程表刷新节奏
        "ui_clock_ms": 2000,
    },
}


@dataclass(frozen=True)
class ToolSpec:
    """工具元信息（注册表条目）。

    Attributes:
        tool_id: 唯一标识（与包名一致）。
        name: 导航显示名。
        desc: 一句话描述。
        icon: 导航图标字符。
        group: 所属分组（见 ``NAV_GROUPS``）。
        available: 是否可用；False 时灰显为「规划中」。
        planned: 是否处于规划中状态（与 available 互补，便于阅读）。
        factory: 创建界面的工厂函数 ``factory(parent, shell) -> widget``。
    """

    tool_id: str
    name: str
    desc: str
    icon: str
    group: str
    available: bool = True
    planned: bool = False
    factory: Optional[Callable[..., Any]] = field(default=None, compare=False, repr=False)


#: 规划中的工具（灰显占位，点击只弹提示）
#: 图标一律使用 BMP 区段符号，避免部分系统缺少彩色 emoji 字体时出现「豆腐块」
PLANNED_TOOLS: tuple[ToolSpec, ...] = (
    ToolSpec("sysinfo", "系统信息", "硬件与系统概览", "⚙", "系统", False, True),
    ToolSpec("startup", "启动项管理", "查看/禁用开机自启项", "⚑", "系统", False, True),
    ToolSpec("disk_cleanup", "磁盘清理", "临时文件与缓存清理", "⌫", "维护", False, True),
    ToolSpec("net_diag", "网络诊断", "连通性/延迟/代理诊断", "⇄", "网络", False, True),
)


class Settings:
    """极简 JSON 配置读写，支持点号路径访问与默认值兜底。"""

    def __init__(self, path: Path) -> None:
        """加载配置；文件不存在时按默认值创建。"""
        self.path = Path(path)
        self.data: Dict[str, Any] = copy.deepcopy(DEFAULT_SETTINGS)
        self.load()

    def load(self) -> None:
        """读取配置文件并与默认值深合并（缺失项用默认值补齐）。"""
        if not self.path.exists():
            self.save()
            return
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                _deep_merge(self.data, raw)
        except (OSError, ValueError) as exc:
            LOGGER.warning("配置文件解析失败，使用默认配置：%s", exc)

    def get(self, dotted: str, default: Any = None) -> Any:
        """按 ``a.b.c`` 读取配置项，缺失时返回 ``default``。"""
        node: Any = self.data
        for key in dotted.split("."):
            if not isinstance(node, dict) or key not in node:
                return default
            node = node[key]
        return node

    def set(self, dotted: str, value: Any) -> None:
        """按点号路径写入配置项（不存在则创建中间字典）。"""
        keys = dotted.split(".")
        node = self.data
        for key in keys[:-1]:
            child = node.get(key)
            if not isinstance(child, dict):
                child = {}
                node[key] = child
            node = child
        node[keys[-1]] = value

    def save(self) -> None:
        """写回磁盘（UTF-8，无 BOM，缩进 2）。"""
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(
                json.dumps(self.data, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
        except OSError as exc:
            LOGGER.warning("配置保存失败：%s", exc)


def _deep_merge(base: Dict[str, Any], override: Dict[str, Any]) -> None:
    """把 ``override`` 深合并进 ``base``（就地修改）。"""
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            _deep_merge(base[key], value)
        else:
            base[key] = value


def load_tools() -> List[ToolSpec]:
    """扫描 ``tools/`` 包，收集可用工具，并追加「规划中」占位项。

    扫描失败（单个工具导入异常）不会影响其它工具，只记日志。

    Returns:
        按 ``NAV_GROUPS`` 分组顺序排序、组内保持扫描（字典序）顺序的工具列表。
    """
    specs: List[ToolSpec] = []
    tools_dir = BASE_DIR / "tools"
    if tools_dir.is_dir():
        for entry in sorted(tools_dir.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_dir() or entry.name.startswith(("_", ".")):
                continue
            if not (entry / "tool.py").is_file():
                continue
            module_name = f"tools.{entry.name}.tool"
            try:
                module = importlib.import_module(module_name)
            except Exception:  # noqa: BLE001 - 单个插件失败不影响整体
                LOGGER.exception("工具加载失败：%s", module_name)
                continue
            spec = getattr(module, "TOOL_SPEC", None)
            if isinstance(spec, ToolSpec):
                specs.append(spec)
            else:
                LOGGER.warning("工具缺少 TOOL_SPEC：%s", module_name)

    specs.extend(PLANNED_TOOLS)
    order = {name: index for index, name in enumerate(NAV_GROUPS)}
    specs.sort(key=lambda spec: (order.get(spec.group, 99), spec.name))
    return specs

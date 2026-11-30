"""极客工具箱（GeekToolbox）入口。

用法::

    python main.py                  # 启动图形界面
    python main.py --selftest       # 不开 GUI，跑一次进程快照 + 分析并打印表格（退出码 0）
    python main.py --selftest --json # 同上，但只输出 JSON（便于回归比对）
    python main.py --version        # 打印版本号

设计约束：仅使用 Python 标准库 + ctypes，不依赖任何第三方包。
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path
from typing import Any, Dict, List, Sequence

APP_NAME = "GeekToolbox"
APP_VERSION = "0.1.0"
BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config" / "settings.json"
LOG_DIR = BASE_DIR / "logs"

LOGGER = logging.getLogger("main")


def setup_logging() -> Path:
    """初始化日志：``logs/app.log``，UTF-8，按天滚动保留 14 天。"""
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    log_path = LOG_DIR / "app.log"
    handler = TimedRotatingFileHandler(
        log_path, when="midnight", backupCount=14, encoding="utf-8"
    )
    handler.setFormatter(
        logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    )
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    for existing in list(root.handlers):
        root.removeHandler(existing)
    root.addHandler(handler)
    return log_path


def _configure_console() -> None:
    """让控制台能正常输出中文（cp936 下不强制切 UTF-8，避免乱码）。"""
    encoding = getattr(sys.stdout, "encoding", "") or ""
    try:
        "进程".encode(encoding or "ascii")
    except (LookupError, UnicodeEncodeError):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):
            pass


def _fit(text: str, width: int) -> str:
    """按显示宽度左对齐（中文按 2 列计算）。"""
    display = 0
    for char in text:
        display += 2 if ord(char) > 0x2E80 else 1
    padding = max(0, width - display)
    return text + " " * padding


def build_selftest_payload(items: Sequence[Any], stats: Dict[str, Any]) -> Dict[str, Any]:
    """构造 ``--json`` 输出体（只含可操作项，字段固定，便于回归比对）。"""
    return {
        "pid": os.getpid(),
        "total_mb": float(stats["total_mb"]),
        "protected": [
            int(item.pid) for item in items if item.is_operable and item.is_protected
        ],
        "items": [
            {
                "pid": int(item.pid),
                "name": item.name,
                "kind": item.kind,
                "risk": item.risk,
                "mem_mb": round(float(item.memory_mb), 1),
                "is_protected": bool(item.is_protected),
                "protected_reason": item.protected_reason,
            }
            for item in items
            if item.is_operable
        ],
    }


def run_selftest(as_json: bool = False) -> int:
    """命令行自检：不开 GUI，打印真实进程表与汇总（QA / 交付自测入口）。

    Args:
        as_json: True 时**只**输出 JSON（不打印表格），便于脚本解析与回归比对。
    """
    setup_logging()
    _configure_console()

    from app import sysinfo
    from app.toolbox import Settings
    from tools.process_optimizer import logic, winproc

    settings = Settings(CONFIG_PATH)
    target_names: Sequence[str] = settings.get(
        "process_optimizer.target_names", list(logic.DEFAULT_TARGET_NAMES)
    ) or list(logic.DEFAULT_TARGET_NAMES)
    extra_names: Sequence[str] = settings.get(
        "process_optimizer.extra_names", list(logic.DEFAULT_EXTRA_NAMES)
    ) or list(logic.DEFAULT_EXTRA_NAMES)
    root_dir = str(settings.get("process_optimizer.root_dir", "") or "")

    raw, items = winproc.collect_analysis(
        list(target_names), list(extra_names), os.getpid(), root_dir
    )
    resolved_root = root_dir or logic.detect_root_dir(raw, target_names)
    operable = [item for item in items if item.is_operable]
    stats = logic.summarize(operable)

    if as_json:
        payload = build_selftest_payload(operable, stats)
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        LOGGER.info(
            "selftest(json) 完成：可操作 %d，受保护 %d，合计 %.0f MB",
            int(stats["count"]), int(stats["protected"]), stats["total_mb"],
        )
        return 0

    print(f"{APP_NAME} v{APP_VERSION} 自检（--selftest）")
    print(f"目标进程名: {list(target_names)}  额外纳管: {list(extra_names)}")
    print("")
    print(f"安装目录白名单: {resolved_root or '(未识别，退化为按进程树判定)'}")
    print("")

    header = (
        _fit("PID", 8) + _fit("名称", 24) + _fit("类型", 18) + _fit("风险", 6)
        + _fit("内存(MB)", 11) + _fit("保护", 6) + _fit("勾选", 6) + "影响说明"
    )
    print(header)
    print("-" * 118)
    for item in items:
        if not item.is_operable:
            continue
        print(
            _fit(str(item.pid), 8)
            + _fit(item.name, 24)
            + _fit(logic.display_kind(item), 18)
            + _fit(item.risk, 6)
            + _fit(f"{item.memory_mb:.1f}", 11)
            + _fit("是" if item.is_protected else "否", 6)
            + _fit("是" if item.default_checked else "否", 6)
            + item.impact
        )
    print("-" * 118)

    memory = sysinfo.memory_info()
    protected = [item for item in operable if item.is_protected]
    roots = [item for item in operable if item.is_root]
    print(
        "汇总：可操作进程 %d 个（合计 %.0f MB） | 受保护 %d 个 | 可结束 %d 个 | "
        "结束默认勾选 %d 个 | 压缩默认勾选 %d 个"
        % (
            int(stats["count"]), stats["total_mb"], int(stats["protected"]),
            int(stats["terminable"]), int(stats["default_checked"]),
            int(stats["default_checked_compress"]),
        )
    )
    print(
        "     系统内存：可用 %.0f MB / 共 %.0f MB（%.0f%% 已用）"
        % (memory.avail_mb, memory.total_mb, memory.percent)
    )
    if roots:
        print("     主进程 PID: %s（已强制保护）" % ", ".join(str(item.pid) for item in roots))
    else:
        print("     未发现运行中的主进程（应用可能未启动）")
    ui_items = [item for item in protected if item.has_window and not item.is_root]
    if ui_items:
        print("     界面进程 PID: %s（已强制保护）" % ", ".join(str(item.pid) for item in ui_items))
    window_count = sum(1 for item in operable if item.has_window)
    print("     窗口探测：识别到 %d 个拥有可见顶层窗口的进程" % window_count)
    if roots and any(item.has_window for item in roots):
        print("     说明：Electron 主进程同时承载窗口，界面保护已并入主进程保护")
    if not protected:
        print("     [警告] 一个受保护进程都没识别到，请检查窗口枚举是否异常")

    LOGGER.info(
        "selftest 完成：可操作 %d，受保护 %d，合计 %.0f MB",
        int(stats["count"]), int(stats["protected"]), stats["total_mb"],
    )
    return 0


def run_gui() -> int:
    """启动图形界面。"""
    setup_logging()
    LOGGER.info("启动 %s v%s", APP_NAME, APP_VERSION)
    from app.shell import MainWindow

    window = MainWindow(CONFIG_PATH)
    window.mainloop()
    LOGGER.info("退出 %s", APP_NAME)
    return 0


def main(argv: List[str] | None = None) -> int:
    """命令行入口。"""
    parser = argparse.ArgumentParser(
        prog="GeekToolbox", description="极客工具箱 · Windows 实用工具集合"
    )
    parser.add_argument("--selftest", action="store_true", help="执行一次无界面自检")
    parser.add_argument(
        "--json", action="store_true", help="配合 --selftest 使用：只输出 JSON（便于回归比对）"
    )
    parser.add_argument("--version", action="store_true", help="打印版本号后退出")
    args = parser.parse_args(argv)

    if args.version:
        print(f"{APP_NAME} {APP_VERSION} (Python {sys.version.split()[0]})")
        return 0
    if args.selftest:
        try:
            return run_selftest(as_json=bool(args.json))
        except Exception:  # noqa: BLE001 - 自检失败要给出可读诊断
            LOGGER.exception("自检失败")
            print("自检失败，详见 logs/app.log", file=sys.stderr)
            return 2
    return run_gui()


if __name__ == "__main__":
    sys.exit(main())

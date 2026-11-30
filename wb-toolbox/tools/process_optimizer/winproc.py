"""Win32 进程能力封装（纯 ctypes，零第三方依赖）。

覆盖能力：
1. 进程枚举      ``CreateToolhelp32Snapshot`` + ``Process32FirstW/NextW``
2. 工作集内存    ``GetProcessMemoryInfo``（psapi，退路 K32GetProcessMemoryInfo）
3. 可执行路径    ``QueryFullProcessImageNameW``
4. 创建时间      ``GetProcessTimes``（PID 复用防护）
5. 可见窗口 PID  ``EnumWindows`` + ``IsWindowVisible`` + ``GetWindowTextLengthW``
6. 命令行        ``NtQueryInformationProcess`` → PEB → ``RTL_USER_PROCESS_PARAMETERS``
                 → ``ReadProcessMemory``（失败一律降级为空串，绝不抛出）
7. 终止进程      ``OpenProcess`` + ``TerminateProcess``（**只按 PID 逐个操作**）
8. 压缩工作集    ``K32EmptyWorkingSet``（退路 ``SetProcessWorkingSetSize(h, -1, -1)``）

安全约定（本模块强制执行）：
- 所有 ``restype`` / ``argtypes`` 显式声明，64 位句柄用 ``c_void_p``，避免被截断成 32 位
  导致「假成功」。
- 不提供任何按映像名批量终止的接口：调用方必须传入已确认的 PID。
- 终止前校验可执行路径与创建时间；不一致视为 PID 已被复用，直接跳过。
"""

from __future__ import annotations

import ctypes
import logging
import os
from ctypes import wintypes
from typing import Dict, List, Optional, Sequence, Set, Tuple

from . import logic
from .model import AnalyzedProc, ProcInfo

LOGGER = logging.getLogger(__name__)

HANDLE = wintypes.HANDLE
DWORD = wintypes.DWORD
BOOL = wintypes.BOOL
LONG = wintypes.LONG
ULONG = wintypes.ULONG
UINT = wintypes.UINT
SIZE_T = ctypes.c_size_t
LPVOID = ctypes.c_void_p

# ---------------------------------------------------------------- 常量
TH32CS_SNAPPROCESS = 0x00000002
PROCESS_TERMINATE = 0x0001
PROCESS_VM_READ = 0x0010          # 读取 PEB / 命令行必需（PROCESS_QUERY_LIMITED_INFORMATION 不含此权限）
PROCESS_SET_QUOTA = 0x0100
PROCESS_QUERY_INFORMATION = 0x0400
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
MAX_PATH = 260
PATH_BUFFER_SIZE = 1024

#: NTSTATUS 成功
STATUS_SUCCESS = 0
#: ProcessBasicInformation
PROCESS_BASIC_INFORMATION_CLASS = 0

#: PEB->ProcessParameters 偏移（x64 / x86 都是 0x20）
PEB_PROCESS_PARAMETERS_OFFSET = 0x20
#: RTL_USER_PROCESS_PARAMETERS->CommandLine 偏移（x64 0x70 / x86 0x40）
CMDLINE_OFFSET_X64 = 0x70
CMDLINE_OFFSET_X86 = 0x40
#: 命令行最大合理长度（字符），超过即认为读到脏数据
MAX_CMDLINE_CHARS = 16384

_ERROR_TEXT: Dict[int, str] = {
    5: "拒绝访问（该进程可能需要管理员权限）",
    6: "句柄无效",
    87: "参数错误",
    1168: "找不到元素（进程可能已退出）",
}

# ---------------------------------------------------------------- DLL
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)
ntdll = ctypes.WinDLL("ntdll", use_last_error=True)
try:
    psapi: Optional[ctypes.WinDLL] = ctypes.WinDLL("psapi", use_last_error=True)
except OSError:  # pragma: no cover - 极老系统才会缺失
    psapi = None


# ---------------------------------------------------------------- 结构体
class PROCESSENTRY32W(ctypes.Structure):
    """PROCESSENTRY32W（进程快照条目）。"""

    _fields_ = [
        ("dwSize", DWORD),
        ("cntUsage", DWORD),
        ("th32ProcessID", DWORD),
        ("th32DefaultHeapID", SIZE_T),
        ("th32ModuleID", DWORD),
        ("cntThreads", DWORD),
        ("th32ParentProcessID", DWORD),
        ("pcPriClassBase", LONG),
        ("dwFlags", DWORD),
        ("szExeFile", wintypes.WCHAR * MAX_PATH),
    ]


class PROCESS_MEMORY_COUNTERS_EX(ctypes.Structure):
    """PROCESS_MEMORY_COUNTERS_EX（含 PrivateUsage）。"""

    _fields_ = [
        ("cb", DWORD),
        ("PageFaultCount", DWORD),
        ("PeakWorkingSetSize", SIZE_T),
        ("WorkingSetSize", SIZE_T),
        ("QuotaPeakPagedPoolUsage", SIZE_T),
        ("QuotaPagedPoolUsage", SIZE_T),
        ("QuotaPeakNonPagedPoolUsage", SIZE_T),
        ("QuotaNonPagedPoolUsage", SIZE_T),
        ("PagefileUsage", SIZE_T),
        ("PeakPagefileUsage", SIZE_T),
        ("PrivateUsage", SIZE_T),
    ]


class PROCESS_BASIC_INFORMATION(ctypes.Structure):
    """PROCESS_BASIC_INFORMATION（NtQueryInformationProcess 输出）。"""

    _fields_ = [
        ("Reserved1", LPVOID),
        ("PebBaseAddress", LPVOID),
        ("Reserved2", LPVOID * 2),
        ("UniqueProcessId", LPVOID),
        ("Reserved3", LPVOID),
    ]


class UNICODE_STRING(ctypes.Structure):
    """UNICODE_STRING（长度以字节计）。"""

    _fields_ = [
        ("Length", wintypes.USHORT),
        ("MaximumLength", wintypes.USHORT),
        ("Buffer", LPVOID),
    ]


# ---------------------------------------------------------------- 函数原型
kernel32.CreateToolhelp32Snapshot.argtypes = [DWORD, DWORD]
kernel32.CreateToolhelp32Snapshot.restype = HANDLE

kernel32.Process32FirstW.argtypes = [HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32FirstW.restype = BOOL
kernel32.Process32NextW.argtypes = [HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32NextW.restype = BOOL

kernel32.OpenProcess.argtypes = [DWORD, BOOL, DWORD]
kernel32.OpenProcess.restype = HANDLE
kernel32.CloseHandle.argtypes = [HANDLE]
kernel32.CloseHandle.restype = BOOL

kernel32.QueryFullProcessImageNameW.argtypes = [HANDLE, DWORD, wintypes.LPWSTR, ctypes.POINTER(DWORD)]
kernel32.QueryFullProcessImageNameW.restype = BOOL

kernel32.GetProcessTimes.argtypes = [
    HANDLE,
    ctypes.POINTER(wintypes.FILETIME),
    ctypes.POINTER(wintypes.FILETIME),
    ctypes.POINTER(wintypes.FILETIME),
    ctypes.POINTER(wintypes.FILETIME),
]
kernel32.GetProcessTimes.restype = BOOL

kernel32.TerminateProcess.argtypes = [HANDLE, UINT]
kernel32.TerminateProcess.restype = BOOL

kernel32.ReadProcessMemory.argtypes = [
    HANDLE,
    LPVOID,
    LPVOID,
    SIZE_T,
    ctypes.POINTER(SIZE_T),
]
kernel32.ReadProcessMemory.restype = BOOL

kernel32.SetProcessWorkingSetSize.argtypes = [HANDLE, SIZE_T, SIZE_T]
kernel32.SetProcessWorkingSetSize.restype = BOOL

ntdll.NtQueryInformationProcess.argtypes = [
    HANDLE,
    ULONG,
    ctypes.POINTER(PROCESS_BASIC_INFORMATION),
    ULONG,
    ctypes.POINTER(ULONG),
]
ntdll.NtQueryInformationProcess.restype = LONG

WNDENUMPROC = ctypes.WINFUNCTYPE(BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
user32.EnumWindows.restype = BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = BOOL
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextLengthW.restype = ctypes.c_int
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(DWORD)]
user32.GetWindowThreadProcessId.restype = DWORD


def _resolve_memory_info():
    """定位 GetProcessMemoryInfo（psapi 优先，内核导出退路）。"""
    for library, name in ((psapi, "GetProcessMemoryInfo"), (kernel32, "K32GetProcessMemoryInfo")):
        if library is None:
            continue
        try:
            function = getattr(library, name)
        except AttributeError:
            continue
        function.argtypes = [HANDLE, ctypes.POINTER(PROCESS_MEMORY_COUNTERS_EX), DWORD]
        function.restype = BOOL
        return function
    return None


def _resolve_empty_working_set():
    """定位 EmptyWorkingSet（K32EmptyWorkingSet 优先）。"""
    for library, name in ((kernel32, "K32EmptyWorkingSet"), (psapi, "EmptyWorkingSet")):
        if library is None:
            continue
        try:
            function = getattr(library, name)
        except AttributeError:
            continue
        function.argtypes = [HANDLE]
        function.restype = BOOL
        return function
    return None


_MEMORY_INFO = _resolve_memory_info()
_EMPTY_WORKING_SET = _resolve_empty_working_set()


# ---------------------------------------------------------------- 基础工具
def _error_message(prefix: str) -> str:
    """拼接 Windows 错误码说明（必须紧跟失败的 API 调用）。"""
    code = ctypes.get_last_error()
    detail = _ERROR_TEXT.get(code, "")
    if detail:
        return f"{prefix}（错误码 {code}：{detail}）"
    return f"{prefix}（错误码 {code}）"


def _open_for_details(pid: int) -> Optional[int]:
    """打开「读详情」用的句柄：优先带 VM_READ（能读命令行），失败再降级。

    降级后仍可拿到内存 / 路径 / 创建时间，只是命令行读不到（分类按名称兜底）。
    """
    handle = _open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)
    if handle is not None:
        return handle
    return _open(pid, PROCESS_QUERY_LIMITED_INFORMATION)


def _open(pid: int, access: int) -> Optional[int]:
    """打开进程句柄；失败返回 None。"""
    try:
        handle = kernel32.OpenProcess(access, False, int(pid))
    except (OSError, ctypes.ArgumentError):  # pragma: no cover - 参数异常保护
        LOGGER.debug("OpenProcess 异常 pid=%s", pid, exc_info=True)
        return None
    return int(handle) if handle else None


def _close(handle: Optional[int]) -> None:
    """关闭句柄，忽略失败。"""
    if handle:
        try:
            kernel32.CloseHandle(handle)
        except OSError:  # pragma: no cover
            LOGGER.debug("CloseHandle 失败 handle=%s", handle, exc_info=True)


def _voidp(obj) -> LPVOID:
    """把 ctypes 对象转换成 ``void*`` 实参（避免 byref 与 c_void_p 的兼容问题）。"""
    return ctypes.cast(ctypes.pointer(obj), LPVOID)


def _filetime_to_epoch(value: wintypes.FILETIME) -> float:
    """FILETIME（1601 起 100ns 计数）→ Unix 时间戳。"""
    ticks = (int(value.dwHighDateTime) << 32) | int(value.dwLowDateTime)
    if ticks <= 0:
        return 0.0
    return ticks / 10_000_000.0 - 11644473600.0


# ---------------------------------------------------------------- 1. 枚举
def enum_processes() -> List[ProcInfo]:
    """枚举全部进程的 PID / 父 PID / 映像名（不打开进程句柄，速度很快）。"""
    procs: List[ProcInfo] = []
    snapshot = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snapshot or snapshot == INVALID_HANDLE_VALUE:
        LOGGER.warning("CreateToolhelp32Snapshot 失败：%s", ctypes.get_last_error())
        return procs
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        if not kernel32.Process32FirstW(snapshot, ctypes.byref(entry)):
            LOGGER.warning("Process32FirstW 失败：%s", ctypes.get_last_error())
            return procs
        while True:
            procs.append(
                ProcInfo(
                    pid=int(entry.th32ProcessID),
                    ppid=int(entry.th32ParentProcessID),
                    name=str(entry.szExeFile),
                )
            )
            if not kernel32.Process32NextW(snapshot, ctypes.byref(entry)):
                break
    finally:
        kernel32.CloseHandle(snapshot)
    return procs


# ---------------------------------------------------------------- 2~4, 6. 详情
def _query_memory_mb(handle: int) -> float:
    """工作集内存（MB）。"""
    if _MEMORY_INFO is None:
        return 0.0
    counters = PROCESS_MEMORY_COUNTERS_EX()
    counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS_EX)
    if not _MEMORY_INFO(handle, ctypes.byref(counters), counters.cb):
        return 0.0
    return float(counters.WorkingSetSize) / (1024.0 * 1024.0)


def _query_path(handle: int) -> str:
    """可执行文件完整路径；失败返回空串。"""
    buffer = ctypes.create_unicode_buffer(PATH_BUFFER_SIZE)
    size = DWORD(PATH_BUFFER_SIZE)
    if not kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
        return ""
    return buffer.value


def _query_create_time(handle: int) -> float:
    """进程创建时间（Unix 时间戳）；失败返回 0。"""
    created = wintypes.FILETIME()
    exited = wintypes.FILETIME()
    kernel = wintypes.FILETIME()
    user = wintypes.FILETIME()
    ok = kernel32.GetProcessTimes(
        handle,
        ctypes.byref(created),
        ctypes.byref(exited),
        ctypes.byref(kernel),
        ctypes.byref(user),
    )
    if not ok:
        return 0.0
    return _filetime_to_epoch(created)


def _read_memory(handle: int, address: int, obj, size: int) -> bool:
    """从目标进程读取 ``size`` 字节到 ctypes 对象 ``obj``。"""
    if not address or size <= 0:
        return False
    read = SIZE_T(0)
    ok = kernel32.ReadProcessMemory(
        handle, LPVOID(address), _voidp(obj), SIZE_T(size), ctypes.byref(read)
    )
    return bool(ok) and int(read.value) == int(size)


def _read_unicode_string(handle: int, address: int) -> str:
    """读取一个 UNICODE_STRING 指向的字符串内容。"""
    us = UNICODE_STRING()
    if not _read_memory(handle, address, us, ctypes.sizeof(UNICODE_STRING)):
        return ""
    length = int(us.Length)
    if length <= 0 or length % 2 != 0 or length > MAX_CMDLINE_CHARS * 2:
        return ""
    buffer = ctypes.create_string_buffer(length)
    if not _read_memory(handle, int(us.Buffer or 0), buffer, length):
        return ""
    return buffer.raw[:length].decode("utf-16-le", errors="ignore")


def _looks_like_cmdline(text: str) -> bool:
    """粗校验：避免把脏内存解码成「命令行」。"""
    if not text or len(text) < 3 or len(text) > MAX_CMDLINE_CHARS:
        return False
    for char in text:
        if ord(char) < 32 and char not in "\t":
            return False
    return ".exe" in text.lower()


def process_cmdline(handle: int) -> str:
    """读取进程命令行；任何失败（权限/跨位数/结构不符）都降级为空串。

    实现路径：``NtQueryInformationProcess(ProcessBasicInformation)`` 取 PEB →
    读 ``PEB->ProcessParameters`` → 读 ``CommandLine``（UNICODE_STRING）→
    ``ReadProcessMemory`` 取字符数据。会依次尝试 x64 / x86 两种偏移布局。
    """
    try:
        info = PROCESS_BASIC_INFORMATION()
        returned = ULONG(0)
        status = ntdll.NtQueryInformationProcess(
            handle,
            PROCESS_BASIC_INFORMATION_CLASS,
            ctypes.byref(info),
            ctypes.sizeof(PROCESS_BASIC_INFORMATION),
            ctypes.byref(returned),
        )
        if status != STATUS_SUCCESS:
            return ""
        peb = int(info.PebBaseAddress or 0)
        if not peb:
            return ""

        pointer = LPVOID()
        if not _read_memory(
            handle,
            peb + PEB_PROCESS_PARAMETERS_OFFSET,
            pointer,
            ctypes.sizeof(LPVOID),
        ):
            return ""
        parameters = int(pointer.value or 0)
        if not parameters:
            return ""

        for offset in (CMDLINE_OFFSET_X64, CMDLINE_OFFSET_X86):
            text = _read_unicode_string(handle, parameters + offset)
            if _looks_like_cmdline(text):
                return text
        return ""
    except Exception:  # noqa: BLE001 - 命令行属于「尽力而为」，绝不影响刷新
        LOGGER.debug("读取命令行失败", exc_info=True)
        return ""


def fill_details(procs: Sequence[ProcInfo], pids: Optional[Set[int]] = None) -> None:
    """为指定 PID 的进程补齐内存 / 路径 / 创建时间 / 命令行（就地修改）。

    Args:
        procs: 进程列表（会被就地修改）。
        pids: 需要补详情的 PID 集合；None 表示全部。
    """
    wanted = set(pids) if pids is not None else {proc.pid for proc in procs}
    for proc in procs:
        if proc.pid not in wanted:
            continue
        handle = _open_for_details(proc.pid)
        if handle is None:
            LOGGER.debug("OpenProcess 失败 pid=%s err=%s", proc.pid, ctypes.get_last_error())
            continue
        try:
            proc.memory_mb = _query_memory_mb(handle)
            proc.exe_path = _query_path(handle)
            proc.create_time = _query_create_time(handle)
            proc.cmdline = process_cmdline(handle)
        except Exception:  # noqa: BLE001 - 单个进程异常不影响整体
            LOGGER.debug("读取进程详情失败 pid=%s", proc.pid, exc_info=True)
        finally:
            _close(handle)


def query_cmdline(pid: int) -> str:
    """按 PID 读取命令行（调试用）。"""
    handle = _open_for_details(pid)
    if handle is None:
        return ""
    try:
        return process_cmdline(handle)
    finally:
        _close(handle)


# ---------------------------------------------------------------- 5. 窗口
def visible_window_pids() -> Set[int]:
    """返回「拥有可见且带标题的顶层窗口」的 PID 集合。"""
    pids: Set[int] = set()

    def _callback(hwnd, _lparam):  # noqa: ANN001 - ctypes 回调签名固定
        try:
            if not user32.IsWindowVisible(hwnd):
                return True
            if user32.GetWindowTextLengthW(hwnd) <= 0:
                return True
            pid = DWORD(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value:
                pids.add(int(pid.value))
        except Exception:  # noqa: BLE001
            LOGGER.debug("枚举窗口回调异常", exc_info=True)
        return True

    try:
        user32.EnumWindows(WNDENUMPROC(_callback), 0)
    except Exception:  # noqa: BLE001
        LOGGER.exception("EnumWindows 失败")
    return pids


# ---------------------------------------------------------------- 7. 终止
def terminate_process(
    pid: int,
    expected_path: str = "",
    expected_create_time: float = 0.0,
) -> Tuple[bool, str]:
    """终止单个进程（带 PID 复用校验）。

    Args:
        pid: 目标 PID（必须是已由用户确认的具体进程）。
        expected_path: 快照时的可执行路径；不一致视为 PID 被复用，跳过。
        expected_create_time: 快照时的创建时间（秒）；不一致则跳过。

    Returns:
        ``(是否成功, 说明)``。
    """
    handle = _open(pid, PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION)
    if handle is None:
        return False, _error_message("OpenProcess 失败")
    try:
        if expected_path:
            actual_path = _query_path(handle)
            if actual_path and os.path.normcase(actual_path) != os.path.normcase(expected_path):
                return False, "PID 已被复用（路径不一致），已跳过"
        if expected_create_time > 0:
            actual_time = _query_create_time(handle)
            if actual_time > 0 and abs(actual_time - expected_create_time) > 0.5:
                return False, "PID 已被复用（创建时间不一致），已跳过"
        if not kernel32.TerminateProcess(handle, 1):
            return False, _error_message("TerminateProcess 失败")
        return True, "已结束"
    finally:
        _close(handle)


# ---------------------------------------------------------------- 8. 压缩工作集
def compress_working_set(pid: int) -> Tuple[bool, str]:
    """把进程工作集换出到页面文件（不结束进程）。

    Returns:
        ``(是否成功, 说明)``。
    """
    handle = _open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA)
    if handle is None:
        return False, _error_message("OpenProcess 失败")
    try:
        if _EMPTY_WORKING_SET is not None:
            if _EMPTY_WORKING_SET(handle):
                return True, "已压缩工作集"
            return False, _error_message("K32EmptyWorkingSet 失败")
        if kernel32.SetProcessWorkingSetSize(handle, SIZE_T(-1), SIZE_T(-1)):
            return True, "已压缩工作集（回退 API）"
        return False, _error_message("SetProcessWorkingSetSize 失败")
    finally:
        _close(handle)


# ---------------------------------------------------------------- 编排
def collect_analysis(
    target_names: Sequence[str],
    extra_names: Sequence[str],
    self_pid: int,
    root_dir: str = "",
) -> Tuple[List[ProcInfo], List[AnalyzedProc]]:
    """一次完整快照 + 分析（自检与界面共用，保证两条路径行为一致）。"""
    raw = enum_processes()
    wanted = logic.candidate_pids(raw, target_names) | logic.candidate_pids(raw, extra_names)
    fill_details(raw, wanted)
    window_pids = visible_window_pids()
    resolved_root = root_dir or logic.detect_root_dir(raw, target_names)
    items = logic.analyze(
        raw,
        window_pids,
        self_pid,
        resolved_root,
        target_names=target_names,
        extra_names=extra_names,
    )
    return raw, items

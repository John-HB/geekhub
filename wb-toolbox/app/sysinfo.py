"""系统级内存 / CPU 概览。

实现方式：
- 物理内存：``GlobalMemoryStatusEx``
- CPU 使用率：``GetSystemTimes`` 两次采样求差值

全部使用标准库 + ctypes，无第三方依赖。
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
from dataclasses import dataclass
from typing import Optional, Tuple

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)


class _MEMORYSTATUSEX(ctypes.Structure):
    """Windows MEMORYSTATUSEX 结构体。"""

    _fields_ = [
        ("dwLength", wintypes.DWORD),
        ("dwMemoryLoad", wintypes.DWORD),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


kernel32.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(_MEMORYSTATUSEX)]
kernel32.GlobalMemoryStatusEx.restype = wintypes.BOOL

kernel32.GetSystemTimes.argtypes = [
    ctypes.POINTER(wintypes.FILETIME),
    ctypes.POINTER(wintypes.FILETIME),
    ctypes.POINTER(wintypes.FILETIME),
]
kernel32.GetSystemTimes.restype = wintypes.BOOL

_MB = 1024.0 * 1024.0


@dataclass
class MemoryInfo:
    """物理内存快照（单位 MB）。"""

    total_mb: float = 0.0
    avail_mb: float = 0.0
    percent: float = 0.0


def memory_info() -> MemoryInfo:
    """读取当前系统物理内存使用情况。失败时返回全 0（调用方需容忍）。"""
    status = _MEMORYSTATUSEX()
    status.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
    if not kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return MemoryInfo()
    total_mb = status.ullTotalPhys / _MB
    avail_mb = status.ullAvailPhys / _MB
    return MemoryInfo(
        total_mb=round(total_mb, 1),
        avail_mb=round(avail_mb, 1),
        percent=float(status.dwMemoryLoad),
    )


def available_mb() -> float:
    """当前可用物理内存（MB），用于「优化前后」差值计算。"""
    return memory_info().avail_mb


def _filetime_value(value: wintypes.FILETIME) -> int:
    """把 FILETIME 转成 64 位整数计数。"""
    return (int(value.dwHighDateTime) << 32) | int(value.dwLowDateTime)


class CpuSampler:
    """基于 GetSystemTimes 差值的 CPU 使用率采样器（非阻塞、无需后台线程）。"""

    def __init__(self) -> None:
        self._prev: Optional[Tuple[int, int, int]] = self._read()

    @staticmethod
    def _read() -> Optional[Tuple[int, int, int]]:
        idle = wintypes.FILETIME()
        kernel = wintypes.FILETIME()
        user = wintypes.FILETIME()
        ok = kernel32.GetSystemTimes(
            ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)
        )
        if not ok:
            return None
        return (_filetime_value(idle), _filetime_value(kernel), _filetime_value(user))

    def sample(self) -> float:
        """返回自上次采样以来的 CPU 使用率（0~100）。"""
        current = self._read()
        if current is None:
            return 0.0
        if self._prev is None:
            self._prev = current
            return 0.0
        idle_delta = current[0] - self._prev[0]
        kernel_delta = current[1] - self._prev[1]
        user_delta = current[2] - self._prev[2]
        self._prev = current
        total = kernel_delta + user_delta
        if total <= 0:
            return 0.0
        busy = total - idle_delta
        if busy < 0:
            busy = 0
        return max(0.0, min(100.0, busy * 100.0 / total))

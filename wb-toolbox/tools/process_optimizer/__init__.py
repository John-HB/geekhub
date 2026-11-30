"""「进程与内存」工具包。

模块职责：
- ``model``     : 数据模型（ProcInfo / AnalyzedProc）
- ``logic``     : 纯函数（建树 / 分类 / 保护判定 / 默认勾选），不接触 Win32
- ``winproc``   : ctypes 封装的 Win32 能力（枚举 / 内存 / 路径 / 窗口 / 终止）
- ``tool``      : 界面与交互
"""

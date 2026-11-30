# 极客工具箱 · GeekToolbox

Windows 桌面**悬浮式插件工具箱**，已打包成真正的 exe（不需要装 Python）。

**运行**：双击 `dist\极客工具箱.exe`（或 `启动工具箱.bat`）。桌面上出现一个显示内存占用百分比的**圆形悬浮球**，点击展开**矩形面板**。

- 悬浮球（圆形，带内存进度环）置顶、可拖动；点击展开成**圆形面板**，圆内是插件图标栏和工具界面
- 圆形靠 Windows 透明色键实现：圆外区域鼠标会穿透到桌面/其他窗口，圆内正常操作
- 右键悬浮球或面板：显示/隐藏、重新加载插件、退出
- 内置插件：**进程优化** —— 在「不退出 WorkBuddy 主程序」的前提下释放内存，支持全选/仅低风险
- **新增工具不用改源码、不用编译**：见 `插件开发说明.md`

- 纯 Python 标准库 + `ctypes` 调 Win32 API，**零第三方依赖**（不需要 pip install，psutil 也不用了）。
- 已在 Windows 11 + Python 3.14.3 + tkinter 8.6 验证。

---

## 1. 启动方式

- 双击 `启动工具箱.bat`（优先 `pythonw`，无控制台窗口；找不到则退回 `python`）。
- 或命令行：`python main.py`
- 自检（不开界面，QA 用）：`python main.py --selftest`
- 自检 JSON（便于回归比对）：`python main.py --selftest --json`
- 版本：`python main.py --version`

## 2. 为什么不能直接结束 WorkBuddy.exe

实测 WorkBuddy 是 Electron 应用：同时存在 **9 个 `WorkBuddy.exe`**（主进程 / 渲染进程 / GPU 进程 /
utility 进程，**映像名完全相同**）和 **4 个 `node.exe`**，合计约 1.7 GB 工作集。

`taskkill /IM WorkBuddy.exe` 这类按映像名批量结束，一定会杀掉承载窗口的进程 → 整个应用直接退出。
因此本工具**从不按名字杀进程**，判定顺序是：

1. **进程树**：同映像名集合里，父进程不在该集合内的即「树根」= Electron 主进程；
2. **窗口归属**：拥有可见顶层窗口的进程 = 界面进程；
3. **目录白名单**：可执行路径必须位于 WorkBuddy 安装目录下；
   `node.exe` 等多来源进程额外要求「沿 PPID 上溯能到树根」；
4. **自身进程链**：工具箱自己及其父链一律保护。

所有终止操作都只针对「用户勾选 + 二次确认 + 执行前 PID 复用校验通过」的具体 PID。

## 3. 两种优化方案

| 方案 | 做什么 | 特点 |
|---|---|---|
| **A 轻量优化 · 压缩工作集** | 对勾选进程调用 `K32EmptyWorkingSet`，把物理页换出到页面文件 | 不结束任何进程，内存**立刻**下降；进程再次访问时会重新占用，属临时缓解，不改变进程数量 |
| **B 结束后台进程（保留应用）** | 只终止勾选项，保护项强制跳过 | 数量真正减少；部分后台服务会被 Electron 自动重建（5 秒后工具会提示） |

执行结果示例：`已结束 3 个后台进程，系统可用内存 +412 MB` /
`已压缩 5 个进程工作集，可用内存 +318 MB`。

### 两套独立选择集（重要）

方案 A 与方案 B **各自维护一份勾选集合**，互不影响：

- 方案 A 默认**全选**可操作且未被保护的进程（压缩不结束进程，损失极小）；
- 方案 B 默认只勾低风险且已识别的进程（通常只有崩溃上报），避免误杀；
- 工具条上的蓝色/红色提示会写明「当前选择适用于：轻量优化（不结束进程）」或
  「当前选择适用于：结束后台进程」，切换按钮时按该模式自己的默认集重置勾选，
  并在状态栏提示「已按「…」重置勾选」；
- 因此「为压缩全选」不会让「结束后台进程」变成一键结束 13 个进程。

窗口窄到 900px 时提示会自动降级为「轻量优化｜已选 15 项·1.1G」，保证不被裁切；
被排除的无关进程数量常驻显示在底部状态栏。

## 4. 进程分类与风险

| 类型 | 判定依据 | 风险 | 影响 |
|---|---|---|---|
| 主进程 | 进程树根 | 保护 | 结束即整个应用退出 |
| 界面进程 | 拥有可见顶层窗口 | 保护 | 黑屏 / 界面消失 |
| 渲染进程(界面) | `--type=renderer` 且内存 ≥ 500MB（表格显示名） | 中 | 界面内容区会重载，未发送的输入可能丢失；确认框额外红字告警 |
| 渲染进程(无窗口) | `--type=renderer` | 中 | 界面内容区会重载，未发送的输入可能丢失 |
| GPU 进程 | `--type=gpu-process` | 中 | 界面短暂卡顿/闪烁，通常自动重建 |
| 网络服务 | `--type=utility` + `network.mojom.NetworkService` | 高 | AI 请求/网络短暂中断 |
| 其他 utility | `--type=utility` | 中 | 对应子服务重建 |
| 崩溃上报 | `--type=crashpad-handler` | 低 | 仅影响崩溃转储 |
| 后台服务 | `node.exe` 且为树后代；或 WorkBuddy.exe 承载的 Node 子服务 | 中 | 对应 MCP/技能服务中断，重开应用可恢复 |
| 未知 | 其他 | 低 | 未识别，**禁止操作**（勾选列显示 `–`，点击无效，不默认勾选） |

默认勾选规则：

- 方案 A（压缩）：`可操作 + 未保护 + 类型已识别` → 通常全选 13~15 项、约 1~2 GB；
- 方案 B（结束）：`低风险 + 未保护 + 类型已识别` → 通常只有崩溃上报进程。


## 5. 目录结构

```
wb-toolbox/
├─ 启动工具箱.bat          # 双击启动（纯 ASCII + chcp 65001）
├─ main.py                 # 入口：--selftest / --version / GUI
├─ app/
│  ├─ theme.py             # 颜色/字体/尺寸常量 + ttk 样式
│  ├─ shell.py             # 主窗口：顶栏 + 左侧导航 + 内容区 + 状态栏
│  ├─ toolbox.py           # 工具注册表/插件发现 + Settings 配置读写
│  ├─ widgets.py           # 圆角卡片、扁平按钮、风险徽章、指标卡
│  └─ sysinfo.py           # 全局内存（GlobalMemoryStatusEx）/ CPU（GetSystemTimes）
├─ tools/
│  └─ process_optimizer/
│     ├─ model.py          # ProcInfo / AnalyzedProc
│     ├─ logic.py          # 纯函数：建树/分类/保护/默认勾选（可单测，不碰 Win32）
│     ├─ winproc.py        # ctypes Win32 封装（枚举/内存/路径/命令行/窗口/终止/压缩）
│     └─ tool.py           # 该工具的界面与交互
├─ config/settings.json    # 用户配置（受保护进程名、额外进程名、窗口尺寸）
├─ logs/app.log            # 运行日志（UTF-8，按天滚动，保留 14 天）
└─ README.md
```

## 6. 配置说明（`config/settings.json`）

```json
{
  "window": { "width": 1080, "height": 680, "min_width": 900, "min_height": 560 },
  "process_optimizer": {
    "target_names": ["WorkBuddy.exe"],
    "extra_names": ["node.exe"],
    "root_dir": "",
    "protect_pids": [],
    "ui_clock_ms": 2000
  }
}
```

- `target_names`：目标主程序映像名（换应用只改这里）。
- `extra_names`：允许作为「树后代」一并纳管的额外进程名（不要求位于安装目录下）。
- `root_dir`：目录白名单，留空则自动从主进程可执行路径推导。
- `protect_pids`：额外强制保护的 PID（即使勾选也跳过）。
- `ui_clock_ms`：**顶栏时钟（内存条）**的刷新间隔，单位毫秒，默认 2000；
  它只驱动顶栏内存条，不驱动进程表（进程表刷新按「刷新」按钮或操作后自动进行）。
  缺键 / 非法值时自动回退默认值，不会因为改配置而崩溃。

## 7. 如何新增一个工具

1. 在 `tools/` 下建包，例如 `tools/disk_cleanup/`，加 `__init__.py`；
2. 写 `tool.py`，导出 `TOOL_SPEC`：

```python
import tkinter as tk
from app.toolbox import ToolSpec

class DiskCleanupTool(tk.Frame):
    def __init__(self, parent, shell):
        super().__init__(parent, bg="#F4F6FA")
        # shell.settings / shell.set_status(...) / shell.set_updated(...) 均可直接用

def create_tool(parent, shell):
    return DiskCleanupTool(parent, shell)

TOOL_SPEC = ToolSpec(
    tool_id="disk_cleanup", name="磁盘清理", desc="清理临时文件",
    icon="🧹", group="维护", available=True, planned=False, factory=create_tool,
)
```

3. 重启工具箱即可 —— `app/toolbox.py` 会自动扫描 `tools/*/tool.py`；
4. 若工具还没做好，把 `available` 设为 `False`、`planned=True`，导航里会灰显为「规划中」。

## 8. 已知限制

- **命令行读取可能失败**：读 PEB 需要 `PROCESS_VM_READ`。若目标进程以更高权限运行（管理员进程）或
  位数不匹配，命令行会降级为空串，此时分类按映像名兜底（表现为更多「未知/后台服务」项，风险只会更保守）。
- **窗口探测基于可见顶层窗口 + 非空标题**，个别应用的无标题窗口不会被识别为界面进程；此时仍受
  「进程树根保护」兜底，但请以主进程为界谨慎操作。
- **压缩工作集是临时缓解**：内存会被系统在进程再次访问时重新占用，不减少进程数量。
- **不做提权**：以普通权限运行时，对其他用户/管理员进程的终止会返回「拒绝访问（错误码 5）」，
  工具会逐个回报失败原因而不是整体失败。

## 9. 安全设计清单

- 不提供任何按映像名批量结束的代码路径，只按 PID 逐个 `TerminateProcess`；
- 主进程 / 界面进程 / 工具箱自身进程链 → 复选框禁用，点击无效（显示 🔒）；
- **未识别类型（未知）→ 禁止操作**：勾选列显示 `–`、点击无效并提示「未识别类型，不支持操作」，
  同时在执行队列里二次过滤（即使界面状态被污染也不会执行）；
- **两套独立选择集**：压缩与结束各一份勾选集合，切换模式按该模式默认集重置，避免误点；
- 结束前弹出模态确认框，逐条列出 进程名 / PID / 类型 / 内存 / 影响，默认焦点在「取消」；
  若包含 ≥500MB 的界面渲染进程，额外加一行加粗红字告警；
- 执行前重新读取 PID 的可执行路径与创建时间，与快照不一致即跳过（PID 复用防护）；
- 每次操作写入 `logs/app.log`（时间 / PID / 名称 / 结果 / 错误码）；
- 5 秒后复查：同类后台进程数量回升即提示「后台服务已自动重建（Electron 行为）」。

## 10. 回归测试

```bash
python -m unittest discover -s tests -t .   # 118 个用例（含真实进程快照/压缩/前端护栏）
python tests/gui_smoke.py                   # GUI 冒烟（真实开窗 + 截图 + 交互断言）
python main.py --selftest --json            # 机器可读快照，便于比对回归
```

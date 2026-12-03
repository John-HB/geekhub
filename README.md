# GeekHub · 工具聚合平台 + 桌面宠物

一个美观、可扩展的 Windows 桌面工具主壳，带 Live2D 桌面宠物与养成系统。

## 下载

| 方式 | 适合 | 说明 |
|---|---|---|
| **运行包**（推荐） | 只想直接用 | 到 [Releases](../../releases) 下载 `GeekHub-Windows-x64.zip`（约 355MB，内置 5 个精选模型），解压双击 `GeekHub.exe`，**免安装、免编译** |
| **源码** | 想自己改 / 编译 | `git clone` 本仓库，按下方「从源码编译」步骤操作 |

> **基础包 + 在线扩展**架构：运行包只含基础壳与 5 个精选模型（Mao / Hiyori / Haru / Rice / Wanko），其余 200+ 模型在软件内「模型市场 → GeekHub 精选库」按需下载；400+ 工具在「工具市场」按需安装；代码更新在「设置 → 检查更新」一键拉取，**不需要重新下载安装包**。

## 更新日志

每次功能修改都记录在 [CHANGELOG.md](CHANGELOG.md)，软件内「设置 → 软件更新」每 1 小时自动检查一次，发现新版本会弹窗提醒并显示红点角标，点一下即可增量更新（只下载变化的文件）。

## 从源码编译（另一台电脑）

```bash
git clone https://github.com/John-HB/GeekHub.git
cd GeekHub
npm install          # 自动执行 postinstall，把 models/ 同步到代码目录
npm start            # 开发模式运行
npm run build        # 打包 exe → release/GeekHub/
```

只要能跑 `npm install`，模型会自动就位，**无需手动搬运文件**。

## 源码目录结构

代码 / 工具 / 模型三分区：

```
GeekHub/
├── src/                  # ① 代码：Electron 主进程 + 渲染层
├── wb-toolbox/           # ② 工具箱：Python + tkinter（进程与内存优化等）
├── models/               # ③ 模型：200+ Live2D 角色（约 450MB）
├── scripts/
│   └── sync-models.js    #   npm install 时把 models/ 同步到 src/renderer/assets/live2d/
├── package.json
└── README.md
```

> `src/renderer/assets/live2d/` 是 `models/` 的同步副本，由 `npm install` 自动生成，不入库。

---

一个美观、可扩展的 Windows 桌面工具主壳。它本身不实现具体功能，只负责**容纳、分类、搜索和启动**你的各类工具程序。

> 信息架构参考 EnergyStorageDevTool 的多板块 / 多 tab 组织形式，但视觉与业务完全独立。

## 一、运行

```
release/GeekHub/启动GeekHub.bat    ← 双击这个（推荐）
release/GeekHub/GeekHub.exe        ← 主程序本体（绿色版，免安装）
```

整个 `release/GeekHub/` 文件夹可直接拷贝到任何 Windows 机器使用，无需安装。
工具放在 `release/GeekHub/resources/tools/` 下。

开发模式：

```bash
npm install
env -u ELECTRON_RUN_AS_NODE npx electron .   # Windows 下需清掉该环境变量
```

## 二、桌面悬浮 + 托盘（参考 EnergyStorageDevTool 的桌宠交互）

- **Live2D 少女（默认模式）**：Live2D 建模角色，动漫级渲染（Cubism Core + pixi-live2d-display，支持 Cubism 2 + 3/4 双代模型，共 200+ 个角色约 450MB）
  - **修炼境界系统**：10+ 套动漫体系可切换（斗破苍穹、斗罗大陆、仙逆、剑来·练气士/武夫、凡人修仙等），切换时进度完全对应；三年慢速养成，越往后越难
  - **预览选择器**：托盘/球右键菜单「选择桌宠…」打开独立选择页面——网格卡片展示全部角色的实时渲染缩略图，点击即切换
  - **角色库**（32 个，含官方 sample 与崩坏学园2/战舰少女等游戏角色，仅供个人本地学习使用）：
    - `Mao` — 魔法少女（紫帽斗篷魔杖，色彩最鲜艳，默认）
    - `Hiyori` — 黄开衫水手服少女（经典）
    - `Haru` — 黑发双马尾校服少女（含 8 种表情）
    - `Natori` — 制服少女（8 种动作 + 11 种表情，动作表情最丰富之一）
    - `Ren` — 活泼少年（3 种动作 + 5 种表情，官方完整示例）
    - `Izumi` — 黑长直红裙少女（温柔微笑）
    - `Chitose` — 和服少女
    - `Hibiki` — 制服少女
    - `Koharu` — 黄裙小个子少女
    - `Tsumiki` — 积木风少女
    - `Shizuku` — 白衣萌妹（Cubism 2，动作表情最多）
    - `Rice` — 饭团吉祥物
    - `Wanko` — 小狗吉祥物
  - **尺寸可调**与**点击穿透**：透明区域不挡桌面操作
  - **跟随速度**：开启跟随鼠标后可选 慢（慵懒地飘）/ 中 / 快（紧贴鼠标）三档
  - **视线跟随鼠标**：模型头部/眼睛实时看向光标方向（全局光标驱动）
  - **点击穿透**：模型周围透明区域不挡桌面操作（鼠标落在模型上才可交互）
  - **尺寸可调**：托盘/右键菜单「桌宠大小」→ 小 / 中 / 大 / 特大
  - **动作丰富**：每个角色 5~10+ 个动作自动轮播，单击身体触发点触动作
  - **交互**：单击 = 触发模型动作 + 台词气泡 + 爱心粒子；**4 秒内戳 4 次 = 生气台词**；拖起/甩飞 = 惊叫 + 落地挤压
  - 拖拽/跟随鼠标/抛掷物理/托盘 全部继承
  - 加新模型：把模型文件夹放进 `src/renderer/assets/live2d/`（含 `*.model3.json` 或 `*.model.json`）即自动出现在菜单
- **桌宠模式切换**：托盘/球右键菜单 → 「桌宠模式」→ Live2D 少女 / 简笔画少女（SVG，12 种表情+行为状态机）/ 头像图片（3 主题 54 张随机图）
- **跟随鼠标**：托盘菜单或右键菜单开启后，桌宠会缓动追随光标
- **托盘**：系统托盘常驻；左键显示主窗口，右键菜单含全部开关
- **关闭行为**（像微信）：点主窗口 `×` 或「收起」隐藏到桌宠；**只有托盘「退出」才真退出**
- **主窗口主题**：深色（VS Code 风格 `#1e1e1e`/`#007acc`）/ 浅色（白底 `#f0f0f0`/`#005a9e`），托盘菜单切换

## 三、它做什么

- **自动扫描**：启动/点「刷新」时扫描 `tools/` 下所有一级文件夹作为分类，生成左侧 tab
- **工具卡片**：每个分类下的工具以卡片展示（图标、名称、描述、标签、版本）
- **详情面板**：点击卡片右侧滑出详情，渲染 `tool.md` 的使用说明
- **全局搜索**：跨所有分类搜索名称、描述、标签、正文
- **启动工具**：点「启动工具」运行对应 exe（工作目录 = 工具文件夹）
- **容错**：缺 md、缺 exe、exe 名不符的工具有明确标记，不影响其他工具

## 四、目录结构

```
GeekHub/
├── GeekHub.exe                 # 主壳
├── tools/                      # 工具根目录
│   ├── 系统优化/                # 一级 = 分类
│   │   ├── category.md          #   分类配置（可选）
│   │   └── 进程内存优化/        # 二级 = 工具
│   │       ├── 进程内存优化.exe
│   │       └── tool.md
│   ├── 文件处理/
│   └── 开发工具/
├── _模板/工具模板/              # 新工具模板（复制即用）
├── src/                        # 主壳源码（一般不用动）
│   ├── main.js                 # Electron 主进程
│   ├── scanner.js              # 目录扫描 + frontmatter 解析
│   ├── preload.js
│   └── renderer/               # 界面
├── 工具开发规范.md              # ★ 接入规范（给其他 Agent 看）
└── README.md
```

## 五、接入新工具

**只需要加文件夹，不用改主壳代码。** 完整规范见 `工具开发规范.md`。

极简流程：

1. 复制 `_模板/工具模板` 到 `tools/<分类名>/<工具名>/`
2. 放入 `<工具名>.exe`
3. 编辑 `tool.md` 的 frontmatter（`name`、`description` 必需）和正文说明
4. 主壳点「刷新」即可看到

## 六、tool.md 最小示例

```markdown
---
name: 我的工具
description: 一句话说明用途
---

# 我的工具

## 使用方法

1. ...
```

## 七、技术说明

- Electron 40 + 原生 HTML/CSS/JS，无前端框架，无运行时依赖
- 目录扫描在 Electron 主进程完成，通过 IPC 传给渲染进程
- Markdown 渲染为轻量自实现（常用子集），不引入第三方库
- 打包后 `tools/` 作为 extraResources 放在 exe 同级，可随时增删工具文件夹

## 八、已知说明

- 开发环境若设了 `ELECTRON_RUN_AS_NODE=1`（某些 AI 工具会设），需用 `env -u ELECTRON_RUN_AS_NODE` 启动，否则 Electron 会以纯 Node 模式运行并报错。打包后的 exe 不受影响。
- 工具 exe 由主壳以 detached 方式启动，主壳退出不会强制关闭工具（工具独立运行）。

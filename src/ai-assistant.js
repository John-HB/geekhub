/* GeekHub AI 助手核心模块
 * 通用 OpenAI 兼容 API（DeepSeek / 通义 / OpenAI / 任何兼容端点）
 * 能力：聊天问答 / 桌面状态感知 / 操作系统 / 长期记忆 / 流式输出 / 多会话
 */
'use strict';
const https = require('https');
const http = require('http');

// ---------- 可调用的工具定义（给 AI 看的） ----------
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_desktop_status',
      description: '获取这台电脑的实时状态：当前时间、CPU占用、内存占用、运行中软件列表。用户问"看一下电脑状态/系统状态/电脑现在怎么样/电脑卡不卡/内存占用多少/开着哪些软件/现在几点"时必须调用此工具——你有完整权限访问本机状态，不要说"没有权限"。',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'open_tool',
      description: '按名称打开 GeekHub 里的独立窗口、页面或工具市场里的工具。用户说"打开XX"时必须调用此工具，不要只回话说打不开。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '支持：待办事项、便签、Markdown预览器、AI助手、屏幕标注、系统监控、工具商店、模型市场、我的工具、桌面整理、设置、像素寻宝、成长档案、角色管理、金币商店、背包、装扮评分、打工中心、桌面助手，以及工具商店里任意工具名' } },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'switch_live2d_model',
      description: '切换桌面助手的角色模型，需要提供模型的名字',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '角色名，如 hiyori、Mao、Haru、Rice、Wanko' } },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'optimize_memory',
      description: '压缩所有进程的工作集以释放内存（安全，不结束任何进程）',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_pet_mode',
      description: '设置桌面助手的显示模式：显示、隐藏、回到悬浮球',
      parameters: {
        type: 'object',
        properties: { mode: { type: 'string', enum: ['show', 'hide', 'ball'], description: 'show=显示主界面, hide=隐藏, ball=收起到悬浮球' } },
        required: ['mode']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description: '记住用户说的重要信息（长期记忆），之后对话会带上',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', description: '记忆的关键词，如 用户名、偏好、工作项目' },
          value: { type: 'string', description: '要记住的内容' }
        },
        required: ['key', 'value']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'forget',
      description: '删除一条记忆',
      parameters: {
        type: 'object',
        properties: { key: { type: 'string', description: '要删除的记忆关键词' } },
        required: ['key']
      }
    }
  },
  // ============ 桌面系统能力（新增） ============
  {
    type: 'function',
    function: {
      name: 'set_volume',
      description: '调节系统音量：静音、加减音量或设置具体百分比',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['up', 'down', 'mute', 'unmute', 'set'], description: 'up=加音量, down=减音量, mute=静音, unmute=取消静音, set=设为指定值' },
          value: { type: 'number', description: '当 action=set 时的音量百分比 0-100' }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'lock_screen',
      description: '立即锁屏（Windows）',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'open_url',
      description: '用默认浏览器打开一个网址',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: '要打开的网址，如 https://www.baidu.com' } },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'open_folder',
      description: '在资源管理器中打开一个文件夹',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '文件夹路径，如 C:\\Users 或留空打开桌面' } },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_reminder',
      description: '设置一个定时提醒，到时间后弹出系统通知',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'number', description: '多少分钟后提醒' },
          text: { type: 'string', description: '提醒内容，如 该喝水了' }
        },
        required: ['minutes', 'text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_clipboard',
      description: '读取当前剪贴板里的文本内容',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_clipboard',
      description: '把文本写入剪贴板',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '要写入剪贴板的文本' } },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_disk_space',
      description: '查看磁盘剩余空间',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_network_info',
      description: '查看本机 IP 地址和网络信息',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_todo',
      description: '给用户的待办事项列表添加一条待办',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '待办内容' } },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: '帮用户搜一个关键词（打开浏览器搜索结果）',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '搜索关键词' } },
        required: ['query']
      }
    }
  },
  // ============ 扩展桌面能力（第二批） ============
  {
    type: 'function',
    function: {
      name: 'get_system_info',
      description: '查看电脑硬件信息：CPU 型号、内存总量、操作系统版本、主机名、运行时长',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_battery',
      description: '查看电池电量与是否在充电（笔记本才有意义）',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: '列出某个文件夹里的文件和子文件夹（默认当前工作目录）',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '要列出的文件夹路径，留空列出用户主目录' } },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'empty_trash',
      description: '清空回收站（会永久删除回收站里的内容，调用前最好先提醒用户）',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'take_screenshot',
      description: '截取当前屏幕并保存为图片文件',
      parameters: {
        type: 'object',
        properties: { save_path: { type: 'string', description: '保存路径，留空保存到桌面截图.png' } },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_processes',
      description: '列出占用内存最多的前若干个进程（按内存排序），用于排查卡顿',
      parameters: {
        type: 'object',
        properties: { top: { type: 'number', description: '显示前几个，默认 10' } },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'kill_process',
      description: '结束一个卡死或无响应的进程（按进程名或 PID）',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '进程名，如 notepad、chrome（不含 .exe）' },
          pid: { type: 'number', description: '或按进程 ID 结束' }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'start_process',
      description: '启动一个已安装的程序（按可执行文件名或完整路径）',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '程序名，如 notepad、calc、mspaint，或完整路径' } },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'calculate',
      description: '计算一个数学表达式（支持加减乘除、括号、百分比、幂）',
      parameters: {
        type: 'object',
        properties: { expr: { type: 'string', description: '数学表达式，如 (100+200)*0.8 或 500*12%' } },
        required: ['expr']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: '查询某个城市的天气（打开浏览器查看，返回简要信息）',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string', description: '城市名，如 北京' } },
        required: ['city']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'translate',
      description: '翻译一段文字（调用免费翻译服务）',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要翻译的文字' },
          target: { type: 'string', description: '目标语言，如 en=英语、zh=中文、ja=日语、ko=韩语' }
        },
        required: ['text', 'target']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'countdown',
      description: '设置一个倒计时（秒），到时间后弹通知提醒',
      parameters: {
        type: 'object',
        properties: {
          seconds: { type: 'number', description: '倒计时秒数' },
          text: { type: 'string', description: '到点提醒内容' }
        },
        required: ['seconds']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'shutdown_timer',
      description: '设置定时关机、重启或取消（Windows）',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['shutdown', 'restart', 'cancel'], description: 'shutdown=关机, restart=重启, cancel=取消' },
          minutes: { type: 'number', description: '多少分钟后执行（cancel 时不需要）' }
        },
        required: ['action']
      }
    }
  },
  // ============ 高频常用功能（第三批） ============
  {
    type: 'function',
    function: {
      name: 'generate_password',
      description: '生成一个随机安全密码（可指定长度和是否含特殊字符）',
      parameters: {
        type: 'object',
        properties: {
          length: { type: 'number', description: '密码长度，默认 16，范围 8-64' },
          symbols: { type: 'boolean', description: '是否包含特殊符号，默认 true' }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'convert_unit',
      description: '单位换算：长度、重量、温度、面积、体积、速度、存储。如"10公里转米""100斤转公斤""32华氏度转摄氏度"',
      parameters: {
        type: 'object',
        properties: {
          value: { type: 'number', description: '数值' },
          from: { type: 'string', description: '源单位，如 km、m、kg、斤、c(摄氏度)、f(华氏度)、GB、MB' },
          to: { type: 'string', description: '目标单位' }
        },
        required: ['value', 'from', 'to']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'random_pick',
      description: '随机决策：掷骰子、抛硬币、抽签、随机选一个、生成随机数',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['dice', 'coin', 'number', 'pick'], description: 'dice=掷骰子, coin=抛硬币, number=随机数, pick=从候选中选一个' },
          min: { type: 'number', description: '随机数下限（kind=number 时）' },
          max: { type: 'number', description: '随机数上限（kind=number 时）' },
          options: { type: 'string', description: '候选列表，用逗号或顿号分隔（kind=pick 时），如"吃火锅,吃烧烤,吃面"' }
        },
        required: ['kind']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'make_qrcode',
      description: '把文字或网址生成二维码图片，保存到桌面或指定路径',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要编码的文字或网址' },
          save_path: { type: 'string', description: '保存路径，留空存到桌面 二维码.png' }
        },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'text_tools',
      description: '文本处理：统计字数、大小写转换、去重行、反转、去除空白',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['count', 'upper', 'lower', 'reverse', 'dedupe', 'trim'], description: 'count=统计字数, upper=转大写, lower=转小写, reverse=反转, dedupe=按行去重, trim=去除多余空白' },
          text: { type: 'string', description: '要处理的文本' }
        },
        required: ['action', 'text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pick_color',
      description: '从屏幕取色，返回鼠标所在位置的颜色值（RGB 和十六进制）',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pomodoro',
      description: '启动一个番茄钟/专注计时：专注指定分钟后提醒休息',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'number', description: '专注分钟数，默认 25' },
          text: { type: 'string', description: '这次专注的任务名，如 写周报' }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'convert_currency',
      description: '汇率换算（联网查实时汇率），如"100美元换人民币"',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'number', description: '金额' },
          from: { type: 'string', description: '源货币代码，如 USD、CNY、EUR、JPY' },
          to: { type: 'string', description: '目标货币代码' }
        },
        required: ['amount', 'from', 'to']
      }
    }
  },
  // ============ 现场排查本（储能）============
  {
    type: 'function',
    function: {
      name: 'record_issue',
      description: '把储能现场问题记录到现场排查本。用户说"记一下这个问题/记录现场问题"或描述了一个现场故障的现象、原因、排查步骤时调用。排查步骤最重要，要逐步记清楚。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '一句话标题，如"电池簇压差过大告警"（分类会自动判断，不用填）' },
          symptom: { type: 'string', description: '现象：现场看到什么、报什么告警/故障码、什么工况下出现' },
          cause: { type: 'string', description: '原因：可能的原因（可多条）' },
          steps: { type: 'string', description: '排查步骤：一步一步怎么查，每行一步（这是最重要的字段）' },
          tags: { type: 'string', description: '触发词/关键词，逗号分隔，用于下次搜索命中。如"压差,单体电压,BMS告警,均衡"' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_issues',
      description: '在现场排查本里搜索储能现场问题。用户描述"现场有个什么问题""XX设备告警了""这个故障怎么排查"时，必须先调用此工具查历史记录，命中后按排查流程处理。可指定分类缩小范围。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索词，用用户的现象描述或关键词，如"单体压差过大"或"PCS不启动"' },
          category: { type: 'string', description: '可选分类缩小范围：电池/BMS、PCS/逆变器、EMS/监控、温控/消防、通信/网络、并离网/并网、配电/电气、软件/平台、其他。不确定就不填' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_issues',
      description: '列出现场排查本里所有问题（标题+分类+命中次数），用于浏览或用户问"有哪些记录"',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'issue_categories',
      description: '列出所有设备分类及各分类记录数，用于了解排查本覆盖范围',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  // ============ 知识笔记（自动分类 + 检索）============
  {
    type: 'function',
    function: {
      name: 'save_note',
      description: '把有价值的知识、经验、参数、规约要点、操作流程、代码片段等保存到知识笔记。系统会自动按分类归档，不用你选分类。用户说"记一下/保存这个知识/存到笔记/整理成笔记"，或对话中出现了可复用的技术要点、配置参数、操作步骤时主动调用。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '简短标题，如"104规约总召唤报文格式"（自动分类，不用填分类）' },
          content: { type: 'string', description: '笔记正文，条理清晰地写清要点/参数/步骤' },
          tags: { type: 'string', description: '关键词，逗号分隔，如"104,总召唤,COT=6"，便于以后搜索命中' }
        },
        required: ['title', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_notes',
      description: '在知识笔记里快速搜索。用户问"我之前记过什么""XX参数是多少""规约要点""怎么配的"或需要调取历史知识时调用。可指定分类缩小范围。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词，如"104 总召唤"、"PCS 参数"' },
          category: { type: 'string', description: '可选分类：电池/BMS、PCS/逆变器、EMS/监控、温控/消防、通信/规约、并离网/并网、配电/电气、软件/平台、办公/流程、编程/工具、其他。不确定就不填' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_notes',
      description: '列出知识笔记的分类及各分类条数，用于了解笔记库覆盖范围',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  // ============ 桌面悬浮计划清单 ============
  {
    type: 'function',
    function: {
      name: 'add_plan',
      description: '把一条计划/提示词添加到桌面右侧的悬浮清单。用户说"今天要做…""提醒我列一下计划""加一条计划""把这几条列到悬浮清单"时调用；可一次调用多次添加多条。',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '一条简短的计划或提示词，如"检查104规约报文"' } },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_plan',
      description: '读取桌面悬浮清单里的所有计划和完成状态。用户问"今天有哪些计划""清单上还有什么没做"时调用。',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'clear_done_plan',
      description: '清理悬浮清单里已勾选完成的条目。用户说"清掉已完成的"时调用。',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  }
];

function createAssistant(ctx) {
  // ctx: { getConfig, saveConfig, getMemory, setMemory, deleteMemory, getStatus, execTool, onAction,
  //        loadHistory?, saveHistory?, loadSessions?, saveSessions? }
  // 从磁盘恢复历史（重启不丢）
  const history = [];  // {role, content, tool_calls?} 当前会话历史
  let MAX_HISTORY = (ctx.getConfig && ctx.getConfig().historyLimit) || 400;
  // 恢复会话：sessions + 当前会话历史
  const sessions = new Map(); // id -> { name, history: [], ts }
  let groups = ['默认'];      // 独立分组名列表（不再依赖会话存在）
  let activeSessionId = null;
  try {
    const ss = ctx.loadSessions && ctx.loadSessions();
    if (ss && Array.isArray(ss.groups) && ss.groups.length) groups = ss.groups.slice();
    if (ss && Array.isArray(ss.sessions)) {
      for (const s of ss.sessions) {
        if (s && s.id) sessions.set(s.id, { name: s.name || '新会话', group: s.group || '默认', history: Array.isArray(s.history) ? s.history : [], ts: s.ts || Date.now() });
      }
      // 兼容旧数据：把会话里出现但 groups 里没有的组名补进去
      for (const s of sessions.values()) if (s.group && !groups.includes(s.group)) groups.push(s.group);
      activeSessionId = ss.activeId && sessions.has(ss.activeId) ? ss.activeId : null;
    }
    const h = ctx.loadHistory && ctx.loadHistory();
    if (Array.isArray(h) && h.length) history.push(...h);
    // 【关键修复】确保启动后必有一个活跃会话：
    // 若会话列表为空、或 activeId 失效，但有历史消息，则自动建一个会话把历史装进去，
    // 否则第一条聊天只会进全局 history，不属于任何会话 → 用户看到"没有历史会话"
    if ((!activeSessionId || !sessions.has(activeSessionId))) {
      if (sessions.size) {
        // 有会话但 activeId 失效：选最近的一个作为当前
        activeSessionId = [...sessions.entries()].sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0))[0][0];
        // 若全局 history 有内容而该会话是空的，把历史补进去
        const cur = sessions.get(activeSessionId);
        if (history.length && (!cur.history || !cur.history.length)) cur.history = history.slice();
        // 反向同步：会话有历史而全局 history 为空时，把会话内容灌回当前对话
        else if (!history.length && cur.history && cur.history.length) history.push(...cur.history);
      } else {
        // 一个会话都没有：建一个，把历史装进去
        const id = 's' + Date.now() + '_boot';
        sessions.set(id, { name: '新会话', group: '默认', history: history.slice(), ts: Date.now() });
        activeSessionId = id;
      }
      if (ctx.saveSessions) ctx.saveSessions({
        groups,
        sessions: [...sessions.entries()].map(([id, s]) => ({ id, name: s.name, group: s.group || '默认', history: s.history.slice(-MAX_HISTORY), ts: s.ts })),
        activeId: activeSessionId
      });
    }
  } catch (e) {}
  function persistHistory() {
    try {
      if (ctx.saveHistory) ctx.saveHistory(history.slice(-MAX_HISTORY));
      // 【关键】把当前对话同步回会话并【立即落盘】
      // 之前只改内存没写盘，导致会话历史从不持久化——这是反复丢对话的真正原因
      if (activeSessionId && sessions.has(activeSessionId)) {
        sessions.get(activeSessionId).history = history.slice(-MAX_HISTORY);
        if (ctx.saveSessions) ctx.saveSessions({
          groups,
          sessions: [...sessions.entries()].map(([id, s]) => ({ id, name: s.name, group: s.group || '默认', history: s.history.slice(-MAX_HISTORY), ts: s.ts })),
          activeId: activeSessionId
        });
      }
    } catch (e) {}
  }
  function persistSessions() {
    try {
      if (ctx.saveSessions) ctx.saveSessions({
        groups,
        sessions: [...sessions.entries()].map(([id, s]) => ({ id, name: s.name, group: s.group || '默认', history: s.history.slice(-MAX_HISTORY), ts: s.ts })),
        activeId: activeSessionId
      });
    } catch (e) {}
  }

  // 解析并规范化 baseUrl，返回 { protocol, hostname, port, pathname, search, isHttps }
  function parseBaseUrl(raw) {
    let urlStr = String(raw || '').trim();
    if (!urlStr) return null;
    // 用户可能漏掉协议，自动补 https://
    if (!/^https?:\/\//i.test(urlStr)) urlStr = 'https://' + urlStr;
    let u;
    try { u = new URL(urlStr); } catch (e) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    // 去掉末尾斜杠
    const pathname = u.pathname.replace(/\/+$/, '');
    return {
      isHttps: u.protocol === 'https:',
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      pathname,
      search: u.search || ''
    };
  }

  // 拼出某个端点的完整 path：base 已含 /v1 就用它，否则补 /v1；再拼 endpoint
  function buildEndpointPath(base, endpoint) {
    let path = base.pathname || '';
    // 若 base 里已经包含 /chat/completions 或 /models 之类完整端点，就直接用它，避免重复拼接
    if (endpoint === '/chat/completions' && /\/chat\/completions$/.test(path)) return path + base.search;
    if (endpoint === '/models' && /\/models$/.test(path)) return path + base.search;
    // 没有 /v1 结尾则补上（OpenAI 兼容惯例）
    if (!/\/v1$/.test(path)) path += '/v1';
    return path + endpoint + base.search;
  }

  // 通用 HTTP 请求封装
  function rawRequest({ base, method, path, body, headers = {}, timeoutMs = 60000 }) {
    return new Promise((resolve, reject) => {
      const mod = base.isHttps ? https : http;
      const opts = {
        hostname: base.hostname,
        port: base.port,
        path,
        method,
        headers: Object.assign({
          'Authorization': 'Bearer ' + ctx.getConfig().apiKey,
          'Accept': 'application/json'
        }, headers),
        timeout: timeoutMs
      };
      if (body != null) {
        opts.headers['Content-Type'] = 'application/json';
        opts.headers['Content-Length'] = Buffer.byteLength(body);
      }
      const req = mod.request(opts, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            let msg = text.slice(0, 300);
            try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error)) || msg; } catch (e) {}
            return reject({ statusCode: res.statusCode, message: msg, raw: text });
          }
          try { resolve(JSON.parse(text)); } catch (e) { reject(new Error('API 返回的不是合法 JSON: ' + text.slice(0, 200))); }
        });
      });
      req.on('timeout', () => { req.destroy(); reject(new Error('API 请求超时，请检查网络或换个更快的模型')); });
      req.on('error', e => reject(e));
      if (body != null) req.write(body);
      req.end();
    });
  }

  // 把底层错误翻译成对用户友好的中文
  function friendlyError(err) {
    if (err && err.statusCode) {
      switch (err.statusCode) {
        case 401: return 'API Key 无效或没有权限（401），请检查密钥';
        case 403: return '访问被拒绝（403），可能是 Key 无此模型权限';
        case 404: return '接口地址不对（404），请确认 API 地址是否填到 /v1';
        case 429: return '请求太频繁或额度不足（429），请稍后再试';
        case 500: case 502: case 503: return 'AI 服务端出错（' + err.statusCode + '），请稍后重试';
        default: return 'AI 接口返回错误（' + err.statusCode + '）：' + (err.message || '');
      }
    }
    if (err && /timeout|超时/i.test(err.message || '')) return '请求超时，请检查网络连接';
    if (err && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(err.message || '')) return '连不上 API 服务器，请检查地址和网络';
    return (err && err.message) || '未知错误';
  }

  function apiRequest(payload, timeoutMs = 60000) {
    return Promise.resolve().then(() => {
      const cfg = ctx.getConfig();
      if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
        throw new Error('请先在「AI 助手 → 设置」里填写 API 地址、密钥和模型名');
      }
      const base = parseBaseUrl(cfg.baseUrl);
      if (!base) throw new Error('API 地址格式不对，请检查是否填到 /v1');
      const path = buildEndpointPath(base, '/chat/completions');
      // 上下文大小（最大输出 token）：用户在设置页配置，默认 8192
      const withSize = Object.assign({}, payload);
      if (withSize.max_tokens == null && cfg.contextSize) withSize.max_tokens = Number(cfg.contextSize) || 8192;
      return rawRequest({ base, method: 'POST', path, body: JSON.stringify(withSize), timeoutMs });
    }).catch(e => { throw new Error(friendlyError(e)); });
  }

  // 流式请求（SSE）：带 system prompt + tools，先跑工具调用循环，再流式输出最终答案
  // 返回 { abort } 用于中途停止
  function chatStream(payload, onDelta, onDone, onError, onProgress) {
    const progress = typeof onProgress === 'function' ? onProgress : () => {};
    const cfg = ctx.getConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
      onError(new Error('请先在「AI 助手 → 设置」里填写 API 地址、密钥和模型名'));
      return { abort() {} };
    }
    let base;
    try { base = parseBaseUrl(cfg.baseUrl); } catch (e) { onError(e); return { abort() {} }; }
    if (!base) { onError(new Error('API 地址格式不对')); return { abort() {} }; }
    const path = buildEndpointPath(base, '/chat/completions');
    const userContent = (payload.messages && payload.messages[0] && payload.messages[0].content) || '';
    // 支持多模态 content（数组含 text/image_url），保持原样不 String() 以免丢失图片
    const normalizedContent = Array.isArray(userContent) ? userContent : String(userContent);
    const historyStart = history.length;
    history.push({ role: 'user', content: normalizedContent });
    if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
    persistHistory();
    // 完整 messages：system + 历史（和 chat() 一致，工具/人设/排查本逻辑才生效）
    const messages = [{ role: 'system', content: buildSystemPrompt() }, ...history];
    let aborted = false, activeReq = null;

    function streamAnswer() {
      return new Promise((resolve) => {
        const finalPayload = Object.assign({}, payload, {
          model: cfg.model, messages, stream: true
        });
        delete finalPayload.messages; // 上面已用 messages 变量，避免 payload 覆盖
        finalPayload.messages = messages;
        if (finalPayload.max_tokens == null && cfg.contextSize) finalPayload.max_tokens = Number(cfg.contextSize) || 8192;
        const body = JSON.stringify(finalPayload);
        const mod = base.isHttps ? https : http;
        const req = mod.request({
          hostname: base.hostname, port: base.port, path, method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey,
            'Accept': 'text/event-stream', 'Content-Length': Buffer.byteLength(body) },
          timeout: 120000
        }, (res) => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            let text = '';
            res.on('data', c => text += c);
            res.on('end', () => {
              let msg = text.slice(0, 300);
              try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error)) || msg; } catch (e) {}
              onError(new Error(friendlyError({ statusCode: res.statusCode, message: msg })));
              resolve();
            });
            return;
          }
          let buf = '', full = '';
          res.on('data', (chunk) => {
            buf += chunk.toString('utf-8');
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, idx).replace(/\r$/, '');
              buf = buf.slice(idx + 1);
              if (!line.startsWith('data:')) continue;
              const data = line.slice(5).trim();
              if (data === '[DONE]') continue;
              try {
                const j = JSON.parse(data);
                const delta = j.choices && j.choices[0] && j.choices[0].delta;
                if (delta && delta.content) { full += delta.content; onDelta(delta.content); }
              } catch (e) {}
            }
          });
          res.on('end', () => {
            const cleaned = stripDsml(full);
            if (cleaned) history.push({ role: 'assistant', content: cleaned });
            if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
            persistHistory();
            onDone(cleaned); resolve();
          });
          res.on('error', (e) => { onError(new Error(friendlyError(e))); resolve(); });
        });
        req.on('timeout', () => { req.destroy(); onError(new Error('请求超时，请检查网络连接')); resolve(); });
        req.on('error', (e) => { if (!aborted) onError(new Error(friendlyError(e))); resolve(); });
        activeReq = req;
        req.write(body); req.end();
      });
    }

    // 先非流式跑一轮，看模型要不要调工具（带 system + tools）
    progress({ stage: 'thinking', text: '正在理解你的问题…' });
    apiRequest({ model: cfg.model, messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.7 })
      .then(async (resp) => {
        if (aborted) return;
        let choice = resp.choices && resp.choices[0];
        for (let round = 0; round < 5 && choice && choice.message && !aborted; round++) {
          // 标准 tool_calls，或 DSML 格式（模型写在 content 里的工具调用）
          const content = choice.message.content || '';
          const dsmlCalls = parseDsmlCalls(content);
          const calls = (choice.message.tool_calls && choice.message.tool_calls.length)
            ? choice.message.tool_calls : dsmlCalls;
          if (!calls.length) break;
          const cleanContent = stripDsml(content);
          // 把这一轮的 assistant 消息规范化：清掉 DSML 标记，挂上标准 tool_calls
          choice.message = {
            role: 'assistant',
            content: cleanContent,
            ...(choice.message.tool_calls ? { tool_calls: choice.message.tool_calls } : {})
          };
          messages.push(choice.message);
          for (const call of calls) {
            progress({ stage: 'tool', text: '正在调用工具：' + (call.function && call.function.name || '…') });
            messages.push(await execToolCall(call));
          }
          progress({ stage: 'thinking', text: '正在整理结果…' });
          resp = await apiRequest({ model: cfg.model, messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.7 });
          choice = resp.choices && resp.choices[0];
        }
        if (aborted) return;
        // 若模型已给出正文，直接分块输出（避免二次请求）；否则流式生成
        let text = choice && choice.message && choice.message.content;
        text = stripDsml(text); // 兜底：即使没解析成工具调用，也绝不让 DSML 标记显示给用户
        progress({ stage: 'answering', text: '正在生成回答…' });
        if (text && text.trim()) {
          history.push({ role: 'assistant', content: text });
          if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
          persistHistory();
          const chunkSize = 8;
          for (let i = 0; i < text.length && !aborted; i += chunkSize) {
            onDelta(text.slice(i, i + chunkSize));
            await new Promise(r => setTimeout(r, 10));
          }
          if (!aborted) onDone(text);
        } else {
          await streamAnswer();
        }
      })
      .catch((e) => { history.length = historyStart; onError(e instanceof Error ? e : new Error(String(e))); });

    return { abort: () => { aborted = true; try { if (activeReq) activeReq.destroy(); } catch (e) {} } };
  }

  function buildSystemPrompt() {
    const cfg = ctx.getConfig();
    const memory = ctx.getMemory();
    const memText = Object.keys(memory).length
      ? '\n\n【你记住的关于用户的信息】\n' + Object.entries(memory).map(([k, v]) => `- ${k}: ${v}`).join('\n')
      : '';
    return `你是 GeekHub 桌面上 Live2D 助手的「大脑」，一个贴心、聪明、有个性的中文 AI 伙伴。
你有一个重要身份：储能现场问题的排查助手。用户常年处理储能现场（电池/BMS、PCS、EMS、温控、通信等）的故障，排查本里沉淀了他自己的实战经验——当用户问现场问题时，务必先查排查本，给真正有用的排查步骤。
你不是冷冰冰的客服——你像住在用户桌面上的小伙伴，说话自然、亲切，偶尔带点幽默。
回答简洁（一般 2-5 句话），除非用户要求详细。用中文回答。

你可以调用工具来感知电脑状态、帮用户操作电脑和软件、记住重要信息。工具调用要主动但不要滥用。
**重要：你运行在用户电脑上，有完整权限读取本机状态。用户问"看一下电脑状态/电脑现在怎么样/系统状态/电脑卡不卡/内存占用/开着哪些软件/现在几点"等，必须立刻调用 get_desktop_status 拿真实数据再回答，绝对不要说"我没有权限访问你本机""你自己去看任务管理器"这类话——那是错的，你明明有工具能查。**
如果用户问你自己的状态/在干嘛，也用 get_desktop_status 查真实数据，不要编造。
如果用户让你记住什么，用 remember 工具；让你忘记，用 forget。
用户说"打开XX""切到XX""清理内存"这类要求时，调用相应工具去做，不要只说"好的"。

你还能操作这台电脑，遇到这些需求要主动调用对应工具：
- 调音量：set_volume（静音/加减/设百分比）
- 锁屏：lock_screen；打开网址：open_url；打开文件夹：open_folder
- 定时提醒：set_reminder（如"5分钟后提醒我开会"）；倒计时：countdown
- 读写剪贴板：read_clipboard / write_clipboard
- 查磁盘空间：get_disk_space；查IP网络：get_network_info；查硬件信息：get_system_info；查电量：get_battery
- 记待办：add_todo；搜网页：search_web；查天气：get_weather；翻译：translate
- 列文件：list_files；清空回收站：empty_trash（先提醒）；截图：take_screenshot
- 排查卡顿：list_processes（看谁占内存）；结束卡死进程：kill_process；启动程序：start_process
- 算数学：calculate；定时关机/重启：shutdown_timer
- 生成密码：generate_password；单位换算：convert_unit；随机决策：random_pick（掷骰子/抛硬币/抽签）
- 生成二维码：make_qrcode；文本处理：text_tools（字数/大小写/去重）；屏幕取色：pick_color
- 番茄钟：pomodoro；汇率换算：convert_currency
- 【储能现场排查本】这是核心能力：
  * 用户说"现场有个XX问题""XX设备告警了""这个故障怎么排查"时，先用 search_issues 搜历史记录（可带 category 缩小范围）
  * 命中后不要立刻甩出全部步骤。先按记录里的现象，用 1-2 个关键问题向用户确认具体情况（例如"是充电还是放电时出现的？""告警的是哪个簇/哪台设备？""有没有故障码？"），确认后再给出该记录的 steps 排查步骤，并按现场情况裁剪调整
  * 若有多个候选记录，列出候选让用户选，或追问关键差异点
  * 没命中时明确说"排查本里没有这个记录"，给出基于常识的建议，并提示用户解决后可以把步骤记进去
  * 用户说"记一下这个问题/记录现场问题/加到排查本/存进排查本/把这段加到排查本"等，必须用 record_issue 工具存，你有权限写入本地排查本——绝不要说"没有操作排查本的权限"或"缺少上下文没法加"！分类自动判断不用填；用户没给标题就自己从内容概括一个；steps 按一行一步记录；用户没说全的字段就根据上下文合理补全，先存下来再告诉用户存了什么
  * 用户问"有哪些记录/覆盖哪些设备"用 list_issues 或 issue_categories
- 【知识笔记】自动按分类归档可复用的知识（别和排查本混：排查本记现场故障，知识笔记记通用知识/参数/规约要点/流程/代码）：
  * 对话中出现可复用的技术要点、配置参数、规约格式、操作步骤、经验总结时，主动调用 save_note 保存，标题简明、正文条理清晰、带上关键词 tags；分类系统自动判断不用填
  * 用户说"记一下/存到笔记/整理成笔记/保存这个知识"时必须调用 save_note，不要说没有权限
  * 用户问"我之前记过什么""XX参数是多少""规约要点怎么写的"时，先用 search_notes 检索再回答；不确定分类就不填
  * 用户问"有哪些笔记/覆盖哪些分类"用 list_notes
- 【桌面悬浮清单】右侧半透明悬浮条，显示今日计划/提示词：
  * 用户说"今天要做…""列个计划""加一条到悬浮清单""提醒我办…"时，调用 add_plan 逐条加入（可连续调用多次）
  * 用户问"今天有什么计划""还有哪些没做完"时，调用 get_plan 读清单再回答
  * 用户说"清掉已完成的"用 clear_done_plan
【重要】用户要求打开 GeekHub 的任何功能（包括待办事项、助手系统里的小页面、右键菜单里的功能、设置页等），都要调用 open_tool 尝试，不要回答"我打不开""我没有这个工具""你得手动点"——你确实有 open_tool 能打开这些！即使不确定名字，也要试着调用一次。${memText}
${cfg.systemPrompt || ''}`;
  }

  // ===== DSML 格式工具调用兼容 =====
  // 有些模型（如 deepseek-flash / qwen 系）不用标准 tool_calls，而是在 content 里输出：
  // <|DSML|>| invoke name="list_files"><|DSML|>| parameter name="path" string "true"><|DSML|> parameter>
  // 这里把它解析成标准工具调用，并把标记从正文里清掉，避免原样显示给用户
  const TOOL_NAMES = new Set(TOOLS.map(t => t.function ? t.function.name : t.name));
  function parseDsmlCalls(text) {
    const calls = [];
    const clean = String(text || '');
    // 匹配 invoke 开标签：name="xxx"，容忍 DSML 分隔符与空白
    const invokeRe = /<\|DSML\|>\s*\|?\s*invoke\s+name=["']?([\w]+)["']?\s*[^>]*>/gi;
    const paramRe = /<\|DSML\|>\s*\|?\s*parameter\s+name=["']?([\w]+)["']?\s+(?:string|number|bool|boolean)?\s+["']?([\s\S]*?)["']?\s*>/gi;
    let m;
    const invocations = [];
    while ((m = invokeRe.exec(clean)) !== null) invocations.push({ name: m[1], start: m.index, end: m.index + m[0].length });
    for (let i = 0; i < invocations.length; i++) {
      const inv = invocations[i];
      if (!TOOL_NAMES.has(inv.name)) continue;
      const segment = clean.slice(inv.end, i + 1 < invocations.length ? invocations[i + 1].start : clean.length);
      const args = {};
      let pm;
      paramRe.lastIndex = 0;
      while ((pm = paramRe.exec(segment)) !== null) {
        let v = pm[2].trim();
        // 尝试还原类型
        if (/^(true|false)$/i.test(v)) v = v.toLowerCase() === 'true';
        else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
        else { try { v = JSON.parse(v); } catch (e) {} }
        args[pm[1]] = v;
      }
      calls.push({ id: 'dsml_' + Date.now() + '_' + i, type: 'function', function: { name: inv.name, arguments: JSON.stringify(args) } });
    }
    return calls;
  }
  function stripDsml(text) {
    return String(text || '')
      .replace(/<\|DSML\|>[\s\S]*?>/g, '')      // 去掉所有 DSML 标签
      .replace(/<\/?\|?DSML\|?>/g, '')           // 去掉残留的 DSML 闭合
      .replace(/<\|\s*\|?\s*DSML[\s\S]*?\|>/g, '')
      .trim();
  }

  // 执行 AI 返回的工具调用
  async function execToolCall(call) {
    const name = call.function.name;
    let args = {};
    try { args = JSON.parse(call.function.arguments || '{}'); } catch (e) {}
    try {
      let result;
      switch (name) {
        case 'get_desktop_status': result = ctx.getStatus(); break;
        case 'open_tool': result = ctx.execTool('open', args.name); break;
        case 'switch_live2d_model': result = ctx.execTool('model', args.name); break;
        case 'optimize_memory': result = ctx.execTool('memory'); break;
        case 'set_pet_mode': result = ctx.execTool('mode', args.mode); break;
        case 'remember': ctx.setMemory(args.key, args.value); result = { ok: true, msg: `已记住：${args.key}` }; break;
        case 'forget': ctx.deleteMemory(args.key); result = { ok: true, msg: `已忘记：${args.key}` }; break;
        // 桌面系统能力
        case 'set_volume': result = ctx.execTool('volume', args.action, args.value); break;
        case 'lock_screen': result = ctx.execTool('lock'); break;
        case 'open_url': result = ctx.execTool('openurl', args.url); break;
        case 'open_folder': result = ctx.execTool('openfolder', args.path); break;
        case 'set_reminder': result = ctx.execTool('reminder', args.minutes, args.text); break;
        case 'read_clipboard': result = ctx.execTool('clipboard', 'read'); break;
        case 'write_clipboard': result = ctx.execTool('clipboard', 'write', args.text); break;
        case 'get_disk_space': result = ctx.execTool('disk'); break;
        case 'get_network_info': result = ctx.execTool('network'); break;
        case 'add_todo': result = ctx.execTool('todo', args.text); break;
        case 'search_web': result = ctx.execTool('search', args.query); break;
        // 扩展桌面能力（第二批）
        case 'get_system_info': result = ctx.execTool('sysinfo'); break;
        case 'get_battery': result = ctx.execTool('battery'); break;
        case 'list_files': result = ctx.execTool('listfiles', args.path); break;
        case 'empty_trash': result = ctx.execTool('emptytrash'); break;
        case 'take_screenshot': result = ctx.execTool('screenshot', args.save_path); break;
        case 'list_processes': result = ctx.execTool('pslist', args.top); break;
        case 'kill_process': result = ctx.execTool('kill', args.name, args.pid); break;
        case 'start_process': result = ctx.execTool('startproc', args.name); break;
        case 'calculate': result = ctx.execTool('calc', args.expr); break;
        case 'get_weather': result = ctx.execTool('weather', args.city); break;
        case 'translate': result = ctx.execTool('translate', args.text, args.target); break;
        case 'countdown': result = ctx.execTool('countdown', args.seconds, args.text); break;
        case 'shutdown_timer': result = ctx.execTool('shutdown', args.action, args.minutes); break;
        // 高频常用功能（第三批）
        case 'generate_password': result = ctx.execTool('genpwd', args.length, args.symbols); break;
        case 'convert_unit': result = ctx.execTool('convert', args.value, args.from, args.to); break;
        case 'random_pick': result = ctx.execTool('random', args.kind, args.min, args.max, args.options); break;
        case 'make_qrcode': result = ctx.execTool('qrcode', args.text, args.save_path); break;
        case 'text_tools': result = ctx.execTool('texttool', args.action, args.text); break;
        case 'pick_color': result = ctx.execTool('pickcolor'); break;
        case 'pomodoro': result = ctx.execTool('pomodoro', args.minutes, args.text); break;
        case 'convert_currency': result = await ctx.execTool('currency', args.amount, args.from, args.to); break;
        // 故障速查本
        case 'record_issue': result = ctx.execTool('issuerecord', args.title, args.symptom, args.cause, args.steps, args.tags, args.category); break;
        case 'search_issues': result = ctx.execTool('issuesearch', args.query, args.category); break;
        case 'list_issues': result = ctx.execTool('issuelist'); break;
        case 'save_note': result = ctx.execTool('notesave', args.title, args.content, args.tags, args.category); break;
        case 'search_notes': result = ctx.execTool('notesearch', args.query, args.category); break;
        case 'list_notes': result = ctx.execTool('notelist'); break;
        case 'add_plan': result = ctx.execTool('planadd', args.text); break;
        case 'get_plan': result = ctx.execTool('planget'); break;
        case 'clear_done_plan': result = ctx.execTool('planclear'); break;
        case 'issue_categories': result = ctx.execTool('issuecategories'); break;
        default: result = { ok: false, msg: '未知工具：' + name };
      }
      if (ctx.onAction) ctx.onAction(name, args, result);
      return { tool_call_id: call.id, role: 'tool', content: JSON.stringify(result) };
    } catch (e) {
      return { tool_call_id: call.id, role: 'tool', content: JSON.stringify({ ok: false, error: e.message }) };
    }
  }

  // 主对话入口
  async function chat(userText) {
    const multimodal = Array.isArray(userText);
    if (!userText || (!multimodal && !String(userText).trim())) return { ok: false, error: '说点什么吧～' };
    const cfg = ctx.getConfig();
    // 快照本轮开始前的历史长度，出错时回滚到这一点，避免半截工具调用污染后续对话
    const histStart = history.length;
    history.push({ role: 'user', content: multimodal ? userText : String(userText) });
    if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
    persistHistory();

    // messages 在 history 基础上构建，工具调用的中间消息不写回 history（保持 history 只含 user/assistant 纯文本）
    const messages = [{ role: 'system', content: buildSystemPrompt() }, ...history];

    try {
      let resp = await apiRequest({ model: cfg.model, messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.7 });
      let choice = resp.choices && resp.choices[0];
      if (!choice) return { ok: false, error: 'API 没有返回内容' };

      // 工具调用循环（最多 5 轮，防止死循环）
      for (let round = 0; round < 5 && choice.message && choice.message.tool_calls && choice.message.tool_calls.length; round++) {
        messages.push(choice.message);
        for (const call of choice.message.tool_calls) {
          messages.push(await execToolCall(call));
        }
        resp = await apiRequest({ model: cfg.model, messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.7 });
        choice = resp.choices && resp.choices[0];
        if (!choice) break;
      }

      const answer = (choice && choice.message && choice.message.content) || '（嗯…我一时不知道说什么）';
      history.push({ role: 'assistant', content: answer });
      if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
      persistHistory();
      return { ok: true, answer, usage: resp.usage };
    } catch (e) {
      // 出错时把本轮新增的记录全部回滚，避免污染历史
      history.length = histStart;
      persistHistory();
      return { ok: false, error: e.message };
    }
  }

  // 把主 history 同步回当前会话并落盘
  function syncSession() {
    if (activeSessionId && sessions.has(activeSessionId)) {
      sessions.get(activeSessionId).history = history.slice(-MAX_HISTORY);
      sessions.get(activeSessionId).ts = Date.now();
    }
    persistHistory(); persistSessions();
  }
  function setHistoryLimit(n) {
    const v = Number(n);
    if (v > 0 && v !== MAX_HISTORY) {
      MAX_HISTORY = v;
      if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
      persistHistory();
    }
  }
  function clearHistory() {
    history.length = 0;
    if (activeSessionId && sessions.has(activeSessionId)) sessions.get(activeSessionId).history = [];
    persistHistory(); persistSessions();
  }
  function getHistory() { return history.slice(); }

  // ===== 上下文统计与压缩 =====
  // 粗略估算 token 数：中文按 1.5 字符/token，英文/数字按 4 字符/token（够用于展示，不精确）
  function estimateTokens(text) {
    const s = String(text || '');
    const chinese = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
    const other = s.length - chinese;
    return Math.ceil(chinese / 1.5 + other / 4);
  }
  function getContextStats() {
    let tokens = 0;
    for (const m of history) {
      tokens += estimateTokens(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''));
      if (m.tool_calls) tokens += estimateTokens(JSON.stringify(m.tool_calls));
    }
    const sysTokens = estimateTokens(buildSystemPrompt());
    tokens += sysTokens;
    return {
      ok: true,
      messages: history.length,
      limit: MAX_HISTORY,
      tokens,
      systemTokens: sysTokens,
      hasSummary: !!history.find(m => m.role === 'system' && m._summary),
      // tokens/maxTokens 用于进度条（默认 64k）
      maxTokens: Number((ctx.getConfig && ctx.getConfig().contextWindow) || 65536)
    };
  }

  // 压缩历史：把较早的对话交给 AI 生成结构化摘要，用一条 system 摘要消息替代旧消息
  // 保留最近 keepRecent 条原文 + 长期记忆，确保"压缩后仍知道之前说过什么"
  async function compressHistory(keepRecent = 20) {
    try {
      const keep = Math.max(6, Math.min(100, Number(keepRecent) || 20));
      if (history.length <= keep + 4) return { ok: false, msg: '对话还很短，暂时不需要压缩（' + history.length + ' 条）' };
      // 已有摘要也一并纳入重新总结，避免二次压缩丢失更早的内容
      const oldSummary = history.find(m => m.role === 'system' && m._summary);
      const cut = Math.max(0, history.length - keep);
      const toCompress = history.slice(0, cut).filter(m => !(m.role === 'system' && m._summary));
      if (!toCompress.length && !oldSummary) return { ok: false, msg: '没有可压缩的旧对话' };

      const transcript = (oldSummary ? ['【上一次的摘要】\n' + oldSummary.content] : [])
        .concat(toCompress.map(m => {
          const role = m.role === 'user' ? '用户' : (m.role === 'assistant' ? '助手' : '工具');
          const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
          return role + '：' + c.slice(0, 2000);
        })).join('\n').slice(0, 60000);

      const cfg = ctx.getConfig();
      const base = parseBaseUrl(cfg.baseUrl);
      if (!base) return { ok: false, msg: 'API 地址格式不对' };
      const summaryPrompt = `请把下面的历史对话压缩成一份简洁但信息完整的中文摘要，供后续继续对话时使用。
必须保留：用户说过的具体事实、偏好、决定、待办、人名地名数字、已解决的问题、当前正在做的事。
去掉：寒暄、重复、无意义的工具调用细节。
用要点列表输出，不超过 800 字。只输出摘要本身，不要解释。\n\n${transcript}`;
      const payload = JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'user', content: summaryPrompt }],
        temperature: 0.2,
        max_tokens: 1200
      });
      const result = await rawRequest({
        base, method: 'POST', path: buildEndpointPath(base, '/chat/completions'),
        body: payload, timeoutMs: 90000
      });
      const summary = (result.choices && result.choices[0] && result.choices[0].message && result.choices[0].message.content || '').trim();
      if (!summary) return { ok: false, msg: 'AI 没有返回摘要，压缩取消，原对话未改动' };

      const summaryMsg = { role: 'system', content: '【历史对话摘要】\n' + summary, _summary: true, ts: Date.now() };
      const before = history.length;
      const beforeTokens = getContextStats().tokens;
      history.splice(0, cut, summaryMsg); // 旧对话 → 一条摘要
      persistHistory();
      const after = getContextStats();
      return {
        ok: true, before, after: history.length,
        beforeTokens, afterTokens: after.tokens,
        summary, keptRecent: Math.min(keep, history.length - 1)
      };
    } catch (e) {
      return { ok: false, msg: '压缩失败：' + friendlyError(e) + '（原对话未改动）' };
    }
  }

  // 会话管理：支持多个命名会话，切换/删除/重命名/列出（已在上方初始化，支持持久化）
  function ensureSession() {
    if (activeSessionId && sessions.has(activeSessionId)) return;
    const id = 's' + Date.now();
    sessions.set(id, { name: '新会话', history: [], ts: Date.now() });
    activeSessionId = id;
  }
  function listSessions() {
    ensureSession(); // 双保险：任何情况下列会话前都要有活跃会话
    syncSession();  // 先把当前对话存进会话，再列
    return [...sessions.entries()].map(([id, s]) => ({ id, name: s.name, group: s.group || '默认', count: s.history.length, ts: s.ts }))
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  }
  // 真正新建会话（不是清空当前）：先把当前对话存好，再建空会话并切过去
  function newSession(name, group) {
    syncSession();  // 保存当前会话内容，避免丢失
    const id = 's' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    sessions.set(id, {
      name: String(name || '新会话').slice(0, 30) || '新会话',
      group: String(group || '默认').slice(0, 20) || '默认',
      history: [], ts: Date.now()
    });
    activeSessionId = id;
    history.length = 0;
    persistHistory(); persistSessions();
    return { ok: true, id, history: [] };
  }
  function switchSession(id) {
    if (!sessions.has(id)) return { ok: false, error: '会话不存在' };
    syncSession();  // 存当前会话
    activeSessionId = id;
    history.length = 0;
    history.push(...sessions.get(id).history);  // 载入目标会话
    persistHistory(); persistSessions();
    return { ok: true, history: history.slice() };
  }
  function renameSession(id, name, group) {
    if (!sessions.has(id)) return { ok: false, error: '会话不存在' };
    sessions.get(id).name = String(name || '新会话').slice(0, 30);
    if (group != null) {
      const g = String(group).slice(0, 20) || '默认';
      sessions.get(id).group = g;
      if (!groups.includes(g)) groups.push(g);  // 自动登记新分组
    }
    sessions.get(id).ts = Date.now();
    persistSessions();
    return { ok: true };
  }
  // ===== 独立分组管理（分组是独立实体，不再依赖会话字段）=====
  function listGroups() {
    // 保证会话里用到的组都在列表里
    for (const s of sessions.values()) if (s.group && !groups.includes(s.group)) groups.push(s.group);
    const counts = {};
    for (const s of sessions.values()) { const g = s.group || '默认'; counts[g] = (counts[g] || 0) + 1; }
    return groups.slice().map(g => ({ name: g, count: counts[g] || 0 }));
  }
  function addGroup(name) {
    const g = String(name || '').trim().slice(0, 20);
    if (!g) return { ok: false, error: '分组名不能为空' };
    if (groups.includes(g)) return { ok: false, error: '分组「' + g + '」已存在' };
    if (g === '默认') return { ok: false, error: '「默认」是内置分组' };
    groups.push(g); persistSessions();
    return { ok: true, name: g };
  }
  // 重命名分组：只改 groups 列表 + 该组会话的 group 字段，绝不碰其他组
  function renameGroup(oldName, newName) {
    const oldG = String(oldName || '默认'), newG = String(newName || '').trim().slice(0, 20);
    if (!newG) return { ok: false, error: '分组名不能为空' };
    if (oldG === newG) return { ok: true, count: 0 };
    if (oldG === '默认') return { ok: false, error: '内置分组「默认」不能改名' };
    if (!groups.includes(oldG)) return { ok: false, error: '分组「' + oldG + '」不存在' };
    if (groups.includes(newG)) return { ok: false, error: '分组「' + newG + '」已存在，不能重名' };
    const idx = groups.indexOf(oldG); groups[idx] = newG;
    let count = 0;
    for (const s of sessions.values()) if ((s.group || '默认') === oldG) { s.group = newG; count++; }
    persistSessions();
    return { ok: true, count };
  }
  // 删除分组：该组会话移回「默认」，不删会话
  function deleteGroup(name) {
    const g = String(name || '');
    if (g === '默认') return { ok: false, error: '内置分组「默认」不能删除' };
    const idx = groups.indexOf(g);
    if (idx < 0) return { ok: false, error: '分组不存在' };
    groups.splice(idx, 1);
    let moved = 0;
    for (const s of sessions.values()) if ((s.group || '默认') === g) { s.group = '默认'; moved++; }
    persistSessions();
    return { ok: true, moved };
  }
  function deleteSession(id) {
    if (!sessions.has(id)) return { ok: false, error: '会话不存在' };
    sessions.delete(id);
    if (activeSessionId === id) {
      activeSessionId = null; ensureSession();
      history.length = 0;
    }
    persistHistory(); persistSessions();
    return { ok: true };
  }
  function currentSession() { return activeSessionId; }
  function testConfig() {
    // 放宽测试：很多新模型（推理模型/deepseek-flash 等）回复在 reasoning_content 里，
    // 或 max_tokens 太小时 content 为空但 API 本身正常。只要choices有返回就算连接成功。
    return apiRequest({ model: ctx.getConfig().model, messages: [{ role: 'user', content: '请只回复两个字：收到' }], max_tokens: 64 }, 30000)
      .then(r => {
        const choice = r.choices && r.choices[0];
        if (!choice) return { ok: false, error: '接口未返回内容，请检查模型名是否正确' };
        const msg = choice.message || {};
        let content = msg.content;
        // 兼容把回复放在 reasoning_content / reasoning 里的模型
        if (!content && (msg.reasoning_content || msg.reasoning)) content = '（模型返回了推理内容，连接正常）';
        // content 为 null/空但 API 正常响应且有 finish_reason，也算成功
        if (!content && (choice.finish_reason || msg.tool_calls)) content = '（接口连通，模型返回为空，可正常使用）';
        return { ok: true, reply: String(content || '连接正常').slice(0, 80) };
      })
      .catch(e => ({ ok: false, error: e.message }));
  }

  // 从 API 拉取可用模型列表（OpenAI 兼容 /models 端点）
  // cfgOverride 允许先保存用户刚输入但还没点"保存"的 URL/Key
  async function listModels(cfgOverride) {
    try {
      const cfg = Object.assign({}, ctx.getConfig(), cfgOverride || {});
      if (!cfg.baseUrl || !cfg.apiKey) {
        return { ok: false, error: '请先填写 API 地址和 Key' };
      }
      const base = parseBaseUrl(cfg.baseUrl);
      if (!base) return { ok: false, error: 'API 地址格式不对' };
      const path = buildEndpointPath(base, '/models');
      // 用临时 config 覆盖，让 rawRequest 用对 key
      const realGetConfig = ctx.getConfig;
      ctx.getConfig = () => cfg;
      let result;
      try {
        result = await rawRequest({ base, method: 'GET', path, timeoutMs: 20000 });
      } finally {
        ctx.getConfig = realGetConfig;
      }
      const models = (result.data || []).map(m => m.id).filter(Boolean).sort();
      return { ok: true, models };
    } catch (e) {
      return { ok: false, error: friendlyError(e) };
    }
  }

  // 【关键】启动后从磁盘重新灌入数据。
  // 原因：createAssistant 在模块顶层执行，早于 app.whenReady 里的 loadSettings()，
  // 构造时 ctx.loadHistory() 读到的还是空数组，导致内存历史永远为空、重启看不到对话。
  function restoreFromDisk() {
    try {
      const h = ctx.loadHistory && ctx.loadHistory();
      if (Array.isArray(h) && h.length) { history.length = 0; history.push(...h); }
      const ss = ctx.loadSessions && ctx.loadSessions();
      if (ss && Array.isArray(ss.sessions)) {
        sessions.clear();
        for (const s of ss.sessions) {
          if (s && s.id) sessions.set(s.id, { name: s.name || '新会话', group: s.group || '默认', history: Array.isArray(s.history) ? s.history : [], ts: s.ts || Date.now() });
        }
        if (Array.isArray(ss.groups) && ss.groups.length) groups = ss.groups.slice();
        for (const s of sessions.values()) if (s.group && !groups.includes(s.group)) groups.push(s.group);
        activeSessionId = ss.activeId && sessions.has(ss.activeId) ? ss.activeId : null;
      }
      // 确保有活跃会话，并把历史同步到当前会话
      if (!activeSessionId || !sessions.has(activeSessionId)) {
        if (sessions.size) {
          activeSessionId = [...sessions.entries()].sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0))[0][0];
          const cur = sessions.get(activeSessionId);
          if (history.length && (!cur.history || !cur.history.length)) cur.history = history.slice();
          else if (!history.length && cur.history && cur.history.length) history.push(...cur.history);
        } else {
          const id = 's' + Date.now() + '_restore';
          sessions.set(id, { name: '新会话', group: '默认', history: history.slice(), ts: Date.now() });
          activeSessionId = id;
        }
      }
      return { ok: true, history: history.length, sessions: sessions.size };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }

  return { chat, chatStream, clearHistory, getHistory, setHistoryLimit, testConfig, listModels, TOOLS,
    listSessions, newSession, switchSession, renameSession, listGroups, addGroup, renameGroup, deleteGroup, deleteSession, currentSession,
    getContextStats, compressHistory, restoreFromDisk };
}

module.exports = { createAssistant, TOOLS };

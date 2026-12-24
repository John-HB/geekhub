'use strict';
const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, screen, globalShortcut, clipboard, dialog, desktopCapturer, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execSync } = require('child_process');
const os = require('os');
const https = require('https');
const url = require('url');
const crypto = require('crypto');
const { scanTools, getToolsDir } = require('./scanner');
const { createGame, defaultState: defaultGameState } = require('./game');
const { createAssistant } = require('./ai-assistant');
const { createStore: createNoteStore } = require('./knowledge-notes');
const { createPlanStore } = require('./float-plan');
const { execFileSync } = require('child_process');

// Electron 40 已知无害噪音：窗口 destroy() 进行中往 webContents 发送时，内部会打印
// "Render frame was disposed"，此时 isDestroyed()/mainFrame 仍有延迟窗口抓不住。
// 这不是应用错误（功能不受影响），过滤掉避免刷屏；其它 error 照常输出。
const _origConsoleError = console.error.bind(console);
console.error = (...args) => {
  const s = typeof args[0] === 'string' ? args[0] : '';
  if (s.includes('Render frame was disposed') || s.includes('Error sending from webFrameMain')) return;
  _origConsoleError(...args);
};

let mainWindow = null;
let ballWindow = null;
let tray = null;
let quitting = false;
const running = new Map();

const RES = app.isPackaged
  ? path.join(process.resourcesPath, 'app', 'src', 'renderer')
  : path.join(__dirname, 'renderer');
const PETS_DIR = path.join(RES, 'assets', 'pets');   // 三套主题头像
const PET_DIR = path.join(RES, 'assets', 'pet');     // 托盘小图标
const SETTINGS = path.join(app.getPath('userData'), 'settings.json');
// 用户下载的 Live2D 模型存放目录：放 userData 而不是程序安装目录，
// 否则覆盖安装 / 重新编译会把 resources/app 整个换掉，下载的模型全丢
const USER_MODELS_DIR = path.join(app.getPath('userData'), 'live2d');
const APP_BUILD = 'e4fa010';   // 出厂代码对应的源码 commit（打包基础包时更新）
const APP_VERSION = '1.0.1';   // 出厂语义版本（显示用）
let remoteVersion = APP_VERSION;
let updateCommit = '';         // 已热更新到的 commit（'' = 出厂版本）
let lastVersion = '';          // 已更新到的语义版本（用于不依赖 API 的版本检查）
let autoUpdateCheck = true;    // 定期自动检查更新（可在设置页关闭）

let petTheme = '麦小雯';
let uiTheme = 'dark';
let petMode = 'live2d';            // live2d = Live2D 少女 | girl = SVG 少女 | image = 头像图片
let live2dModel = 'Hiyori';        // 当前 Live2D 角色
let live2dSize = 'medium';         // 助手尺寸 small | medium | large | xlarge

// ===== 收藏 / 切换分组 / 养成 / 模式 =====
let favorites = [];                 // 喜欢的模型名数组
let switchGroups = {};              // { 组名: [模型名...] }
let switchGroup = '';               // 当前使用的切换分组名（''=用收藏夹）
let petRunMode = 'fixed';           // fixed | timer（固定 / 定时切换）
let switchInterval = 60;            // 切换间隔（秒）
let petGrowth = { level: 1, exp: 0, onlineMs: 0, lastTick: Date.now() };
let switchTimer = null;
let autoSwitchWindow = null;        // 分组管理窗口
let searchWindow = null;            // 全局搜索窗口
let drawerWindow = null;            // 桌面悬浮抽屉窗口
let monitorWindow = null;           // 系统监控悬浮窗
let clipboardHistory = [];          // 剪贴板历史（仅本地独立文件，不进 settings.json）
const CLIP_FILE = path.join(app.getPath('userData'), 'clipboard-history.json');
let clipboardWatchEnabled = false;  // 隐私优先：默认不记录剪贴板（用户可在设置页开启）
let noteWindow = null;              // 便签窗口
let noteText = '';                  // 便签内容
let mdWindow = null;                // Markdown 预览窗口
let aiWindow = null;                // AI 助手聊天窗口
let floatPlanWindow = null;         // 桌面悬浮计划清单（AI 助手内嵌功能）
const planStore = createPlanStore(path.join(app.getPath('userData'), 'float-plan.json'));
let aiConfig = { baseUrl: '', apiKey: '', model: '', systemPrompt: '', contextSize: 8192, historyLimit: 400 }; // AI 助手配置（存 settings.json）
let aiConfigs = [];  // 历史配置 [{ name, baseUrl, apiKey, model, systemPrompt, contextSize }]
let aiHistory = [];       // 当前会话对话历史（持久化，重启不丢）
let aiSessionsSaved = null; // 会话列表 { sessions:[{id,name,history,ts}], activeId }
let aiMemory = {};                  // AI 助手长期记忆 { key: value }
// 故障速查本：现场问题记录（现象/原因/解法/触发词），独立文件存储
const ISSUES_FILE = path.join(app.getPath('userData'), 'issues.json');
const KNOWLEDGE_FILE = path.join(app.getPath('userData'), 'knowledge-notes.json');
const noteStore = createNoteStore(KNOWLEDGE_FILE);
let issues = [];                    // [{ id, title, symptom, cause, fix, tags:[], hits, createdAt, updatedAt }]
let todos = [];                     // 助手待办事项 [{id,text,done,priority,createdAt,doneAt}]
let gameState = defaultGameState(); // 助手小游戏状态（钓鱼/闯关）
let dailyData = { lastCheckin: '', streak: 0, tasks: {}, taskDate: '' };  // 签到与每日任务
// 经济系统：金币 / 背包 / 体力 / 打工
let coins = 100;                    // 金币
let inventory = {};                 // { 物品key: 数量 }
let workState = { active: false, job: '', endsAt: 0 };   // 当前打工状态
let bagSlots = {};                  // { 格子索引: 物品key } 拖拽布局
let desktopGroups = {};             // { 组名: [项ID...] } 桌面整理文件组
let desktopItemMap = {};            // { itemId: {path,name,type} } 路径映射（含非桌面项）
// 助手互动：好感度 / 心情 / 装扮（按角色独立）
let petBond = {};                   // { 角色名: { affection, mood, fedAt, pettedAt, outfit } }
function loadSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf-8'));
    if (s.petTheme) petTheme = s.petTheme;
    if (s.uiTheme) uiTheme = s.uiTheme;
    if (s.petMode) petMode = s.petMode;
    if (s.live2dModel) live2dModel = s.live2dModel;
    if (s.live2dSize) live2dSize = s.live2dSize;
    if (s.followSpeed) followSpeed = s.followSpeed;
    if (s.eyeSpeed) eyeSpeed = s.eyeSpeed;
    if (Array.isArray(s.favorites)) favorites = s.favorites;
    if (s.switchGroups && typeof s.switchGroups === 'object') switchGroups = s.switchGroups;
    if (s.switchGroup) switchGroup = s.switchGroup;
    if (s.petRunMode) petRunMode = s.petRunMode;
    if (s.switchInterval) switchInterval = s.switchInterval;
    if (s.petBond && typeof s.petBond === 'object') petBond = s.petBond;
    if (s.aiConfig && typeof s.aiConfig === 'object') aiConfig = Object.assign(aiConfig, s.aiConfig);
    if (Array.isArray(s.aiConfigs)) aiConfigs = s.aiConfigs;
    if (Array.isArray(s.aiHistory)) aiHistory = s.aiHistory;
    if (s.aiSessionsSaved && typeof s.aiSessionsSaved === 'object') aiSessionsSaved = s.aiSessionsSaved;
    // 会话丢失防护：仅当主文件损坏、缺少 aiSessionsSaved 字段（异常）时才从 .autobak 恢复
    // 用户主动删除会话是合法操作，主文件仍有该字段，不会被误恢复
    try {
      const hasField = Object.prototype.hasOwnProperty.call(s, 'aiSessionsSaved');
      if (!hasField || !s.aiSessionsSaved) {
        const bakPath = SETTINGS + '.autobak';
        if (fs.existsSync(bakPath)) {
          const b = JSON.parse(fs.readFileSync(bakPath, 'utf-8'));
          if (b && b.aiSessionsSaved && Array.isArray(b.aiSessionsSaved.sessions) && b.aiSessionsSaved.sessions.length) {
            aiSessionsSaved = b.aiSessionsSaved;
            if (Array.isArray(b.aiHistory) && (!Array.isArray(aiHistory) || !aiHistory.length)) aiHistory = b.aiHistory;
            try { console.log('[GeekHub] 主设置缺失会话字段，已从自动备份恢复 ' + b.aiSessionsSaved.sessions.length + ' 个会话'); } catch (e) {}
          }
        }
      }
    } catch (e) {}
    if (s.aiMemory && typeof s.aiMemory === 'object') aiMemory = s.aiMemory;
    if (Array.isArray(s.todos)) todos = s.todos.filter(t => t && t.text);
    if (s.gameState && typeof s.gameState === 'object') {
      gameState = Object.assign(defaultGameState(), s.gameState);
      if (!gameState.fish) gameState.fish = defaultGameState().fish;
      if (!gameState.adventure) gameState.adventure = defaultGameState().adventure;
    }
    if (s.outfitFamilies && typeof s.outfitFamilies === 'object') Object.assign(OUTFIT_FAMILIES, s.outfitFamilies);
    if (s.desktopGroups && typeof s.desktopGroups === 'object') desktopGroups = s.desktopGroups;
    if (s.desktopItemMap && typeof s.desktopItemMap === 'object') desktopItemMap = s.desktopItemMap;
    if (s.drawerStyle && typeof s.drawerStyle === 'object') drawerStyle = Object.assign(drawerStyle, s.drawerStyle);
    if (typeof s.drawerRoot === 'string') drawerRoot = s.drawerRoot;
    if (typeof s.petFps === 'number') petFps = s.petFps;
    if (s.customNames && typeof s.customNames === 'object') Object.assign(MODEL_NAMES, s.customNames);
    if (typeof s.clipboardWatch === 'boolean') clipboardWatchEnabled = s.clipboardWatch;
    // 迁移：旧版把剪贴板内容写进了 settings.json（会随 Roaming/同步目录跨设备传播）→ 清除
    if (Array.isArray(s.clipboardHistory) && s.clipboardHistory.length) {
      try {
        const sj = JSON.parse(fs.readFileSync(SETTINGS, 'utf-8'));
        delete sj.clipboardHistory;
        fs.writeFileSync(SETTINGS, JSON.stringify(sj));
      } catch (e) {}
    }
    if (typeof s.noteText === 'string') noteText = s.noteText;
    if (typeof s.coins === 'number') coins = s.coins;
    if (s.inventory && typeof s.inventory === 'object') inventory = s.inventory;
    if (s.bagSlots && typeof s.bagSlots === 'object') bagSlots = s.bagSlots;
    if (s.workState && typeof s.workState === 'object') workState = Object.assign(workState, s.workState);
    if (s.dailyData && typeof s.dailyData === 'object') dailyData = Object.assign(dailyData, s.dailyData);
    if (s.petGrowth && typeof s.petGrowth === 'object') {
      petGrowth = Object.assign(petGrowth, s.petGrowth);
      // v2 迁移：旧版 10 级制 → 90 阶制
      if (petGrowth.growthVersion !== 2) {
        petGrowth.level = Math.min(MAX_STAGE(), Math.max(1, stageForExp(petGrowth.exp || 0)));
        petGrowth.growthVersion = 2;
      }
      // v3 迁移：旧曲线（满级约 66 万经验，7.6 天）→ 新三年慢速曲线（满级 9460 万）
      // 按"进度百分比"折算，保住老用户的相对进度，不让他们一夜回到第一阶
      if (petGrowth.growthVersion === 2) {
        const OLD_MAX_EXP = 660000;
        // 优先按在线时长换算（在线秒数≈旧经验），更可靠；异常时退回经验比例
        let ratio;
        if (petGrowth.onlineMs > 0) ratio = (petGrowth.onlineMs / 1000) / OLD_MAX_EXP;
        else ratio = (petGrowth.exp || 0) / OLD_MAX_EXP;
        ratio = Math.max(0, Math.min(1, ratio));
        petGrowth.exp = Math.floor(ratio * MAX_EXP);
        petGrowth.level = Math.min(MAX_STAGE(), Math.max(1, stageForExp(petGrowth.exp)));
        petGrowth.growthVersion = 3;
      }
    }
    if (s.levelSystem && LEVEL_SYSTEMS.some(x => x.key === s.levelSystem)) levelSystemKey = s.levelSystem;
    if (typeof s.updateCommit === 'string') updateCommit = s.updateCommit;
    if (typeof s.lastVersion === 'string') lastVersion = s.lastVersion;
    if (typeof s.autoUpdateCheck === 'boolean') autoUpdateCheck = s.autoUpdateCheck;
    phys.follow = !!s.followMouse;
    if (phys.follow) phys.mode = 'follow';
  } catch (e) {}
}
// 设置备份：保留最后一份「有会话数据」的快照，主文件会话异常清空时可恢复
// 注意：用户主动删光会话是合法操作，此时也会写备份，但恢复只有当主文件"损坏/无会话字段"时才触发
let _lastGoodSessions = null;
function backupSettings() {
  try {
    const ss = aiSessionsSaved;
    if (!ss || !Array.isArray(ss.sessions)) return;
    // 记住最后一次含会话的快照（内存态）
    if (ss.sessions.length > 0) {
      _lastGoodSessions = JSON.parse(JSON.stringify(ss));
      fs.writeFileSync(SETTINGS + '.autobak', JSON.stringify({ aiSessionsSaved: _lastGoodSessions, aiHistory }));
    }
  } catch (e) {}
}
function saveSettings() {
  try { backupSettings(); } catch (e) {}
  try { fs.writeFileSync(SETTINGS, JSON.stringify({
    petTheme, uiTheme, petMode, live2dModel, live2dSize, followSpeed, eyeSpeed,
    followMouse: phys.follow, favorites, switchGroups, switchGroup, petRunMode,
    switchInterval, petGrowth, petBond, noteText, dailyData,
    coins, inventory, workState, gameState, aiConfig, aiConfigs, aiHistory, aiSessionsSaved, aiMemory, todos, bagSlots, clipboardWatch: clipboardWatchEnabled,
    outfitFamilies: OUTFIT_FAMILIES, customNames: MODEL_NAMES, desktopGroups, desktopItemMap, drawerStyle, drawerRoot, petFps,
    levelSystem: levelSystemKey, updateCommit, autoUpdateCheck, lastVersion
  })); } catch (e) {}
}
// 列出可用的 Live2D 角色（assets/live2d 下带 model3.json 的目录）
function live2dModels() {
  const names = new Set();
  // 收集内置模型目录 + 用户下载目录（userData/live2d）的全部子目录名
  const roots = [path.join(RES, 'assets', 'live2d'), USER_MODELS_DIR];
  for (const root of roots) {
    try {
      const all = fs.readdirSync(root, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('.'));
      // 有 model json 的才算模型
      for (const e of all) {
        if (findModelFile(e.name)) names.add(e.name);
      }
      // 兜底：findModelFile 因文件名格式差异扫不到、但目录里确有 json，也展示
      for (const e of all) {
        if (names.has(e.name)) continue;
        try {
          if (fs.readdirSync(path.join(root, e.name)).some(f => f.endsWith('.json'))) names.add(e.name);
        } catch (x) {}
      }
    } catch (e) {}
  }
  const models = [...names].sort();
  return models.length ? models : ['Hiyori'];
}
const MODEL_NAMES = {
  'Mao': '魔法少女 Mao', 'hiyori': '日和 Hiyori', 'Haru': '春 Haru',
  'izumi': '泉 Izumi', 'chitose': '千岁 Chitose', 'hibiki': '响 Hibiki',
  'koharu': '小春 Koharu', 'tsumiki': '积木 Tsumiki', 'shizuku': '雫 Shizuku',
  'Rice': '饭团 Rice', 'Wanko': '小狗 Wanko',
  'hijiki': '黑猫 Hijiki', 'tororo': '白猫 Tororo', 'plt': '血小板',
  'epsilon2_1': '机器人 Epsilon', 'mikoto': '美琴', 'miku': '初音 Miku',
  'umaru': '小埋', 'platelet': '血小板工作细胞',
  'nico': '初音 Nico', 'z16': 'Z16', 'unitychan': 'Unity 酱', 'haruto': '春人 Haruto',
  'niziiro_mao': '虹色 Mao（彩色版）',
  'mao_sakura': '樱花版 Mao（粉）', 'mao_mint': '薄荷版 Mao（绿）',
  'mao_crimson': '绯红版 Mao（红）', 'mao_gold': '鎏金版 Mao（金）',
  'Ren': '莲 Ren', 'Mark': '马克 Mark',
  'azur_lafei': '碧蓝航线·拉菲', 'azur_biaoqiang': '碧蓝航线·标枪',
  'azur_pinghai': '碧蓝航线·平海', 'azur_xuefeng': '碧蓝航线·雪风'
};
function modelDisplayName(n) {
  if (MODEL_NAMES[n]) return MODEL_NAMES[n];
  if (n.startsWith('azur_')) return '碧蓝航线·' + n.slice(5);
  if (n.startsWith('noah_')) return '诺亚幻想·' + n.slice(5);
  if (n.startsWith('food_')) return '食物语·' + n.slice(5);
  return n;
}
let pickerWindow = null;
// ===== 更新日志：从 GitHub 拉 CHANGELOG.md，软件内可查看本次及历史记录 =====
let changelogWindow = null;
let _changelogCache = null, _changelogTs = 0;
function changelogGet() {
  // 缓存降到1分钟：日志频繁更新，缓存太久会看不到新版本记录
  if (_changelogCache && Date.now() - _changelogTs < 60000) return Promise.resolve(_changelogCache);
  // 【关键】不能优先读固定 commit（HUB_COMMIT 指旧版本 → 日志永远停在旧版）。
  // 改为多源并发读取，取「最新版本记录」的那份，避免 CDN 缓存旧日志误导。
  const ts = Date.now();
  const branchLog = `https://raw.githubusercontent.com/${HUB_OWNER}/${HUB_REPO}/${HUB_BRANCH}/CHANGELOG.md`;
  const sources = [
    `https://api.github.com/repos/${HUB_OWNER}/${HUB_REPO}/contents/CHANGELOG.md?ref=${HUB_BRANCH}&t=${ts}`,
    branchLog + '?t=' + ts,
    `https://github.com/${HUB_OWNER}/${HUB_REPO}/raw/refs/heads/${HUB_BRANCH}/CHANGELOG.md?x=${ts}`,
    `https://gh-proxy.com/` + branchLog,
    `https://cdn.jsdelivr.net/gh/${HUB_OWNER}/${HUB_REPO}@${HUB_BRANCH}/CHANGELOG.md?t=${ts}`,
    `https://raw.githubusercontent.com/${HUB_OWNER}/${HUB_REPO}/main/CHANGELOG.md?t=${ts}`
  ];
  const tryGet = (u) => httpsGet(u, 20000).then(b => b.toString('utf-8')).catch(() => null);
  // 从日志文本里解析出最新版本 vX.Y.Z
  const headVersion = (t) => {
    if (!t || !t.includes('#')) return null;
    const m = t.match(/##\s*v?(\d+\.\d+\.\d+)/i);
    return m ? m[1] : null;
  };
  return Promise.all(sources.map(async (u) => {
    let t = await tryGet(u);
    if (t && u.includes('api.github.com/contents')) {
      try { const meta = JSON.parse(t); t = Buffer.from(meta.content, 'base64').toString('utf-8'); } catch (e) { return null; }
    }
    return t;
  })).then(list => {
    let best = null, bestV = null;
    for (const t of list) {
      const v = headVersion(t);
      if (!v) continue;
      if (!bestV || verCompare(v, bestV) > 0) { bestV = v; best = t; }
    }
    if (best) { _changelogCache = best; _changelogTs = Date.now(); }
    return best;
  });
}
ipcMain.handle('changelog-get', () => changelogGet());
function openChangelog() {
  if (changelogWindow && !changelogWindow.isDestroyed()) { changelogWindow.focus(); return; }
  changelogWindow = new BrowserWindow({
    width: 760, height: 660, minWidth: 560, minHeight: 400,
    title: 'GeekHub 更新日志', backgroundColor: '#1e1e1e',
    webPreferences: { contextIsolation: false, nodeIntegration: false }
  });
  // 用 data URL 内联整个页面：不依赖 changelog.html / changelog-preload.js 两个新文件，
  // 避免增量更新只拉了 main.js 时窗口空白
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>更新日志</title>
<style>body{margin:0;background:#1e1e1e;color:#e8e8e8;font-family:'Microsoft YaHei',sans-serif;font-size:14px}
.head{padding:16px 24px;border-bottom:1px solid #333;display:flex;align-items:center;justify-content:space-between}
.head h2{margin:0;font-size:17px} .head a{color:#0a84ff;font-size:12px}
#body{padding:18px 26px 40px;line-height:1.75;max-width:900px;margin:0 auto}
#body h1{font-size:22px;margin:8px 0 16px}#body h2{font-size:16px;color:#5ac8fa;margin:24px 0 8px;padding-bottom:5px;border-bottom:1px solid #333}
#body h3{font-size:14px;color:#ffd60a;margin:16px 0 6px}#body ul{padding-left:22px}#body li{margin:3px 0}#body p{color:#bbb;margin:6px 0}
#body code{background:#2a2a2a;padding:1px 5px;border-radius:4px;font-size:12px}.err{color:#ff8d88}</style></head><body>
<div class="head"><h2>📜 更新日志</h2><a href="https://github.com/John-HB/geekhub/blob/main/CHANGELOG.md" target="_blank">在 GitHub 上查看 ↗</a></div>
<div id="body"><p>正在加载…</p></div><script>
function esc(s){return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}
function inline(s){return esc(s).replace(/\\*\\*(.+?)\\*\\*/g,'<b>$1</b>').replace(/\\\`(.+?)\\\`/g,'<code>$1</code>')}
function render(md){const lines=md.split(/\\r?\\n/);let h='',list=false;const flush=()=>{if(list){h+='</ul>';list=false}};
for(const ln of lines){const t=ln.trim();
if(t.startsWith('## ')){flush();h+='<h2>'+inline(t.slice(3))+'</h2>'}
else if(t.startsWith('### ')){flush();h+='<h3>'+inline(t.slice(4))+'</h3>'}
else if(t.startsWith('# ')){flush();h+='<h1>'+inline(t.slice(2))+'</h1>'}
else if(/^[-*] /.test(t)){if(!list){h+='<ul>';list=true}h+='<li>'+inline(t.slice(2))+'</li>'}
else if(!t){flush()}else{flush();h+='<p>'+inline(t)+'</p>'}}
flush();document.getElementById('body').innerHTML=h}
window.__setLog = render;
</script></body></html>`;
  changelogWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  changelogGet().then(md => {
    if (changelogWindow && !changelogWindow.isDestroyed()) {
      changelogWindow.webContents.executeJavaScript('window.__setLog(' + JSON.stringify(md || '') + ')').catch(() => {
        changelogWindow.webContents.executeJavaScript(`document.getElementById('body').innerHTML='<p class="err">加载失败，请点击右上角在 GitHub 查看</p>'`).catch(() => {});
      });
      if (!md) changelogWindow.webContents.executeJavaScript(`document.getElementById('body').innerHTML='<p class="err">加载失败，请点击右上角在 GitHub 查看</p>'`).catch(() => {});
    }
  }).catch(() => {});
  changelogWindow.on('closed', () => { changelogWindow = null; });
  changelogWindow.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}
ipcMain.handle('changelog-open', () => openChangelog());

function openPicker() {
  if (pickerWindow && !pickerWindow.isDestroyed()) { pickerWindow.focus(); return; }
  const d = ballDims();
  pickerWindow = new BrowserWindow({
    width: 860, height: 620, minWidth: 700, minHeight: 500,
    title: '选择助手', backgroundColor: '#1e1e1e',
    webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true }
  });
  pickerWindow.loadFile(path.join(RES, 'pet-picker.html'));
  pickerWindow.on('closed', () => { pickerWindow = null; });
  ensureThumbs();   // 打开选择器时后台补缩略图
}
// 缩略图：为没有缩略图的模型后台并发截图（thumbBusy 等定义在下方缩略图段落）
// ===== 系统监控（CPU / 内存 / 网速 / 磁盘） =====
let _cpuPrev = null;
let _netPrev = null;
let _sysHistory = [];   // 最近 60 个采样点
function cpuUsage() {
  const cpus = os.cpus();
  let idle = 0, total = 0;
  cpus.forEach(c => c.times && Object.keys(c.times).forEach(k => {
    total += c.times[k]; if (k === 'idle') idle += c.times[k];
  }));
  const pct = total > 0 ? (1 - idle / total) * 100 : 0;
  if (!_cpuPrev || _cpuPrev.total !== total) { _cpuPrev = { idle, total }; return Math.max(0, Math.min(100, pct)); }
  return Math.max(0, Math.min(100, pct));
}
function sysSnapshot() {
  const total = os.totalmem(), free = os.freemem();
  const memPct = (1 - free / total) * 100;
  const cpu = cpuUsage();
  const snap = {
    cpu: Math.round(cpu), mem: Math.round(memPct),
    memUsedMB: Math.round((total - free) / 1048576), memTotalMB: Math.round(total / 1048576),
    uptime: Math.round(os.uptime()),
    cores: os.cpus().length,
    ts: Date.now()
  };
  _sysHistory.push(snap);
  if (_sysHistory.length > 60) _sysHistory.shift();
  return snap;
}
let _sysTimer = null;
let _clipTimer = null;
function saveClipboardHistory() {
  try { fs.writeFileSync(CLIP_FILE, JSON.stringify(clipboardHistory)); } catch (e) {}
}
function loadClipboardHistory() {
  try {
    const v = JSON.parse(fs.readFileSync(CLIP_FILE, 'utf-8'));
    if (Array.isArray(v)) clipboardHistory = v.slice(0, 100);
  } catch (e) {}
}
function startClipboardWatch() {
  if (_clipTimer) return;
  let last = clipboard.readText();
  _clipTimer = setInterval(() => {
    try {
      if (!clipboardWatchEnabled) return;   // 默认不记录
      const text = clipboard.readText();
      if (text && text !== last && text.length < 100000) {
        last = text;
        clipboardHistory.unshift({ text, ts: Date.now() });
        if (clipboardHistory.length > 100) clipboardHistory.length = 100;
        saveClipboardHistory();   // 独立文件，不写 settings.json
      }
    } catch (e) {}
  }, 1000);
}

function startSysMonitor() {
  if (_sysTimer) return;
  sysSnapshot();
  _sysTimer = setInterval(() => {
    const snap = sysSnapshot();
    // 助手联动：系统压力高时通知渲染层（双检 webContents，窗口关闭瞬间有竞态）
    if (ballWindow && !ballWindow.isDestroyed() && ballWindow.webContents && !ballWindow.webContents.isDestroyed()) {
      try { ballWindow.webContents.send('sys-state', snap); } catch (e) {}
    }
    // 监控窗口
    if (monitorWindow && !monitorWindow.isDestroyed() && monitorWindow.webContents && !monitorWindow.webContents.isDestroyed() && monitorWindow.isVisible()) {
      try { monitorWindow.webContents.send('sys-update', { snap, history: _sysHistory }); } catch (e) {}
    }
  }, 3000);
}

// ===== 助手互动：喂食 / 摸头 / 装扮 =====
const FOODS = [
  { key: 'candy',  name: '糖果',   icon: '🍬', affection: 3, mood: 12 },
  { key: 'cake',   name: '蛋糕',   icon: '🍰', affection: 6, mood: 18 },
  { key: 'rice',   name: '饭团',   icon: '🍙', affection: 5, mood: 14 },
  { key: 'tea',    name: '红茶',   icon: '🍵', affection: 2, mood: 8 },
  { key: 'fish',   name: '小鱼干', icon: '🐟', affection: 4, mood: 16 }
];
// ===== 物品与商店体系 =====
// type: food(心情/好感) | toy(心情) | gift(好感) | potion(体力) | exp(经验) | outfit(装扮)
const ITEMS = {
  apple: { name:'苹果', icon:'🍎', type:'food', price:9, desc:'心情 +8，好感 +3', mood:8, affection:3 },
  banana: { name:'香蕉', icon:'🍌', type:'food', price:8, desc:'心情 +7，好感 +2', mood:7, affection:2 },
  orange: { name:'橙子', icon:'🍊', type:'food', price:9, desc:'心情 +9，好感 +3', mood:9, affection:3 },
  grape: { name:'葡萄', icon:'🍇', type:'food', price:12, desc:'心情 +11，好感 +4', mood:11, affection:4 },
  strawberry: { name:'草莓', icon:'🍓', type:'food', price:12, desc:'心情 +12，好感 +4', mood:12, affection:4 },
  watermelon: { name:'西瓜', icon:'🍉', type:'food', price:15, desc:'心情 +15，好感 +5', mood:15, affection:5 },
  peach: { name:'桃子', icon:'🍑', type:'food', price:11, desc:'心情 +10，好感 +4', mood:10, affection:4 },
  pear: { name:'梨', icon:'🍐', type:'food', price:9, desc:'心情 +8，好感 +3', mood:8, affection:3 },
  cherry: { name:'樱桃', icon:'🍒', type:'food', price:10, desc:'心情 +10，好感 +3', mood:10, affection:3 },
  lemon: { name:'柠檬', icon:'🍋', type:'food', price:8, desc:'心情 +8，好感 +2', mood:8, affection:2 },
  bread: { name:'面包', icon:'🍞', type:'food', price:10, desc:'心情 +10，好感 +3', mood:10, affection:3 },
  croissant: { name:'可颂', icon:'🥐', type:'food', price:14, desc:'心情 +13，好感 +4', mood:13, affection:4 },
  donut: { name:'甜甜圈', icon:'🍩', type:'food', price:13, desc:'心情 +14，好感 +4', mood:14, affection:4 },
  cookie: { name:'曲奇', icon:'🍪', type:'food', price:9, desc:'心情 +9，好感 +3', mood:9, affection:3 },
  pancake: { name:'松饼', icon:'🥞', type:'food', price:15, desc:'心情 +15，好感 +5', mood:15, affection:5 },
  waffle: { name:'华夫饼', icon:'🧇', type:'food', price:15, desc:'心情 +15，好感 +5', mood:15, affection:5 },
  muffin: { name:'玛芬', icon:'🧁', type:'food', price:12, desc:'心情 +12，好感 +4', mood:12, affection:4 },
  pie: { name:'派', icon:'🥧', type:'food', price:18, desc:'心情 +17，好感 +6', mood:17, affection:6 },
  chocolate: { name:'巧克力', icon:'🍫', type:'food', price:12, desc:'心情 +13，好感 +4', mood:13, affection:4 },
  candy: { name:'糖果', icon:'🍬', type:'food', price:5, desc:'心情 +12，好感 +3', mood:12, affection:3 },
  lollipop: { name:'棒棒糖', icon:'🍭', type:'food', price:7, desc:'心情 +13，好感 +3', mood:13, affection:3 },
  marshmallow: { name:'棉花糖', icon:'🍡', type:'food', price:8, desc:'心情 +12，好感 +3', mood:12, affection:3 },
  icecream: { name:'冰淇淋', icon:'🍦', type:'food', price:15, desc:'心情 +22，好感 +5', mood:22, affection:5 },
  cake: { name:'蛋糕', icon:'🍰', type:'food', price:12, desc:'心情 +18，好感 +6', mood:18, affection:6 },
  cakebig: { name:'特大蛋糕', icon:'🎂', type:'food', price:40, desc:'心情 +35，好感 +15', mood:35, affection:15 },
  cupcake: { name:'纸杯蛋糕', icon:'🧁', type:'food', price:14, desc:'心情 +16，好感 +5', mood:16, affection:5 },
  pudding: { name:'布丁', icon:'🍮', type:'food', price:13, desc:'心情 +15，好感 +5', mood:15, affection:5 },
  milk: { name:'牛奶', icon:'🥛', type:'food', price:8, desc:'心情 +10，好感 +3', mood:10, affection:3 },
  tea: { name:'红茶', icon:'🍵', type:'food', price:4, desc:'心情 +8，好感 +2', mood:8, affection:2 },
  greentea: { name:'绿茶', icon:'🍵', type:'food', price:5, desc:'心情 +9，好感 +2', mood:9, affection:2 },
  coffee: { name:'咖啡', icon:'☕', type:'food', price:7, desc:'心情 +10，好感 +2', mood:10, affection:2 },
  juice: { name:'果汁', icon:'🧃', type:'food', price:9, desc:'心情 +12，好感 +3', mood:12, affection:3 },
  soda: { name:'汽水', icon:'🥤', type:'food', price:8, desc:'心情 +11，好感 +2', mood:11, affection:2 },
  honey: { name:'蜂蜜', icon:'🍯', type:'food', price:12, desc:'心情 +10，好感 +4', mood:10, affection:4 },
  rice: { name:'饭团', icon:'🍙', type:'food', price:9, desc:'心情 +14，好感 +5', mood:14, affection:5 },
  sushi: { name:'寿司', icon:'🍣', type:'food', price:22, desc:'心情 +18，好感 +7', mood:18, affection:7 },
  noodle: { name:'拉面', icon:'🍜', type:'food', price:20, desc:'心情 +20，好感 +8', mood:20, affection:8 },
  hotpot: { name:'小火锅', icon:'🍲', type:'food', price:60, desc:'心情 +40，好感 +20', mood:40, affection:20 },
  pizza: { name:'披萨', icon:'🍕', type:'food', price:25, desc:'心情 +22，好感 +8', mood:22, affection:8 },
  burger: { name:'汉堡', icon:'🍔', type:'food', price:20, desc:'心情 +18，好感 +7', mood:18, affection:7 },
  fries: { name:'薯条', icon:'🍟', type:'food', price:12, desc:'心情 +13，好感 +4', mood:13, affection:4 },
  taco: { name:'塔可', icon:'🌮', type:'food', price:18, desc:'心情 +17，好感 +6', mood:17, affection:6 },
  fish: { name:'小鱼干', icon:'🐟', type:'food', price:10, desc:'心情 +16，好感 +4', mood:16, affection:4 },
  shrimp: { name:'虾', icon:'🦐', type:'food', price:18, desc:'心情 +17，好感 +6', mood:17, affection:6 },
  crab: { name:'螃蟹', icon:'🦀', type:'food', price:30, desc:'心情 +22，好感 +9', mood:22, affection:9 },
  squid: { name:'鱿鱼', icon:'🦑', type:'food', price:20, desc:'心情 +18，好感 +7', mood:18, affection:7 },
  egg: { name:'鸡蛋', icon:'🥚', type:'food', price:6, desc:'心情 +7，好感 +2', mood:7, affection:2 },
  cheese: { name:'奶酪', icon:'🧀', type:'food', price:14, desc:'心情 +12，好感 +5', mood:12, affection:5 },
  butter: { name:'黄油', icon:'🧈', type:'food', price:12, desc:'心情 +10，好感 +4', mood:10, affection:4 },
  yogurt: { name:'酸奶', icon:'🥛', type:'food', price:10, desc:'心情 +11，好感 +4', mood:11, affection:4 },
  corn: { name:'玉米', icon:'🌽', type:'food', price:10, desc:'心情 +10，好感 +4', mood:10, affection:4 },
  carrot: { name:'胡萝卜', icon:'🥕', type:'food', price:7, desc:'心情 +8，好感 +3', mood:8, affection:3 },
  tomato: { name:'番茄', icon:'🍅', type:'food', price:8, desc:'心情 +9，好感 +3', mood:9, affection:3 },
  potato: { name:'土豆', icon:'🥔', type:'food', price:7, desc:'心情 +8，好感 +3', mood:8, affection:3 },
  mushroom: { name:'蘑菇', icon:'🍄', type:'food', price:9, desc:'心情 +9，好感 +4', mood:9, affection:4 },
  cucumber: { name:'黄瓜', icon:'🥒', type:'food', price:7, desc:'心情 +8，好感 +2', mood:8, affection:2 },
  onion: { name:'洋葱', icon:'🧅', type:'food', price:6, desc:'心情 +7，好感 +2', mood:7, affection:2 },
  garlic: { name:'大蒜', icon:'🧄', type:'food', price:6, desc:'心情 +6，好感 +2', mood:6, affection:2 },
  almond: { name:'杏仁', icon:'🌰', type:'food', price:11, desc:'心情 +9，好感 +4', mood:9, affection:4 },
  peanut: { name:'花生', icon:'🥜', type:'food', price:8, desc:'心情 +9，好感 +3', mood:9, affection:3 },
  walnut: { name:'核桃', icon:'🌰', type:'food', price:14, desc:'心情 +11，好感 +5', mood:11, affection:5 },
  cashew: { name:'腰果', icon:'🥜', type:'food', price:15, desc:'心情 +12，好感 +5', mood:12, affection:5 },
  coconut: { name:'椰子', icon:'🥥', type:'food', price:16, desc:'心情 +14，好感 +5', mood:14, affection:5 },
  mango: { name:'芒果', icon:'🥭', type:'food', price:14, desc:'心情 +14，好感 +5', mood:14, affection:5 },
  pineapple: { name:'菠萝', icon:'🍍', type:'food', price:15, desc:'心情 +15，好感 +5', mood:15, affection:5 },
  kiwi: { name:'猕猴桃', icon:'🥝', type:'food', price:12, desc:'心情 +12，好感 +4', mood:12, affection:4 },
  blueberry: { name:'蓝莓', icon:'🫐', type:'food', price:14, desc:'心情 +13，好感 +5', mood:13, affection:5 },
  raspberry: { name:'树莓', icon:'🍓', type:'food', price:15, desc:'心情 +14，好感 +5', mood:14, affection:5 },
  fig: { name:'无花果', icon:'🫒', type:'food', price:13, desc:'心情 +12，好感 +4', mood:12, affection:4 },
  olive: { name:'橄榄', icon:'🫒', type:'food', price:10, desc:'心情 +9，好感 +3', mood:9, affection:3 },
  avocado: { name:'牛油果', icon:'🥑', type:'food', price:18, desc:'心情 +14，好感 +6', mood:14, affection:6 },
  pumpkin: { name:'南瓜', icon:'🎃', type:'food', price:12, desc:'心情 +11，好感 +4', mood:11, affection:4 },
  lotus: { name:'莲子', icon:'🪷', type:'food', price:16, desc:'心情 +13，好感 +5', mood:13, affection:5 },
  chestnut: { name:'栗子', icon:'🌰', type:'food', price:13, desc:'心情 +12，好感 +4', mood:12, affection:4 },
  ginger: { name:'生姜', icon:'🫚', type:'food', price:7, desc:'心情 +7，好感 +2', mood:7, affection:2 },
  mint: { name:'薄荷', icon:'🌿', type:'food', price:6, desc:'心情 +8，好感 +2', mood:8, affection:2 },
  cinnamon: { name:'肉桂', icon:'🪵', type:'food', price:10, desc:'心情 +9，好感 +3', mood:9, affection:3 },
  vanilla: { name:'香草', icon:'🌼', type:'food', price:14, desc:'心情 +11，好感 +4', mood:11, affection:4 },
  ball: { name:'毛线球', icon:'🧶', type:'toy', price:15, desc:'心情 +20', mood:20 },
  blocks: { name:'积木', icon:'🧱', type:'toy', price:12, desc:'心情 +16', mood:16 },
  kite: { name:'风筝', icon:'🪁', type:'toy', price:22, desc:'心情 +24', mood:24 },
  piano: { name:'小钢琴', icon:'🎹', type:'toy', price:45, desc:'心情 +30', mood:30 },
  game: { name:'游戏机', icon:'🎮', type:'toy', price:55, desc:'心情 +35', mood:35 },
  doll: { name:'洋娃娃', icon:'👧', type:'toy', price:30, desc:'心情 +25', mood:25 },
  teddy: { name:'泰迪熊', icon:'🧸', type:'toy', price:28, desc:'心情 +26', mood:26 },
  robot: { name:'机器人', icon:'🤖', type:'toy', price:50, desc:'心情 +32', mood:32 },
  car: { name:'小汽车', icon:'🚗', type:'toy', price:25, desc:'心情 +22', mood:22 },
  train: { name:'小火车', icon:'🚂', type:'toy', price:35, desc:'心情 +26', mood:26 },
  plane: { name:'纸飞机', icon:'✈️', type:'toy', price:10, desc:'心情 +14', mood:14 },
  boat: { name:'小帆船', icon:'⛵', type:'toy', price:28, desc:'心情 +23', mood:23 },
  puzzle: { name:'拼图', icon:'🧩', type:'toy', price:20, desc:'心情 +20', mood:20 },
  rubik: { name:'魔方', icon:'🎲', type:'toy', price:22, desc:'心情 +21', mood:21 },
  yo: { name:'溜溜球', icon:'🪀', type:'toy', price:12, desc:'心情 +16', mood:16 },
  jump: { name:'跳绳', icon:'🪢', type:'toy', price:15, desc:'心情 +18', mood:18 },
  skate: { name:'滑板', icon:'🛹', type:'toy', price:40, desc:'心情 +28', mood:28 },
  bike: { name:'小自行车', icon:'🚲', type:'toy', price:60, desc:'心情 +34', mood:34 },
  swing: { name:'秋千', icon:'🎠', type:'toy', price:45, desc:'心情 +30', mood:30 },
  carousel: { name:'旋转木马', icon:'🎡', type:'toy', price:70, desc:'心情 +38', mood:38 },
  karaoke: { name:'卡拉OK', icon:'🎤', type:'toy', price:35, desc:'心情 +27', mood:27 },
  drum: { name:'小鼓', icon:'🥁', type:'toy', price:30, desc:'心情 +25', mood:25 },
  violin: { name:'小提琴', icon:'🎻', type:'toy', price:55, desc:'心情 +33', mood:33 },
  flute: { name:'长笛', icon:'🎶', type:'toy', price:40, desc:'心情 +28', mood:28 },
  guitar: { name:'吉他', icon:'🎸', type:'toy', price:50, desc:'心情 +31', mood:31 },
  trumpet: { name:'小号', icon:'🎺', type:'toy', price:38, desc:'心情 +27', mood:27 },
  harp: { name:'竖琴', icon:'🎼', type:'toy', price:75, desc:'心情 +40', mood:40 },
  camera: { name:'相机', icon:'📷', type:'toy', price:60, desc:'心情 +33', mood:33 },
  telescope: { name:'望远镜', icon:'🔭', type:'toy', price:55, desc:'心情 +32', mood:32 },
  microscope: { name:'显微镜', icon:'🔬', type:'toy', price:65, desc:'心情 +35', mood:35 },
  globe: { name:'地球仪', icon:'🌍', type:'toy', price:30, desc:'心情 +24', mood:24 },
  book: { name:'修炼手册', icon:'📖', type:'exp', price:35, desc:'exp +60', exp:60 },
  comic: { name:'漫画书', icon:'📚', type:'toy', price:15, desc:'心情 +17', mood:17 },
  paint: { name:'画笔', icon:'🖌', type:'toy', price:22, desc:'心情 +20', mood:20 },
  palette: { name:'调色盘', icon:'🎨', type:'toy', price:28, desc:'心情 +23', mood:23 },
  clay: { name:'黏土', icon:'🧱', type:'toy', price:14, desc:'心情 +16', mood:16 },
  origami: { name:'折纸', icon:'📄', type:'toy', price:10, desc:'心情 +14', mood:14 },
  stamp: { name:'集邮册', icon:'📮', type:'toy', price:25, desc:'心情 +21', mood:21 },
  chess: { name:'国际象棋', icon:'♟️', type:'toy', price:35, desc:'心情 +25', mood:25 },
  cards: { name:'扑克牌', icon:'🃏', type:'toy', price:12, desc:'心情 +17', mood:17 },
  dice: { name:'骰子', icon:'🎲', type:'toy', price:9, desc:'心情 +14', mood:14 },
  kite2: { name:'风筝升级版', icon:'🎏', type:'toy', price:35, desc:'心情 +28', mood:28 },
  balloon: { name:'气球', icon:'🎈', type:'toy', price:8, desc:'心情 +13', mood:13 },
  bubble: { name:'泡泡机', icon:'🫧', type:'toy', price:16, desc:'心情 +19', mood:19 },
  glow: { name:'荧光棒', icon:'✨', type:'toy', price:12, desc:'心情 +16', mood:16 },
  firework: { name:'烟花', icon:'🎆', type:'toy', price:45, desc:'心情 +30', mood:30 },
  lantern: { name:'灯笼', icon:'🏮', type:'toy', price:24, desc:'心情 +22', mood:22 },
  bell: { name:'铃铛', icon:'🔔', type:'toy', price:18, desc:'心情 +19', mood:19 },
  windchime: { name:'风铃', icon:'🎐', type:'toy', price:28, desc:'心情 +23', mood:23 },
  crystal: { name:'水晶球', icon:'🔮', type:'toy', price:60, desc:'心情 +34', mood:34 },
  flower: { name:'小花束', icon:'💐', type:'gift', price:20, desc:'好感 +12', affection:12 },
  necklace: { name:'项链', icon:'📿', type:'gift', price:45, desc:'好感 +25', affection:25 },
  ring: { name:'戒指', icon:'💍', type:'gift', price:90, desc:'好感 +40', affection:40 },
  letter: { name:'情书', icon:'💌', type:'gift', price:50, desc:'好感 +30', affection:30 },
  gem: { name:'宝石', icon:'💎', type:'gift', price:150, desc:'好感 +50', affection:50 },
  rose: { name:'玫瑰花', icon:'🌹', type:'gift', price:30, desc:'好感 +18', affection:18 },
  tulip: { name:'郁金香', icon:'🌷', type:'gift', price:25, desc:'好感 +16', affection:16 },
  sunflower: { name:'向日葵', icon:'🌻', type:'gift', price:28, desc:'好感 +17', affection:17 },
  lily: { name:'百合', icon:'🌸', type:'gift', price:32, desc:'好感 +19', affection:19 },
  orchid: { name:'兰花', icon:'🌺', type:'gift', price:40, desc:'好感 +22', affection:22 },
  bouquet: { name:'大花束', icon:'💐', type:'gift', price:60, desc:'好感 +30', affection:30 },
  chocolate_gift: { name:'巧克力礼盒', icon:'🍫', type:'gift', price:35, desc:'好感 +20', affection:20 },
  cookie_gift: { name:'曲奇礼盒', icon:'🍪', type:'gift', price:30, desc:'好感 +18', affection:18 },
  tea_gift: { name:'茶叶礼盒', icon:'🍵', type:'gift', price:45, desc:'好感 +24', affection:24 },
  wine: { name:'红酒', icon:'🍷', type:'gift', price:80, desc:'好感 +35', affection:35 },
  champagne: { name:'香槟', icon:'🍾', type:'gift', price:120, desc:'好感 +45', affection:45 },
  perfume: { name:'香水', icon:'🧴', type:'gift', price:70, desc:'好感 +33', affection:33 },
  lipstick: { name:'口红', icon:'💄', type:'gift', price:55, desc:'好感 +28', affection:28 },
  mirror: { name:'化妆镜', icon:'🪞', type:'gift', price:40, desc:'好感 +23', affection:23 },
  hairpin: { name:'发夹', icon:'📎', type:'gift', price:25, desc:'好感 +17', affection:17 },
  hairband: { name:'发带', icon:'🎀', type:'gift', price:30, desc:'好感 +19', affection:19 },
  earring: { name:'耳环', icon:'👂', type:'gift', price:50, desc:'好感 +27', affection:27 },
  bracelet: { name:'手链', icon:'⌚', type:'gift', price:45, desc:'好感 +25', affection:25 },
  watch: { name:'手表', icon:'⌚', type:'gift', price:90, desc:'好感 +38', affection:38 },
  pendant: { name:'吊坠', icon:'📿', type:'gift', price:55, desc:'好感 +29', affection:29 },
  tiara: { name:'头冠', icon:'👑', type:'gift', price:110, desc:'好感 +44', affection:44 },
  sash: { name:'绶带', icon:'🎗', type:'gift', price:35, desc:'好感 +21', affection:21 },
  badge: { name:'徽章', icon:'🎖', type:'gift', price:28, desc:'好感 +19', affection:19 },
  trophy: { name:'奖杯', icon:'🏆', type:'gift', price:150, desc:'好感 +52', affection:52 },
  medal: { name:'奖牌', icon:'🥇', type:'gift', price:100, desc:'好感 +42', affection:42 },
  cup: { name:'水晶杯', icon:'🏅', type:'gift', price:80, desc:'好感 +36', affection:36 },
  heart: { name:'心形吊坠', icon:'💗', type:'gift', price:60, desc:'好感 +31', affection:31 },
  star: { name:'星星挂件', icon:'⭐', type:'gift', price:45, desc:'好感 +26', affection:26 },
  moon: { name:'月亮挂件', icon:'🌙', type:'gift', price:50, desc:'好感 +28', affection:28 },
  cloud: { name:'云朵挂件', icon:'☁️', type:'gift', price:40, desc:'好感 +24', affection:24 },
  rainbow: { name:'彩虹挂件', icon:'🌈', type:'gift', price:65, desc:'好感 +33', affection:33 },
  shell: { name:'海螺', icon:'🐚', type:'gift', price:30, desc:'好感 +20', affection:20 },
  pearl: { name:'珍珠', icon:'🫧', type:'gift', price:95, desc:'好感 +40', affection:40 },
  coral: { name:'珊瑚', icon:'🪸', type:'gift', price:85, desc:'好感 +37', affection:37 },
  fossil: { name:'化石', icon:'🦴', type:'gift', price:70, desc:'好感 +34', affection:34 },
  energy: { name:'能量饮料', icon:'🥤', type:'potion', price:18, desc:'energy +30', energy:30 },
  superenergy: { name:'特效药', icon:'💊', type:'potion', price:50, desc:'energy +70', energy:70 },
  coffee_energy: { name:'提神咖啡', icon:'☕', type:'potion', price:25, desc:'energy +40', energy:40 },
  vitamin: { name:'维生素', icon:'💊', type:'potion', price:20, desc:'energy +25', energy:25 },
  protein: { name:'蛋白粉', icon:'🥛', type:'potion', price:35, desc:'energy +45', energy:45 },
  honey_energy: { name:'蜂蜜水', icon:'🍯', type:'potion', price:15, desc:'energy +20', energy:20 },
  scroll: { name:'经验卷轴', icon:'📜', type:'exp', price:80, desc:'exp +150', exp:150 },
  tome: { name:'魔法书', icon:'📕', type:'exp', price:150, desc:'exp +300', exp:300 },
  crystal_exp: { name:'经验水晶', icon:'🔮', type:'exp', price:120, desc:'exp +220', exp:220 },
  coinbag: { name:'金币袋', icon:'💰', type:'coin', price:80, desc:'coins +100', coins:100 },
  coinchest: { name:'金币箱', icon:'💎', type:'coin', price:180, desc:'coins +250', coins:250 },
  sleep: { name:'安眠药', icon:'💤', type:'potion', price:25, desc:'energy +20', energy:20 },
  dream: { name:'美梦糖', icon:'🌙', type:'potion', price:35, desc:'energy +30', energy:30 },
  rainbow_potion: { name:'彩虹药水', icon:'🌈', type:'potion', price:75, desc:'energy +50', energy:50 },
  love_potion: { name:'爱心药水', icon:'💗', type:'potion', price:65, desc:'energy +40', energy:40 },
  moon_potion: { name:'月光药水', icon:'🌙', type:'potion', price:85, desc:'energy +60', energy:60 },
  star_potion: { name:'星光药水', icon:'⭐', type:'potion', price:100, desc:'energy +80', energy:80 },
  phoenix: { name:'凤凰羽毛', icon:'🪶', type:'potion', price:200, desc:'energy +100', energy:100 },
  dragon: { name:'龙鳞', icon:'🐉', type:'potion', price:220, desc:'energy +120', energy:120 },
  immune: { name:'增强剂', icon:'💉', type:'potion', price:55, desc:'energy +40', energy:40 },
  beauty: { name:'美容液', icon:'🧴', type:'potion', price:45, desc:'energy +25', energy:25 },
  smart: { name:'聪明药', icon:'🧠', type:'potion', price:70, desc:'energy +50', energy:50 },
  friend: { name:'友谊徽章', icon:'🤝', type:'potion', price:40, desc:'energy +20', energy:20 },
  courage: { name:'勇气徽章', icon:'🛡', type:'potion', price:45, desc:'energy +25', energy:25 },
  wisdom: { name:'智慧徽章', icon:'📚', type:'potion', price:50, desc:'energy +30', energy:30 },
  love_badge: { name:'爱心徽章', icon:'❤️', type:'potion', price:55, desc:'energy +35', energy:35 },
  hat_common_0: { name:'帽子·普通1', icon:'🎩', type:'outfit', price:40, desc:'帽子槽 · 普通 · 评分 10', slot:'hat', outfit:'hat', score:10, rarity:'普通' },
  hat_common_1: { name:'帽子·普通2', icon:'👒', type:'outfit', price:48, desc:'帽子槽 · 普通 · 评分 13', slot:'hat', outfit:'hat', score:13, rarity:'普通' },
  hat_common_2: { name:'帽子·普通3', icon:'🧢', type:'outfit', price:56, desc:'帽子槽 · 普通 · 评分 16', slot:'hat', outfit:'hat', score:16, rarity:'普通' },
  hat_common_3: { name:'帽子·普通4', icon:'🎓', type:'outfit', price:64, desc:'帽子槽 · 普通 · 评分 19', slot:'hat', outfit:'hat', score:19, rarity:'普通' },
  hat_common_4: { name:'帽子·普通5', icon:'👑', type:'outfit', price:72, desc:'帽子槽 · 普通 · 评分 22', slot:'hat', outfit:'hat', score:22, rarity:'普通' },
  hat_rare_0: { name:'帽子·稀有1', icon:'👒', type:'outfit', price:100, desc:'帽子槽 · 稀有 · 评分 25', slot:'hat', outfit:'hat', score:25, rarity:'稀有' },
  hat_rare_1: { name:'帽子·稀有2', icon:'🧢', type:'outfit', price:108, desc:'帽子槽 · 稀有 · 评分 28', slot:'hat', outfit:'hat', score:28, rarity:'稀有' },
  hat_rare_2: { name:'帽子·稀有3', icon:'🎓', type:'outfit', price:116, desc:'帽子槽 · 稀有 · 评分 31', slot:'hat', outfit:'hat', score:31, rarity:'稀有' },
  hat_rare_3: { name:'帽子·稀有4', icon:'👑', type:'outfit', price:124, desc:'帽子槽 · 稀有 · 评分 34', slot:'hat', outfit:'hat', score:34, rarity:'稀有' },
  hat_rare_4: { name:'帽子·稀有5', icon:'🎩', type:'outfit', price:132, desc:'帽子槽 · 稀有 · 评分 37', slot:'hat', outfit:'hat', score:37, rarity:'稀有' },
  hat_epic_0: { name:'帽子·史诗1', icon:'🧢', type:'outfit', price:220, desc:'帽子槽 · 史诗 · 评分 50', slot:'hat', outfit:'hat', score:50, rarity:'史诗' },
  hat_epic_1: { name:'帽子·史诗2', icon:'🎓', type:'outfit', price:228, desc:'帽子槽 · 史诗 · 评分 53', slot:'hat', outfit:'hat', score:53, rarity:'史诗' },
  hat_epic_2: { name:'帽子·史诗3', icon:'👑', type:'outfit', price:236, desc:'帽子槽 · 史诗 · 评分 56', slot:'hat', outfit:'hat', score:56, rarity:'史诗' },
  hat_epic_3: { name:'帽子·史诗4', icon:'🎩', type:'outfit', price:244, desc:'帽子槽 · 史诗 · 评分 59', slot:'hat', outfit:'hat', score:59, rarity:'史诗' },
  hat_epic_4: { name:'帽子·史诗5', icon:'👒', type:'outfit', price:252, desc:'帽子槽 · 史诗 · 评分 62', slot:'hat', outfit:'hat', score:62, rarity:'史诗' },
  hat_legend_0: { name:'帽子·传说1', icon:'🎓', type:'outfit', price:450, desc:'帽子槽 · 传说 · 评分 90', slot:'hat', outfit:'hat', score:90, rarity:'传说' },
  hat_legend_1: { name:'帽子·传说2', icon:'👑', type:'outfit', price:458, desc:'帽子槽 · 传说 · 评分 93', slot:'hat', outfit:'hat', score:93, rarity:'传说' },
  hat_legend_2: { name:'帽子·传说3', icon:'🎩', type:'outfit', price:466, desc:'帽子槽 · 传说 · 评分 96', slot:'hat', outfit:'hat', score:96, rarity:'传说' },
  hat_legend_3: { name:'帽子·传说4', icon:'👒', type:'outfit', price:474, desc:'帽子槽 · 传说 · 评分 99', slot:'hat', outfit:'hat', score:99, rarity:'传说' },
  hat_legend_4: { name:'帽子·传说5', icon:'🧢', type:'outfit', price:482, desc:'帽子槽 · 传说 · 评分 102', slot:'hat', outfit:'hat', score:102, rarity:'传说' },
  glass_common_0: { name:'眼镜·普通1', icon:'👓', type:'outfit', price:40, desc:'眼镜槽 · 普通 · 评分 10', slot:'glass', outfit:'glass', score:10, rarity:'普通' },
  glass_common_1: { name:'眼镜·普通2', icon:'🕶', type:'outfit', price:48, desc:'眼镜槽 · 普通 · 评分 13', slot:'glass', outfit:'glass', score:13, rarity:'普通' },
  glass_common_2: { name:'眼镜·普通3', icon:'🥽', type:'outfit', price:56, desc:'眼镜槽 · 普通 · 评分 16', slot:'glass', outfit:'glass', score:16, rarity:'普通' },
  glass_common_3: { name:'眼镜·普通4', icon:'🔍', type:'outfit', price:64, desc:'眼镜槽 · 普通 · 评分 19', slot:'glass', outfit:'glass', score:19, rarity:'普通' },
  glass_common_4: { name:'眼镜·普通5', icon:'👓', type:'outfit', price:72, desc:'眼镜槽 · 普通 · 评分 22', slot:'glass', outfit:'glass', score:22, rarity:'普通' },
  glass_rare_0: { name:'眼镜·稀有1', icon:'🕶', type:'outfit', price:100, desc:'眼镜槽 · 稀有 · 评分 25', slot:'glass', outfit:'glass', score:25, rarity:'稀有' },
  glass_rare_1: { name:'眼镜·稀有2', icon:'🥽', type:'outfit', price:108, desc:'眼镜槽 · 稀有 · 评分 28', slot:'glass', outfit:'glass', score:28, rarity:'稀有' },
  glass_rare_2: { name:'眼镜·稀有3', icon:'🔍', type:'outfit', price:116, desc:'眼镜槽 · 稀有 · 评分 31', slot:'glass', outfit:'glass', score:31, rarity:'稀有' },
  glass_rare_3: { name:'眼镜·稀有4', icon:'👓', type:'outfit', price:124, desc:'眼镜槽 · 稀有 · 评分 34', slot:'glass', outfit:'glass', score:34, rarity:'稀有' },
  glass_rare_4: { name:'眼镜·稀有5', icon:'🕶', type:'outfit', price:132, desc:'眼镜槽 · 稀有 · 评分 37', slot:'glass', outfit:'glass', score:37, rarity:'稀有' },
  glass_epic_0: { name:'眼镜·史诗1', icon:'🥽', type:'outfit', price:220, desc:'眼镜槽 · 史诗 · 评分 50', slot:'glass', outfit:'glass', score:50, rarity:'史诗' },
  glass_epic_1: { name:'眼镜·史诗2', icon:'🔍', type:'outfit', price:228, desc:'眼镜槽 · 史诗 · 评分 53', slot:'glass', outfit:'glass', score:53, rarity:'史诗' },
  glass_epic_2: { name:'眼镜·史诗3', icon:'👓', type:'outfit', price:236, desc:'眼镜槽 · 史诗 · 评分 56', slot:'glass', outfit:'glass', score:56, rarity:'史诗' },
  glass_epic_3: { name:'眼镜·史诗4', icon:'🕶', type:'outfit', price:244, desc:'眼镜槽 · 史诗 · 评分 59', slot:'glass', outfit:'glass', score:59, rarity:'史诗' },
  glass_epic_4: { name:'眼镜·史诗5', icon:'🥽', type:'outfit', price:252, desc:'眼镜槽 · 史诗 · 评分 62', slot:'glass', outfit:'glass', score:62, rarity:'史诗' },
  glass_legend_0: { name:'眼镜·传说1', icon:'🔍', type:'outfit', price:450, desc:'眼镜槽 · 传说 · 评分 90', slot:'glass', outfit:'glass', score:90, rarity:'传说' },
  glass_legend_1: { name:'眼镜·传说2', icon:'👓', type:'outfit', price:458, desc:'眼镜槽 · 传说 · 评分 93', slot:'glass', outfit:'glass', score:93, rarity:'传说' },
  glass_legend_2: { name:'眼镜·传说3', icon:'🕶', type:'outfit', price:466, desc:'眼镜槽 · 传说 · 评分 96', slot:'glass', outfit:'glass', score:96, rarity:'传说' },
  glass_legend_3: { name:'眼镜·传说4', icon:'🥽', type:'outfit', price:474, desc:'眼镜槽 · 传说 · 评分 99', slot:'glass', outfit:'glass', score:99, rarity:'传说' },
  glass_legend_4: { name:'眼镜·传说5', icon:'🔍', type:'outfit', price:482, desc:'眼镜槽 · 传说 · 评分 102', slot:'glass', outfit:'glass', score:102, rarity:'传说' },
  neck_common_0: { name:'颈饰·普通1', icon:'🎀', type:'outfit', price:40, desc:'颈饰槽 · 普通 · 评分 10', slot:'neck', outfit:'neck', score:10, rarity:'普通' },
  neck_common_1: { name:'颈饰·普通2', icon:'🧣', type:'outfit', price:48, desc:'颈饰槽 · 普通 · 评分 13', slot:'neck', outfit:'neck', score:13, rarity:'普通' },
  neck_common_2: { name:'颈饰·普通3', icon:'📿', type:'outfit', price:56, desc:'颈饰槽 · 普通 · 评分 16', slot:'neck', outfit:'neck', score:16, rarity:'普通' },
  neck_common_3: { name:'颈饰·普通4', icon:'🔗', type:'outfit', price:64, desc:'颈饰槽 · 普通 · 评分 19', slot:'neck', outfit:'neck', score:19, rarity:'普通' },
  neck_common_4: { name:'颈饰·普通5', icon:'🎀', type:'outfit', price:72, desc:'颈饰槽 · 普通 · 评分 22', slot:'neck', outfit:'neck', score:22, rarity:'普通' },
  neck_rare_0: { name:'颈饰·稀有1', icon:'🧣', type:'outfit', price:100, desc:'颈饰槽 · 稀有 · 评分 25', slot:'neck', outfit:'neck', score:25, rarity:'稀有' },
  neck_rare_1: { name:'颈饰·稀有2', icon:'📿', type:'outfit', price:108, desc:'颈饰槽 · 稀有 · 评分 28', slot:'neck', outfit:'neck', score:28, rarity:'稀有' },
  neck_rare_2: { name:'颈饰·稀有3', icon:'🔗', type:'outfit', price:116, desc:'颈饰槽 · 稀有 · 评分 31', slot:'neck', outfit:'neck', score:31, rarity:'稀有' },
  neck_rare_3: { name:'颈饰·稀有4', icon:'🎀', type:'outfit', price:124, desc:'颈饰槽 · 稀有 · 评分 34', slot:'neck', outfit:'neck', score:34, rarity:'稀有' },
  neck_rare_4: { name:'颈饰·稀有5', icon:'🧣', type:'outfit', price:132, desc:'颈饰槽 · 稀有 · 评分 37', slot:'neck', outfit:'neck', score:37, rarity:'稀有' },
  neck_epic_0: { name:'颈饰·史诗1', icon:'📿', type:'outfit', price:220, desc:'颈饰槽 · 史诗 · 评分 50', slot:'neck', outfit:'neck', score:50, rarity:'史诗' },
  neck_epic_1: { name:'颈饰·史诗2', icon:'🔗', type:'outfit', price:228, desc:'颈饰槽 · 史诗 · 评分 53', slot:'neck', outfit:'neck', score:53, rarity:'史诗' },
  neck_epic_2: { name:'颈饰·史诗3', icon:'🎀', type:'outfit', price:236, desc:'颈饰槽 · 史诗 · 评分 56', slot:'neck', outfit:'neck', score:56, rarity:'史诗' },
  neck_epic_3: { name:'颈饰·史诗4', icon:'🧣', type:'outfit', price:244, desc:'颈饰槽 · 史诗 · 评分 59', slot:'neck', outfit:'neck', score:59, rarity:'史诗' },
  neck_epic_4: { name:'颈饰·史诗5', icon:'📿', type:'outfit', price:252, desc:'颈饰槽 · 史诗 · 评分 62', slot:'neck', outfit:'neck', score:62, rarity:'史诗' },
  neck_legend_0: { name:'颈饰·传说1', icon:'🔗', type:'outfit', price:450, desc:'颈饰槽 · 传说 · 评分 90', slot:'neck', outfit:'neck', score:90, rarity:'传说' },
  neck_legend_1: { name:'颈饰·传说2', icon:'🎀', type:'outfit', price:458, desc:'颈饰槽 · 传说 · 评分 93', slot:'neck', outfit:'neck', score:93, rarity:'传说' },
  neck_legend_2: { name:'颈饰·传说3', icon:'🧣', type:'outfit', price:466, desc:'颈饰槽 · 传说 · 评分 96', slot:'neck', outfit:'neck', score:96, rarity:'传说' },
  neck_legend_3: { name:'颈饰·传说4', icon:'📿', type:'outfit', price:474, desc:'颈饰槽 · 传说 · 评分 99', slot:'neck', outfit:'neck', score:99, rarity:'传说' },
  neck_legend_4: { name:'颈饰·传说5', icon:'🔗', type:'outfit', price:482, desc:'颈饰槽 · 传说 · 评分 102', slot:'neck', outfit:'neck', score:102, rarity:'传说' },
  hand_common_0: { name:'手持·普通1', icon:'🪄', type:'outfit', price:40, desc:'手持槽 · 普通 · 评分 10', slot:'hand', outfit:'hand', score:10, rarity:'普通' },
  hand_common_1: { name:'手持·普通2', icon:'🌹', type:'outfit', price:48, desc:'手持槽 · 普通 · 评分 13', slot:'hand', outfit:'hand', score:13, rarity:'普通' },
  hand_common_2: { name:'手持·普通3', icon:'📚', type:'outfit', price:56, desc:'手持槽 · 普通 · 评分 16', slot:'hand', outfit:'hand', score:16, rarity:'普通' },
  hand_common_3: { name:'手持·普通4', icon:'☂️', type:'outfit', price:64, desc:'手持槽 · 普通 · 评分 19', slot:'hand', outfit:'hand', score:19, rarity:'普通' },
  hand_common_4: { name:'手持·普通5', icon:'🪄', type:'outfit', price:72, desc:'手持槽 · 普通 · 评分 22', slot:'hand', outfit:'hand', score:22, rarity:'普通' },
  hand_rare_0: { name:'手持·稀有1', icon:'🌹', type:'outfit', price:100, desc:'手持槽 · 稀有 · 评分 25', slot:'hand', outfit:'hand', score:25, rarity:'稀有' },
  hand_rare_1: { name:'手持·稀有2', icon:'📚', type:'outfit', price:108, desc:'手持槽 · 稀有 · 评分 28', slot:'hand', outfit:'hand', score:28, rarity:'稀有' },
  hand_rare_2: { name:'手持·稀有3', icon:'☂️', type:'outfit', price:116, desc:'手持槽 · 稀有 · 评分 31', slot:'hand', outfit:'hand', score:31, rarity:'稀有' },
  hand_rare_3: { name:'手持·稀有4', icon:'🪄', type:'outfit', price:124, desc:'手持槽 · 稀有 · 评分 34', slot:'hand', outfit:'hand', score:34, rarity:'稀有' },
  hand_rare_4: { name:'手持·稀有5', icon:'🌹', type:'outfit', price:132, desc:'手持槽 · 稀有 · 评分 37', slot:'hand', outfit:'hand', score:37, rarity:'稀有' },
  hand_epic_0: { name:'手持·史诗1', icon:'📚', type:'outfit', price:220, desc:'手持槽 · 史诗 · 评分 50', slot:'hand', outfit:'hand', score:50, rarity:'史诗' },
  hand_epic_1: { name:'手持·史诗2', icon:'☂️', type:'outfit', price:228, desc:'手持槽 · 史诗 · 评分 53', slot:'hand', outfit:'hand', score:53, rarity:'史诗' },
  hand_epic_2: { name:'手持·史诗3', icon:'🪄', type:'outfit', price:236, desc:'手持槽 · 史诗 · 评分 56', slot:'hand', outfit:'hand', score:56, rarity:'史诗' },
  hand_epic_3: { name:'手持·史诗4', icon:'🌹', type:'outfit', price:244, desc:'手持槽 · 史诗 · 评分 59', slot:'hand', outfit:'hand', score:59, rarity:'史诗' },
  hand_epic_4: { name:'手持·史诗5', icon:'📚', type:'outfit', price:252, desc:'手持槽 · 史诗 · 评分 62', slot:'hand', outfit:'hand', score:62, rarity:'史诗' },
  hand_legend_0: { name:'手持·传说1', icon:'☂️', type:'outfit', price:450, desc:'手持槽 · 传说 · 评分 90', slot:'hand', outfit:'hand', score:90, rarity:'传说' },
  hand_legend_1: { name:'手持·传说2', icon:'🪄', type:'outfit', price:458, desc:'手持槽 · 传说 · 评分 93', slot:'hand', outfit:'hand', score:93, rarity:'传说' },
  hand_legend_2: { name:'手持·传说3', icon:'🌹', type:'outfit', price:466, desc:'手持槽 · 传说 · 评分 96', slot:'hand', outfit:'hand', score:96, rarity:'传说' },
  hand_legend_3: { name:'手持·传说4', icon:'📚', type:'outfit', price:474, desc:'手持槽 · 传说 · 评分 99', slot:'hand', outfit:'hand', score:99, rarity:'传说' },
  hand_legend_4: { name:'手持·传说5', icon:'☂️', type:'outfit', price:482, desc:'手持槽 · 传说 · 评分 102', slot:'hand', outfit:'hand', score:102, rarity:'传说' },
  fx_common_0: { name:'特效·普通1', icon:'✨', type:'outfit', price:40, desc:'特效槽 · 普通 · 评分 10', slot:'fx', outfit:'halo', score:10, rarity:'普通' },
  fx_common_1: { name:'特效·普通2', icon:'😇', type:'outfit', price:48, desc:'特效槽 · 普通 · 评分 13', slot:'fx', outfit:'wings', score:13, rarity:'普通' },
  fx_common_2: { name:'特效·普通3', icon:'🕊️', type:'outfit', price:56, desc:'特效槽 · 普通 · 评分 16', slot:'fx', outfit:'halo', score:16, rarity:'普通' },
  fx_common_3: { name:'特效·普通4', icon:'🌟', type:'outfit', price:64, desc:'特效槽 · 普通 · 评分 19', slot:'fx', outfit:'wings', score:19, rarity:'普通' },
  fx_common_4: { name:'特效·普通5', icon:'💫', type:'outfit', price:72, desc:'特效槽 · 普通 · 评分 22', slot:'fx', outfit:'halo', score:22, rarity:'普通' },
  fx_rare_0: { name:'特效·稀有1', icon:'😇', type:'outfit', price:100, desc:'特效槽 · 稀有 · 评分 25', slot:'fx', outfit:'halo', score:25, rarity:'稀有' },
  fx_rare_1: { name:'特效·稀有2', icon:'🕊️', type:'outfit', price:108, desc:'特效槽 · 稀有 · 评分 28', slot:'fx', outfit:'wings', score:28, rarity:'稀有' },
  fx_rare_2: { name:'特效·稀有3', icon:'🌟', type:'outfit', price:116, desc:'特效槽 · 稀有 · 评分 31', slot:'fx', outfit:'halo', score:31, rarity:'稀有' },
  fx_rare_3: { name:'特效·稀有4', icon:'💫', type:'outfit', price:124, desc:'特效槽 · 稀有 · 评分 34', slot:'fx', outfit:'wings', score:34, rarity:'稀有' },
  fx_rare_4: { name:'特效·稀有5', icon:'🔥', type:'outfit', price:132, desc:'特效槽 · 稀有 · 评分 37', slot:'fx', outfit:'halo', score:37, rarity:'稀有' },
  fx_epic_0: { name:'特效·史诗1', icon:'🕊️', type:'outfit', price:220, desc:'特效槽 · 史诗 · 评分 50', slot:'fx', outfit:'halo', score:50, rarity:'史诗' },
  fx_epic_1: { name:'特效·史诗2', icon:'🌟', type:'outfit', price:228, desc:'特效槽 · 史诗 · 评分 53', slot:'fx', outfit:'wings', score:53, rarity:'史诗' },
  fx_epic_2: { name:'特效·史诗3', icon:'💫', type:'outfit', price:236, desc:'特效槽 · 史诗 · 评分 56', slot:'fx', outfit:'halo', score:56, rarity:'史诗' },
  fx_epic_3: { name:'特效·史诗4', icon:'🔥', type:'outfit', price:244, desc:'特效槽 · 史诗 · 评分 59', slot:'fx', outfit:'wings', score:59, rarity:'史诗' },
  fx_epic_4: { name:'特效·史诗5', icon:'❄️', type:'outfit', price:252, desc:'特效槽 · 史诗 · 评分 62', slot:'fx', outfit:'halo', score:62, rarity:'史诗' },
  fx_legend_0: { name:'特效·传说1', icon:'🌟', type:'outfit', price:450, desc:'特效槽 · 传说 · 评分 90', slot:'fx', outfit:'halo', score:90, rarity:'传说' },
  fx_legend_1: { name:'特效·传说2', icon:'💫', type:'outfit', price:458, desc:'特效槽 · 传说 · 评分 93', slot:'fx', outfit:'wings', score:93, rarity:'传说' },
  fx_legend_2: { name:'特效·传说3', icon:'🔥', type:'outfit', price:466, desc:'特效槽 · 传说 · 评分 96', slot:'fx', outfit:'halo', score:96, rarity:'传说' },
  fx_legend_3: { name:'特效·传说4', icon:'❄️', type:'outfit', price:474, desc:'特效槽 · 传说 · 评分 99', slot:'fx', outfit:'wings', score:99, rarity:'传说' },
  fx_legend_4: { name:'特效·传说5', icon:'🌈', type:'outfit', price:482, desc:'特效槽 · 传说 · 评分 102', slot:'fx', outfit:'halo', score:102, rarity:'传说' },
};
const JOBS = [
  { key:'cafe',   name:'咖啡店打工', icon:'☕', duration:60,  coins:20, exp:10, energy:15, mood:-5,  desc:'1分钟 · 20金币' },
  { key:'deliver',name:'快递小哥',   icon:'📦', duration:180, coins:60, exp:25, energy:25, mood:-8,  desc:'3分钟 · 60金币' },
  { key:'stream', name:'直播营业',   icon:'📱', duration:300, coins:120,exp:50, energy:35, mood:-12, desc:'5分钟 · 120金币' },
  { key:'guard',  name:'守护数据库', icon:'🛡', duration:600, coins:280,exp:100,energy:50, mood:-18, desc:'10分钟 · 280金币' }
];
// ===== 服装系统：同一角色的不同模型外观，点击切换 =====
const OUTFIT_FAMILIES = {
  'Mao': ['Mao', 'mao_sakura', 'mao_mint', 'mao_crimson', 'mao_gold', 'niziiro_mao']
};
// 当前角色可选的服装（外观）列表
function availableOutfits(modelName) {
  // 正向或反向查找家族（切到变体后仍能列出同一角色的所有衣服）
  let family = OUTFIT_FAMILIES[modelName];
  if (!family) {
    for (const k of Object.keys(OUTFIT_FAMILIES)) {
      if (OUTFIT_FAMILIES[k].includes(modelName)) { family = OUTFIT_FAMILIES[k]; break; }
    }
  }
  family = family || [modelName];
  return family.filter(n => !!findModelFile(n)).map(n => ({
    name: n, display: modelDisplayName(n),
    current: n === modelName,
    thumb: fs.existsSync(path.join(RES, 'assets', 'live2d', '.thumbs', n + '.png'))
      ? path.join(RES, 'assets', 'live2d', '.thumbs', n + '.png') : null
  }));
}
function switchOutfit(modelName) {
  if (!findModelFile(modelName)) return { ok:false, msg:'该服装不存在' };
  setLive2dModel(modelName);
  return { ok:true, msg:'已换上：' + modelDisplayName(modelName) };
}

// ===== 装扮评分系统 =====
const EQUIP_SLOTS = [
  { key:'hat',  name:'帽子', icon:'🎩' },
  { key:'glass',name:'眼镜', icon:'👓' },
  { key:'neck', name:'颈饰', icon:'🎀' },
  { key:'hand', name:'手持', icon:'🪄' },
  { key:'fx',   name:'特效', icon:'✨' }
];
const SCORE_RANKS = [
  { min: 0,  name:'朴素无华' }, { min: 30, name:'初具风格' },
  { min: 70, name:'清新脱俗' }, { min: 130,name:'光彩照人' },
  { min: 220,name:'华丽贵族' }, { min: 350,name:'绝代风华' }
];
function outfitScore() {
  const st = petState();
  const eq = st.equipped || {};
  let total = 0;
  const pieces = [];
  Object.keys(eq).forEach(slot => {
    const key = eq[slot];
    const it = ITEMS[key];
    if (it && it.type === 'outfit') { total += it.score || 0; pieces.push({ slot, key, name:it.name, icon:it.icon, score:it.score, rarity:it.rarity }); }
  });
  const rank = [...SCORE_RANKS].reverse().find(r => total >= r.min) || SCORE_RANKS[0];
  return { total, rank:rank.name, pieces, slots:EQUIP_SLOTS, maxPieces:EQUIP_SLOTS.length };
}
function equipItem(key) {
  const it = ITEMS[key];
  if (!it || it.type !== 'outfit') return { ok:false, msg:'这不是装扮物品' };
  if (itemCount(key) < 1) return { ok:false, msg:'背包里没有这件装扮' };
  const st = petState();
  if (!st.equipped) st.equipped = {};
  // 同槽位旧装扮脱下（回到背包）
  const old = st.equipped[it.slot];
  if (old && old !== key) addItem(old, 1);
  if (itemCount(key) > 0) inventory[key]--;
  if (inventory[key] <= 0) delete inventory[key];
  st.equipped[it.slot] = key;
  st.outfit = it.outfit || 'none';
  _taskProgress.dress = (_taskProgress.dress || 0) + 1;
  saveSettings();
  const sc = outfitScore();
  if (ballWindow && !ballWindow.isDestroyed()) {
    ballWindow.webContents.send('ball-interact', { kind:'outfit', msg:'换上'+it.name+'！评分 '+sc.total, outfit:st.outfit });
  }
  return { ok:true, msg:`穿上${it.name}！装扮评分 ${sc.total}（${sc.rank}）`, score:sc };
}
function unequipSlot(slot) {
  const st = petState();
  if (!st.equipped || !st.equipped[slot]) return { ok:false, msg:'该槽位没有装扮' };
  const key = st.equipped[slot];
  addItem(key, 1); delete st.equipped[slot];
  saveSettings();
  return { ok:true, msg:'已脱下装扮', score:outfitScore() };
}
// 背包格子
function bagLayout() {
  const items = Object.keys(inventory).filter(k => inventory[k] > 0);
  const slots = {};
  // 优先使用持久化位置（过滤掉已不存在的物品）
  Object.keys(bagSlots).forEach(idx => {
    const k = bagSlots[idx];
    if (k && inventory[k] > 0 && items.includes(k) && !Object.values(slots).includes(k)) slots[idx] = k;
  });
  // 剩余物品自动填入空位
  items.forEach(k => {
    if (Object.values(slots).includes(k)) return;
    for (let i = 0; i < 30; i++) { if (slots[i] === undefined) { slots[i] = k; break; } }
  });
  return slots;
}
function moveBagSlot(from, to) {
  // 先按当前布局初始化（确保 from/to 都有实际物品 key）
  bagSlots = bagLayout();
  const a = bagSlots[from], b = bagSlots[to];
  if (b !== undefined) bagSlots[from] = b; else delete bagSlots[from];
  if (a !== undefined) bagSlots[to] = a; else delete bagSlots[to];
  saveSettings();
  return { ok:true };
}

function addItem(key, n) { inventory[key] = (inventory[key] || 0) + (n || 1); }
function itemCount(key) { return inventory[key] || 0; }
function buyItem(key, n) {
  const it = ITEMS[key];
  if (!it) return { ok:false, msg:'物品不存在' };
  const cnt = Math.max(1, Math.min(n || 1, 99));
  const cost = it.price * cnt;
  if (coins < cost) return { ok:false, msg:`金币不足，需要 ${cost} 金币` };
  coins -= cost; addItem(key, cnt); _taskProgress.shop = (_taskProgress.shop || 0) + 1; saveSettings();
  return { ok:true, msg:`购买了 ${cnt} 个${it.name}，花费 ${cost} 金币` };
}
function useItem(key) {
  const it = ITEMS[key];
  if (!it) return { ok:false, msg:'物品不存在' };
  if (itemCount(key) < 1) return { ok:false, msg:'背包里没有这个物品' };
  const st = petState();
  inventory[key]--; if (inventory[key] <= 0) delete inventory[key];
  if (it.type === 'outfit') _taskProgress.dress = (_taskProgress.dress || 0) + 1;
  let msg = '';
  if (it.mood) st.mood = Math.min(100, st.mood + it.mood);
  if (it.affection) st.affection += it.affection;
  if (it.energy) st.energy = Math.min(100, st.energy + it.energy);
  if (it.exp) {
    petGrowth.exp = (petGrowth.exp || 0) + it.exp;
    const ns = stageForExp(petGrowth.exp);
    if (ns > petGrowth.level) petGrowth.level = ns;
  }
  if (it.coins) coins += it.coins;
  if (it.outfit) {
    st.outfit = it.outfit;
    if (!st.equipped) st.equipped = {};
    st.equipped[it.slot || 'hat'] = key;   // 装扮槽位记录物品 key（用于评分）
  }
  if (it.type === 'food') st.fedAt = Date.now();
  st.pettedAt = Date.now();
  msg = smartLine(it.type === 'outfit' ? 'outfit' : 'gift', st);
  saveSettings();
  if (ballWindow && !ballWindow.isDestroyed()) {
    ballWindow.webContents.send('ball-interact', { kind:'item', msg, item:it.icon, outfit:st.outfit, mood:st.mood });
  }
  return { ok:true, msg, state:st };
}
function startWork(jobKey) {
  const job = JOBS.find(j => j.key === jobKey);
  if (!job) return { ok:false, msg:'工作不存在' };
  if (workState.active) return { ok:false, msg:'助手正在打工中' };
  const st = petState();
  if (st.energy < job.energy) return { ok:false, msg:`体力不足，需要 ${job.energy} 点` };
  st.energy -= job.energy; st.mood = Math.max(0, st.mood + job.mood);
  _taskProgress.work = (_taskProgress.work || 0) + 1;
  workState = { active:true, job:jobKey, endsAt:Date.now() + job.duration * 1000 };
  saveSettings();
  if (ballWindow && !ballWindow.isDestroyed()) {
    ballWindow.webContents.send('ball-interact', { kind:'work', msg:'我去打工啦！' });
  }
  return { ok:true, msg:`${job.name}开始！${job.duration}秒后回来` };
}
function finishWork() {
  const job = JOBS.find(j => j.key === workState.job);
  if (!job) { workState = { active:false, job:'', endsAt:0 }; saveSettings(); return null; }
  coins += job.coins;
  petGrowth.exp = (petGrowth.exp || 0) + job.exp;
  const ns = stageForExp(petGrowth.exp);
  if (ns > petGrowth.level) petGrowth.level = ns;
  workState = { active:false, job:'', endsAt:0 };
  saveSettings();
  const msg = `打工结束！赚了 ${job.coins} 金币，经验 +${job.exp}`;
  if (ballWindow && !ballWindow.isDestroyed()) {
    ballWindow.webContents.send('ball-interact', { kind:'workdone', msg });
  }
  return { msg, coins:job.coins, exp:job.exp };
}
let _workTimer = null;
function startWorkLoop() {
  if (_workTimer) return;
  _workTimer = setInterval(() => {
    if (workState.active && Date.now() >= workState.endsAt) finishWork();
  }, 2000);
}

const OUTFITS = [
  { key: 'none',  name: '无装扮', icon: '○' },
  { key: 'hat',   name: '小帽子', icon: '🎩' },
  { key: 'bow',   name: '蝴蝶结', icon: '🎀' },
  { key: 'glass', name: '眼镜',   icon: '👓' },
  { key: 'crown', name: '王冠',   icon: '👑' }
];
function petState(name) {
  const n = name || live2dModel;
  if (!petBond[n]) petBond[n] = { affection: 0, mood: 60, energy: 100, fedAt: 0, pettedAt: 0, outfit: 'none' };
  if (typeof petBond[n].energy !== 'number') petBond[n].energy = 100;
  return petBond[n];
}
function moodLabel(mood) {
  if (mood >= 85) return '开心';
  if (mood >= 65) return '愉快';
  if (mood >= 40) return '平静';
  if (mood >= 20) return '有点低落';
  return '需要陪伴';
}
function affectionTitle(aff) {
  if (aff >= 100) return '生死之交';
  if (aff >= 60) return '亲密伙伴';
  if (aff >= 30) return '好朋友';
  if (aff >= 10) return '有点熟悉';
  return '初识';
}
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
// ===== 智能台词：按心情 / 状态 / 时间 / 好感度选择 =====
const TALK_LINES = {
  // 时间段（早/午/晚/深夜）— 各 6 条，24
  morning: [
    '早上好呀！今天也要元气满满~', '醒啦？我等你很久了哦', '早安~昨晚睡得好吗？',
    '新的一天开始了，打起精神来！', '早起的你最棒啦~', '早安安，要喝杯热茶吗？'
  ],
  noon: [
    '中午啦，记得吃饭哦~', '午后阳光真好，一起发呆吧', '吃过午饭了吗？',
    '中午好~休息一下眼睛吧', '这个点最适合午睡了…', '午餐时间到！补充能量~'
  ],
  evening: [
    '晚上好~辛苦一天了', '天黑了，要不要休息一下？', '陪我看星星吗？',
    '傍晚的天空好漂亮呀', '晚上好，今天过得怎么样？', '该吃晚饭啦~'
  ],
  night: [
    '这么晚还不睡呀？', '夜深了，我也困了…', '早点休息，别熬夜哦',
    '月亮出来了，好安静呀', '再不睡我可要睡着了zzZ', '深夜的你，在想什么呢？'
  ],
  // 心情状态 — 4 组各 8 条，32
  happy: [
    '嘿嘿，今天超开心！', '跟你在一起就很快乐~', '心情好到想转圈圈！',
    '嘻嘻嘻~好高兴呀', '今天天气心情都好棒！', '快乐要分享给你！',
    '啦啦啦~唱歌给你听', '笑得停不下来了~'
  ],
  calm: [
    '静静待着也很好呢', '嗯嗯，我在这里', '时间慢慢过~',
    '这样安静的时光真好', '发呆中…别打扰我~', '嗯~很舒服',
    '微风拂过的感觉', '一切都很平和呢'
  ],
  low: [
    '有点无聊…陪我玩会儿嘛', '心情不太好，摸摸头就好了', '呜…想要零食',
    '有点寂寞呢…', '唉，提不起精神…', '能不能陪我说说话？',
    '今天有点丧…', '我需要一点安慰~'
  ],
  tired: [
    '好累呀…让我歇会儿', '体力见底了，喝点东西吧', '工作好辛苦…',
    '困得眼睛都睁不开了', '再撑一下下就好…', '让我躺平一会儿~',
    '浑身酸酸的', '需要充电中…🔋'
  ],
  // 打工 / 好感 — 4 组各 8 条，32
  working: [
    '我在努力工作哦！', '别打扰我，赚钱呢~', '叮！搬砖中…',
    '打工ing，请勿打扰', '为了金币冲冲冲！', '今天也要努力赚钱~',
    '认真工作中（严肃脸）', '马上就好，等我一下！'
  ],
  workdone: [
    '回来啦！', '打工结束~', '累但充实！', '赚到钱啦！',
    '给你带了小礼物~', '工作完成，求表扬！', '我厉害吧？', '金币到账！'
  ],
  highbond: [
    '你是我的全世界！', '我们是最好的朋友，对吧？', '有你在真好~',
    '你是我最重要的人', '我们之间的羁绊，谁也拆不散', '只对你撒娇哦~',
    '想一直陪着你', '你回来我就开心'
  ],
  lowbond: [
    '你好呀，我们还不熟吧？', '嗯…你是谁？', '慢慢来，我们会熟悉的',
    '初次见面，请多指教', '还有点怕生…', '再靠近一点点~',
    '你的名字是？', '我们需要多一点了解'
  ],
  // 特殊场景 — 4 组各 6 条，24
  hungry: [
    '肚子饿了…', '想吃小鱼干~', '有吃的吗？', '咕噜咕噜…', '好想吃点甜的', '饭饭在哪里？'
  ],
  sleepy: [
    '好困呀…', '打个哈欠~', '想睡觉了…', 'zzZ...', '眼皮好重…', '让我眯一会儿'
  ],
  gift: [
    '哇！给我的吗？谢谢！', '好喜欢这个礼物~', '你真贴心！', '收下啦，嘿嘿', '这是什么！好惊喜~', '我会好好珍惜的'
  ],
  dressup: [
    '新装扮好看吗？', '换上衣服感觉不一样了！', '我今天漂亮吗？', '打扮完毕~出发！', '这套搭配怎么样？', '时尚icon就是我~'
  ]
};
function timeOfDay() {
  const h = new Date().getHours();
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'noon';
  if (h >= 17 && h < 22) return 'evening';
  return 'night';
}
// 悬浮情绪台词：带动作/表情描写，鼠标移到助手上时显示
const HOVER_LINES = {
  happy: ['(眼睛亮晶晶) 你来啦！','(开心地蹦了一下) 今天真开心~','(冲你挥手) 嗨嗨嗨！','(笑眯眯) 看到你就高兴'],
  calm:  ['(歪头看你) 嗯？','(眨眨眼) 在呢~','(安静地望着你)','(轻轻点头) 你好呀'],
  low:   ['(低下头) 你终于来了…','(可怜巴巴) 陪陪我嘛','(小声) 我有点寂寞','(拽衣角) 别走嘛'],
  tired: ['(打哈欠) 好困…','(揉眼睛) 我撑不住啦','(瘫软) 让我歇会儿','(眼皮打架) zzZ…'],
  working:['(擦汗) 我在忙呢~','(搬东西) 别打扰我！','(认真脸) 赚钱中…','(偷偷瞄你) 等我一下下'],
  highbond:['(扑过来) 你回来啦！','(脸红) 一直在等你~','(抱住) 不要走嘛','(撒娇) 摸摸头~'],
  lowbond:['(警惕地后退) 你是谁？','(躲在角落) 有点怕生…','(偷瞄) 你想干嘛？','(小声) 我们还不熟吧']
};
function hoverLine(st) {
  let key = 'calm';
  if (workState.active) key = 'working';
  else if (st.energy < 30) key = 'tired';
  else if (st.mood < 40) key = 'low';
  else if (st.mood >= 85) key = 'happy';
  else if (st.affection >= 60) key = 'highbond';
  else if (st.affection < 10) key = 'lowbond';
  // 主情绪池 + 其他情绪池混合，避免好感低时只有 4 条反复出现
  const primary = HOVER_LINES[key];
  const others = Object.keys(HOVER_LINES).filter(k => k !== key).flatMap(k => HOVER_LINES[k]);
  const pool = primary.concat(others).filter(x => !_lineHistory.includes(x));
  const out = pick(pool.length ? pool : primary.concat(others));
  _lineHistory.push(out); if (_lineHistory.length > 12) _lineHistory.shift();
  return out;
}

let _lineHistory = [];   // 最近说过的台词，避免短时间内重复
const ALL_LINES = Object.values(TALK_LINES).flat();   // 全库 112 条
function smartLine(kind, st) {
  let keys = [timeOfDay()];
  if (workState.active) keys.unshift('working');
  if (st.energy < 30) keys.unshift('tired');
  else if (st.mood < 40) keys.unshift('low');
  else if (st.mood >= 85) keys.unshift('happy');
  else keys.push('calm');
  if (st.affection >= 60) keys.push('highbond');
  else if (st.affection < 10) keys.push('lowbond');
  const sceneMap = { gift:'gift', outfit:'dressup', workdone:'workdone', work:'working', feed:'hungry' };
  if (sceneMap[kind]) keys.unshift(sceneMap[kind]);
  let contextual = keys.flatMap(k => TALK_LINES[k] || []);
  // 点击/拖拽：混合情境池 + 全库（情境占 40%，全库占 60%），保证多样性
  let pool;
  if (kind === 'tap' || kind === 'drag' || kind === 'hover') {
    const contextPart = contextual.slice(0, Math.max(4, Math.floor(contextual.length * 0.4)));
    pool = contextPart.concat(ALL_LINES);
  } else {
    pool = contextual.length ? contextual : ALL_LINES;
  }
  // 排除最近 12 条说过的
  let candidates = pool.filter(x => !_lineHistory.includes(x));
  if (!candidates.length) { _lineHistory = []; candidates = pool; }
  const out = pick(candidates);
  _lineHistory.push(out);
  if (_lineHistory.length > 12) _lineHistory.shift();
  return out;
}

function petInteract(kind, arg) {
  noteInteract();
  const st = petState();
  const now = Date.now();
  let msg = '';
  // 心情自然衰减：单独记录结算时间（moodAt），每次只结算一次；久未上线最多衰减到 20，不直接清零
  if (st.moodAt) {
    const hours = Math.floor((now - st.moodAt) / 3600000);
    if (hours > 0) st.mood = Math.max(20, st.mood - Math.min(80, hours * 2));
  }
  st.moodAt = now;
  if (kind === 'feed') {
    // 食物必须来自背包：检查库存并消耗一个
    const food = FOODS.find(f => f.key === arg) || FOODS[0];
    if (itemCount(food.key) < 1) {
      return { ok: false, msg: `背包里没有${food.name}了，请先到商店购买` };
    }
    inventory[food.key]--;
    if (inventory[food.key] <= 0) delete inventory[food.key];
    st.affection += food.affection;
    st.mood = Math.min(100, st.mood + food.mood);
    st.fedAt = now;
    _taskProgress.feed = (_taskProgress.feed || 0) + 1;
    msg = st.mood >= 85 ? `哇！${food.name}超好吃！` : `吃了${food.name}，心情好多了~`;
  } else if (kind === 'pet') {
    if (now - (st.pettedAt || 0) > 60000) st.affection += 2;
    st.mood = Math.min(100, st.mood + 6);
    st.pettedAt = now;
    msg = st.mood >= 85 ? pick(['嘿嘿，再摸一下~','最喜欢摸摸头了！']) : st.mood < 40 ? pick(['谢谢你…感觉好多了','呜…再摸摸']) : pick(['被摸摸头了~','好舒服呀…']);
  } else if (kind === 'talk') {
    st.mood = Math.min(100, st.mood + 3);
    st.pettedAt = now;
    msg = smartLine('talk', st);
  } else if (kind === 'outfit') {
    // 装扮必须已拥有（背包或已装备），不允许凭空换
    const it = ITEMS[arg];
    if (!it || it.type !== 'outfit') return { ok: false, msg: '没有这件装扮' };
    if (itemCount(arg) < 1 && !(st.equipped && Object.values(st.equipped).includes(arg))) {
      return { ok: false, msg: '背包里没有这件装扮，请先到商店购买' };
    }
    const old = st.equipped ? st.equipped[it.slot] : null;
    if (!st.equipped) st.equipped = {};
    if (old && old !== arg) addItem(old, 1);      // 旧装扮回背包
    if (itemCount(arg) > 0) { inventory[arg]--; if (inventory[arg] <= 0) delete inventory[arg]; }
    st.equipped[it.slot] = arg;
    st.outfit = it.outfit || 'none';
    _taskProgress.dress = (_taskProgress.dress || 0) + 1;
    msg = '换上了' + it.name;
  }
  saveSettings();
  if (ballWindow && !ballWindow.isDestroyed()) {
    ballWindow.webContents.send('ball-interact', { kind, msg, outfit: st.outfit, mood: st.mood });
  }
  return { state: petState(), msg };
}

// ===== 签到与每日任务 =====
const DAILY_TASKS = [
  { key: 'interact', name: '互动 3 次',        target: 3,  reward: 20 },
  { key: 'switch',   name: '切换 2 次角色',    target: 2,  reward: 15 },
  { key: 'online',   name: '在线 30 分钟',     target: 30, reward: 25 },
  { key: 'feed',     name: '喂食 2 次',        target: 2,  reward: 20 },
  { key: 'work',     name: '打工 1 次',        target: 1,  reward: 35 },
  { key: 'checkin',  name: '完成签到',         target: 1,  reward: 10 },
  { key: 'shop',     name: '购买 1 件物品',    target: 1,  reward: 15 },
  { key: 'dress',    name: '更换 1 次装扮',    target: 1,  reward: 20 }
];
let _taskProgress = { interact: 0, switch: 0, feed: 0, work: 0, checkin: 0, shop: 0, dress: 0 };
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
function resetDailyIfNeeded() {
  const t = todayStr();
  if (dailyData.taskDate !== t) {
    dailyData.taskDate = t;
    dailyData.tasks = {};
    _taskProgress = { interact: 0, switch: 0, feed: 0, work: 0, checkin: 0, shop: 0, dress: 0 };
    saveSettings();
  }
}
function taskList() {
  resetDailyIfNeeded();
  const onlineMin = Math.floor((petGrowth.onlineMs || 0) / 60000);
  return DAILY_TASKS.map(t => {
    const cur = t.key === 'online' ? onlineMin : (_taskProgress[t.key] || 0);
    const done = !!dailyData.tasks[t.key];
    let prog = Math.min(cur / t.target, 1);
    return { key:t.key, name:t.name, target:t.target, reward:t.reward, progress:prog, done:done };
  });
}
// 每日签到奖励池（按天轮换，不重复）
const CHECKIN_REWARDS = ['candy','fish','tea','ball','rice','cake','flower','energy','book','cakebig','necklace','glass'];
function todayReward() {
  const d = new Date();
  const dayNum = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  return CHECKIN_REWARDS[dayNum % CHECKIN_REWARDS.length];
}
function checkin() {
  const t = todayStr();
  if (dailyData.lastCheckin === t) return { ok:false, msg:'今天已经签到过了' };
  const yesterday = new Date(Date.now() - 86400000);
  const ystr = yesterday.getFullYear()+'-'+String(yesterday.getMonth()+1).padStart(2,'0')+'-'+String(yesterday.getDate()).padStart(2,'0');
  dailyData.streak = dailyData.lastCheckin === ystr ? (dailyData.streak || 0) + 1 : 1;
  dailyData.lastCheckin = t;
  _taskProgress.checkin = 1;
  const reward = 10 + Math.min(dailyData.streak, 7) * 5;   // 经验
  petGrowth.exp = (petGrowth.exp || 0) + reward;
  const ns = stageForExp(petGrowth.exp);
  if (ns > petGrowth.level) petGrowth.level = ns;
  // 每日物品奖励
  const itemKey = todayReward();
  addItem(itemKey, 1);
  const it = ITEMS[itemKey];
  // 每 5 天额外金币
  let coinBonus = 0;
  if (dailyData.streak % 5 === 0) { coinBonus = 50 + dailyData.streak * 5; coins += coinBonus; }
  saveSettings();
  let msg = `签到第 ${dailyData.streak} 天！经验 +${reward}，获得 ${it.icon}${it.name}`;
  if (coinBonus) msg += `，连续5天奖励 🪙${coinBonus}！`;
  return { ok:true, streak:dailyData.streak, reward, item:itemKey, coinBonus, msg };
}
function claimTask(key) {
  resetDailyIfNeeded();
  if (dailyData.tasks[key]) return { ok:false, msg:'任务奖励已领取' };
  const t = DAILY_TASKS.find(x => x.key === key);
  if (!t) return { ok:false, msg:'任务不存在' };
  const cur = key === 'online' ? Math.floor((petGrowth.onlineMs||0)/60000) : (_taskProgress[key]||0);
  if (cur < t.target) return { ok:false, msg:'任务还没完成' };
  dailyData.tasks[key] = true;
  petGrowth.exp = (petGrowth.exp || 0) + t.reward;
  const ns = stageForExp(petGrowth.exp);
  if (ns > petGrowth.level) petGrowth.level = ns;
  saveSettings();
  return { ok:true, reward:t.reward, msg:`任务完成！经验 +${t.reward}` };
}
function noteInteract() { _taskProgress.interact = (_taskProgress.interact || 0) + 1; }
function noteSwitch() { _taskProgress.switch = (_taskProgress.switch || 0) + 1; }

// ===== 模型市场：在线浏览与下载角色 =====
const MODEL_SOURCES = [
  { key: 'hub', name: 'GeekHub 精选库', path: '', prefix: '' },
  { key: 'noah', name: '诺亚幻想', path: '诺亚幻想', prefix: 'noah_' },
  { key: 'azur', name: '碧蓝航线', path: '碧蓝航线 Azue Lane/Azue Lane(JP)', prefix: 'azur_' }
];
const GH_API = 'https://api.github.com/repos/Eikanya/live2d-model/contents/';
const GH_CDN = 'https://cdn.jsdelivr.net/gh/Eikanya/live2d-model@master/';
const GH_RAW = 'https://raw.githubusercontent.com/Eikanya/live2d-model/master/';
// 多通道取模型文件：CDN 对该仓库返回 403（超 50MB 限制），API 可用。
// 顺序：raw → API contents（base64）→ CDN 兜底。任一成功即可。
async function modelFileFetch(pathInRepo, timeout) {
  const enc = encodeURI(pathInRepo);
  const urls = [GH_RAW + enc, GH_API + enc, GH_CDN + enc];
  for (const u of urls) {
    try {
      const buf = await httpsGet(u, timeout || 90000);
      if (buf && buf.length) {
        // API 返回的是 JSON（含 base64 content），需解包
        if (u.startsWith(GH_API)) {
          try {
            const j = JSON.parse(buf.toString('utf-8'));
            if (j && j.content) return Buffer.from(j.content.replace(/\s/g, ''), 'base64');
            continue;
          } catch (e) { continue; }
        }
        return buf;
      }
    } catch (e) {}
  }
  return null;
}
let _marketCache = { key: null, items: [], ts: 0 };
function httpsGet(target, timeout, task) {
  // 用 Electron net：自动走 Windows 系统代理（Node 的 https 模块不走代理，国内网络下
  // api.github.com / raw.githubusercontent.com 会超时，导致更新检测永远显示"已是最新"）
  // task 为安装任务上下文时，支持中途取消：abort 请求 + reject(CANCELLED)
  return new Promise((resolve, reject) => {
    if (task && task.cancelled) return reject(new Error('CANCELLED'));
    let req;
    try { req = net.request(target); } catch (e) { return reject(e); }
    if (task) task._req = req;   // 供取消时 abort
    const chunks = [];
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); if (task) task._req = null; fn(v); };
    const onCancel = () => { try { req.abort(); } catch (e) {} finish(reject, new Error('CANCELLED')); };
    if (task) task._onCancel = onCancel;
    const timer = setTimeout(() => { try { req.abort(); } catch (e) {} finish(reject, new Error('timeout')); }, timeout || 30000);
    req.on('response', res => {
      if (task && task.cancelled) { res.resume(); return onCancel(); }
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        finish(()=>{}, null);
        return httpsGet(res.headers.location, timeout, task).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); finish(reject, new Error('HTTP ' + res.statusCode)); return; }
      res.on('data', c => { if (task && task.cancelled) return onCancel(); chunks.push(Buffer.from(c)); });
      res.on('end', () => finish(resolve, Buffer.concat(chunks)));
      res.on('error', e => finish(reject, e));
    });
    req.on('error', e => finish(reject, task && task.cancelled ? new Error('CANCELLED') : e));
    req.end();
  });
}
// ===== 自有精选模型库（公开仓库 John-HB/geekhub 的 models/ 分区） =====
const HUB_OWNER = 'John-HB', HUB_REPO = 'geekhub', HUB_BRANCH = 'master';
// 固定 commit：分支引用(raw@master/CDN@master)会被代理缓存锁死旧内容，
// 固定 commit 地址不可缓存，CHANGELOG 等频繁变化的文件用它读最新
const HUB_COMMIT = 'f9dcce4';
// 三通道取文件：raw → jsDelivr CDN → GitHub API blob(按 sha)，任一成功即可
// （api.github.com 匿名限流 60 次/小时，仅作最后兜底；列表/下载主力走 raw 与 CDN）
// 判断下载结果是否像"镜像错误页"而不是真实文件内容
function looksLikeBadResponse(filePath, buf) {
  if (!buf || !buf.length) return true;
  const head = buf.slice(0, 300).toString('utf-8').toLowerCase();
  if (head.includes('fastly error') || head.includes('unknown domain')) return true;
  // 非 html 文件却返回了 html 页面 → 必是错误页
  if (!/\.html?$/i.test(filePath)) {
    const t = head.replace(/^\s+/, '');
    if (t.startsWith('<!doctype') || t.startsWith('<html')) return true;
  }
  return false;
}
async function hubFetchBlob(owner, repo, branch, filePath, sha) {
  const enc = encodeURI(filePath);
  const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/` + enc;
  // 国内 raw 镜像优先（raw 无缓存，镜像拿到的永远是最新；jsDelivr @branch 缓存 12h 会锁死旧版）
  // 注意：代理镜像偶发返回 HTTP 200 + HTML 错误页（如 "Fastly error: unknown domain"），
  // 直接当文件内容写进去会把代码写坏，这里必须做内容校验
  for (const u of [
    `https://gh-proxy.com/` + rawUrl + '?t=' + Date.now(),
    rawUrl,
    `https://cdn.gh-proxy.com/` + rawUrl + '?t=' + Date.now(),
    `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/` + enc + '?t=' + Date.now()
  ]) {
    try {
      const b = await httpsGet(u, 90000);
      if (b && b.length && !looksLikeBadResponse(filePath, b)) return b;
    } catch (e) {}
  }
  if (sha) {
    try {
      const b = JSON.parse((await httpsGet(`https://api.github.com/repos/${owner}/${repo}/git/blobs/` + sha, 180000)).toString('utf-8'));
      if (b.content) return Buffer.from(b.content.replace(/\s/g, ''), 'base64');
    } catch (e) {}
  }
  return null;
}
// 模型分类清单（models-catalog.json，由打包脚本从 git 树生成，带分类/中文名/文件 sha）
let _hubCatalog = null, _hubCatalogTs = 0;
async function hubCatalog() {
  if (_hubCatalog && Date.now() - _hubCatalogTs < 1800000) return _hubCatalog;
  const enc = encodeURI('models-catalog.json');
  const rawUrl = `https://raw.githubusercontent.com/${HUB_OWNER}/${HUB_REPO}/${HUB_BRANCH}/` + enc;
  let buf = null;
  for (const u of [
    rawUrl,
    `https://cdn.gh-proxy.com/` + rawUrl + '?t=' + Date.now(),
    `https://gh-proxy.com/` + rawUrl + '?t=' + Date.now(),
    `https://cdn.jsdelivr.net/gh/${HUB_OWNER}/${HUB_REPO}@${HUB_BRANCH}/` + enc
  ]) {
    try { buf = await httpsGet(u, 30000); if (buf) break; } catch (e) {}
  }
  if (!buf) {
    // 兜底：API 单文件
    try {
      const j = JSON.parse((await httpsGet(`https://api.github.com/repos/${HUB_OWNER}/${HUB_REPO}/contents/models-catalog.json`, 60000)).toString('utf-8'));
      if (j.content) buf = Buffer.from(j.content.replace(/\s/g, ''), 'base64');
    } catch (e) {}
  }
  if (!buf) throw new Error('模型清单获取失败（raw/CDN/API 均不可用）');
  const j = JSON.parse(buf.toString('utf-8'));
  if (!j || !j.models) throw new Error('模型清单格式异常');
  _hubCatalog = j; _hubCatalogTs = Date.now();
  return j;
}
// 兜底：git tree（当 catalog 不可用时按目录结构下载）
let _hubTree = null, _hubTreeTs = 0;
async function hubTree() {
  if (_hubTree && Date.now() - _hubTreeTs < 1800000) return _hubTree;
  const rawList = `https://raw.githubusercontent.com/${HUB_OWNER}/${HUB_REPO}/${HUB_BRANCH}/filelist.json`;
  for (const u of [
    `https://cdn.gh-proxy.com/` + rawList + '?t=' + Date.now(),
    `https://gh-proxy.com/` + rawList + '?t=' + Date.now(),
    `https://cdn.jsdelivr.net/gh/${HUB_OWNER}/${HUB_REPO}@${HUB_BRANCH}/filelist.json?t=` + Date.now()
  ]) {
    try {
      const j = JSON.parse((await httpsGet(u, 30000)).toString('utf-8'));
      // 注意：filelist.json 只含 src 等增量文件，不含 models/ 模型资源。
      // 只有确实包含 models/ 时才用它，否则继续往下走 API git/trees 兜底
      if (j.files && Object.keys(j.files).some(k => k.startsWith('models/'))) {
        _hubTree = Object.keys(j.files).map(path => ({ path, type: 'blob', sha: j.files[path].sha }));
        _hubTreeTs = Date.now();
        return _hubTree;
      }
    } catch (e) {}
  }
  const buf = await httpsGet(`https://api.github.com/repos/${HUB_OWNER}/${HUB_REPO}/git/trees/${HUB_BRANCH}?recursive=1`, 60000);
  const j = JSON.parse(buf.toString('utf-8'));
  if (!j.tree) throw new Error(j.message || '仓库目录读取失败');
  _hubTree = j.tree; _hubTreeTs = Date.now();
  return _hubTree;
}
async function downloadHubModel(dirName, alias, progressCb) {
  let files = null;
  // 优先：catalog（免 API 限流）
  try {
    const cat = await hubCatalog();
    for (const list of Object.values(cat.models)) {
      const hit = list.find(m => m.dir === dirName);
      if (hit) { files = hit.files.map(f => ({ rel: f[0], sha: f[1] })); break; }
    }
  } catch (e) {}
  // 兜底：git tree
  if (!files) {
    const tree = await hubTree();
    const blobs = tree.filter(t => t.type === 'blob' && t.path.startsWith('models/' + dirName + '/'));
    if (!blobs.length) throw new Error('模型不存在或仓库目录读取失败');
    files = blobs.map(t => ({ rel: t.path.slice(('models/' + dirName + '/').length), sha: t.sha }));
  }
  // 下载到 userData/live2d（不放程序安装目录，避免升级/重装丢模型）
  const dst = path.join(USER_MODELS_DIR, alias);
  fs.mkdirSync(dst, { recursive: true });
  let done = 0, failed = 0;
  for (const f of files) {
    const local = path.join(dst, f.rel.replace(/\//g, path.sep));
    if (!(fs.existsSync(local) && fs.statSync(local).size > 0)) {
      const buf = await hubFetchBlob(HUB_OWNER, HUB_REPO, HUB_BRANCH, 'models/' + dirName + '/' + f.rel, f.sha);
      if (buf) { fs.mkdirSync(path.dirname(local), { recursive: true }); fs.writeFileSync(local, buf); }
      else failed++;
    }
    done++;
    if (progressCb) progressCb(done / files.length);
  }
  if (failed > files.length / 2) throw new Error('下载不完整，请稍后重试（失败 ' + failed + ' 个文件）');
  return { alias, files: files.length, missing: failed };
}
async function marketList(sourceKey) {
  const src = MODEL_SOURCES.find(s => s.key === sourceKey) || MODEL_SOURCES[0];
  if (src.key === 'hub') {
    try {
      const cat = await hubCatalog();
      const items = [];
      for (const c of cat.categories || Object.keys(cat.models)) {
        for (const m of (cat.models[c] || [])) items.push({ name: m.name, alias: m.dir, key: 'hub', cat: c, sizeMB: m.sizeMB });
      }
      if (!items.length) throw new Error('清单为空');
      return items;
    } catch (e) { return { error: e.message }; }
  }
  try {
    const buf = await httpsGet(GH_API + encodeURI(src.path), 30000);
    const items = JSON.parse(buf.toString('utf-8'));
    if (!Array.isArray(items)) throw new Error('列表格式异常');
    return items.filter(e => e.type === 'dir' && !e.name.endsWith('_hx'))
      .map(e => ({ name: e.name, alias: src.prefix + e.name, key: src.key }));
  } catch (e) {
    // API 403（匿名限流 60次/小时）时，用 git tree API 兜底列目录
    try {
      const treeBuf = await httpsGet('https://api.github.com/repos/Eikanya/live2d-model/git/trees/master?recursive=1', 60000);
      const tree = JSON.parse(treeBuf.toString('utf-8'));
      const prefix = src.path.replace(/\/$/, '') + '/';
      const names = new Set();
      for (const t of (tree.tree || [])) {
        if (t.type !== 'tree' || !t.path.startsWith(prefix)) continue;
        const rest = t.path.slice(prefix.length);
        if (!rest || rest.includes('/')) continue;
        if (rest.endsWith('_hx')) continue;
        names.add(rest);
      }
      if (names.size) return [...names].sort().map(n => ({ name: n, alias: src.prefix + n, key: src.key }));
    } catch (e2) {}
    return { error: e.message };
  }
}
function refsFromJson(j) {
  const out = [];
  if (j.FileReferences) {
    const fr = j.FileReferences;
    out.push(fr.Moc); (fr.Textures || []).forEach(t => out.push(t));
    Object.values(fr.Motions || {}).forEach(g => g.forEach(m => out.push(m.File || m)));
    (fr.Expressions || []).forEach(x => out.push(x.File || x));
  } else {
    const m = j.model; out.push(typeof m === 'string' ? m : m && m.file);
    (j.textures || []).forEach(t => out.push(t));
    Object.values(j.motions || {}).forEach(g => g.forEach(x => x.file || x));
  }
  return out.filter(Boolean);
}
async function downloadModel(sourceKey, dirName, alias, progressCb) {
  const src = MODEL_SOURCES.find(s => s.key === sourceKey) || MODEL_SOURCES[0];
  if (src.key === 'hub') return downloadHubModel(dirName, alias, progressCb);
  const base = src.path + '/' + dirName + '/';
  // 同样下载到 userData/live2d，避免升级丢模型
  const dst = path.join(USER_MODELS_DIR, alias);
  // 找 json
  let jname = null, j = null;
  for (const cand of ['model.model.json', '.model.json', dirName + '.model.json', 'model.json']) {
    try {
      const buf = await modelFileFetch(base + cand, 30000);
      const parsed = JSON.parse(buf.toString('utf-8'));
      if (refsFromJson(parsed).length) { jname = cand; j = parsed; break; }
    } catch (e) {}
  }
  if (!j) throw new Error('找不到模型配置');
  fs.mkdirSync(dst, { recursive: true });
  fs.writeFileSync(path.join(dst, alias + '.model.json'), JSON.stringify(j));
  const refs = refsFromJson(j);
  let done = 0;
  // 串行下载（避免 CDN 限流），每个失败单独记
  for (const rel of refs) {
    const local = path.join(dst, rel.replace(/\//g, path.sep));
    if (fs.existsSync(local) && fs.statSync(local).size > 0) { done++; continue; }
    try {
      const buf = await modelFileFetch(base + rel, 90000);
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(local, buf);
    } catch (e) {}
    done++;
    if (progressCb) progressCb(done / refs.length);
  }
  const missing = refs.filter(r => !fs.existsSync(path.join(dst, r.replace(/\//g, path.sep))));
  if (missing.length > refs.length / 2) throw new Error('下载不完整');
  return { alias, files: refs.length, missing: missing.length };
}

// ===== 全局唤起搜索（Alt+Space） =====
function createSearchWindow() {
  if (searchWindow && !searchWindow.isDestroyed()) return searchWindow;
  const display = screen.getPrimaryDisplay().workAreaSize;
  searchWindow = new BrowserWindow({
    width: 620, height: 460,
    x: Math.round((display.width - 620) / 2), y: Math.round(display.height * 0.18),
    frame: false, transparent: false, alwaysOnTop: true, resizable: false,
    show: false, backgroundColor: '#1e1e1e',
    webPreferences: { preload: path.join(__dirname, 'search-preload.js'), contextIsolation: true }
  });
  searchWindow.loadFile(path.join(RES, 'search.html'));
  searchWindow.on('blur', () => { if (searchWindow && !searchWindow.isDestroyed()) searchWindow.hide(); });
  searchWindow.on('closed', () => { searchWindow = null; });
  return searchWindow;
}
function toggleSearchWindow() {
  const win = createSearchWindow();
  if (win.isVisible()) { win.hide(); return; }
  win.show(); win.focus();
  win.webContents.send('search-focused');
}
function registerGlobalShortcut() {
  try {
    const ok = globalShortcut.register('Ctrl+Alt+Space', toggleSearchWindow);
    if (!ok) console.warn('[GeekHub] Ctrl+Alt+Space 注册失败（可能被占用）');
  } catch (e) { console.warn('[GeekHub] 快捷键注册异常:', e.message); }
  try {
    const ok2 = globalShortcut.register('Alt+Z', () => {
      try { toggleAnnotate(); } catch (e) { console.warn('[GeekHub] 标注切换失败:', e.message); }
    });
    if (!ok2) console.warn('[GeekHub] Alt+Z 注册失败（可能被占用）');
  } catch (e) { console.warn('[GeekHub] 快捷键注册异常:', e.message); }
  try {
    const ok3 = globalShortcut.register('Ctrl+Alt+A', () => {
      try { toggleAiWindow(); } catch (e) { console.warn('[GeekHub] AI助手切换失败:', e.message); }
    });
    if (!ok3) console.warn('[GeekHub] Ctrl+Alt+A 注册失败（可能被占用）');
  } catch (e) { console.warn('[GeekHub] 快捷键注册异常:', e.message); }
}

function openGroupManager() {
  if (autoSwitchWindow && !autoSwitchWindow.isDestroyed()) { autoSwitchWindow.focus(); return; }
  autoSwitchWindow = new BrowserWindow({
    width: 820, height: 640, minWidth: 700, minHeight: 500,
    title: '切换分组管理', backgroundColor: '#1e1e1e',
    webPreferences: { preload: path.join(__dirname, 'group-preload.js'), contextIsolation: true }
  });
  autoSwitchWindow.loadFile(path.join(RES, 'group-manager.html'));
  autoSwitchWindow.on('closed', () => { autoSwitchWindow = null; });
}

// 生成单个模型的缩略图（独立窗口渲染 → 截图保存）
async function genOneThumb(name) {
  const dir = path.join(RES, 'assets', 'live2d', '.thumbs');
  const tp = path.join(dir, name + '.png');
  if (fs.existsSync(tp)) return true;
  const info = findModelFile(name);
  if (!info) return false;
  thumbTarget = name;
  const win = new BrowserWindow({
    width: 240, height: 340, show: false, frame: false, transparent: true,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, webSecurity: false,
      backgroundThrottling: false,
      preload: path.join(__dirname, 'ball-preload.js')
    }
  });
  try {
    const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
    await withTimeout(win.loadFile(path.join(RES, 'live2d.html'), {}), 20000);
    // 等渲染层就绪：只有真正渲染成功才保存（最多 30 秒）
    const ok = await withTimeout(win.webContents.executeJavaScript(
      `new Promise(res=>{const t0=Date.now();const t=setInterval(()=>{` +
      `if(window.__live2dReady){clearInterval(t);res('ok');}` +
      `else if(window.__live2dFailed||Date.now()-t0>30000){clearInterval(t);res('fail');}},200)})`, true), 32000);
    if (ok !== 'ok') { try { fs.unlinkSync(tp); } catch (e) {} return false; }
    await new Promise(r => setTimeout(r, 900));
    const img = await withTimeout(win.webContents.capturePage(), 8000);
    fs.writeFileSync(tp, img.toPNG());
    return true;
  } catch (e) { try { fs.unlinkSync(tp); } catch (e2) {} return false; }
  finally {
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
    thumbTarget = null;
    if (pickerWindow && !pickerWindow.isDestroyed()) {
      pickerWindow.webContents.send('thumb-ready', name);
    }
  }
}
// 缩略图队列：4 路并发，支持"点单优先"（选择器里滚动到哪个模型就先给它生成）
let thumbBusy = false;
const thumbPriority = [];
async function ensureThumbs() {
  if (thumbBusy) return; thumbBusy = true;
  const dir = path.join(RES, 'assets', 'live2d', '.thumbs');
  fs.mkdirSync(dir, { recursive: true });
  let targetModels = live2dModels();
  if (process.env.THUMB_BATCH) {
    const limit = parseInt(process.env.THUMB_BATCH, 10) || 30;
    targetModels = targetModels.filter(n => !fs.existsSync(path.join(dir, n + '.png'))).slice(0, limit);
  } else {
    targetModels = targetModels.filter(n => !fs.existsSync(path.join(dir, n + '.png')));
  }
  let idx = 0;
  const next = () => {
    // 优先队列优先
    while (thumbPriority.length) {
      const p = thumbPriority.shift();
      if (p && !fs.existsSync(path.join(dir, p + '.png'))) return p;
    }
    return idx < targetModels.length ? targetModels[idx++] : null;
  };
  const worker = async () => {
    for (;;) {
      const name = next();
      if (!name) return;
      await genOneThumb(name);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  thumbBusy = false;
}
// 选择器里滚动到哪个模型，就优先给它生成缩略图
ipcMain.handle('thumb-path', (event, name) => {
  const p = path.join(RES, 'assets', 'live2d', '.thumbs', String(name || '') + '.png');
  return fs.existsSync(p) ? p : null;
});
ipcMain.on('thumb-request', (event, name) => {
  name = String(name || '');
  if (!name) return;
  const dir = path.join(RES, 'assets', 'live2d', '.thumbs');
  if (fs.existsSync(path.join(dir, name + '.png'))) return;
  if (!thumbPriority.includes(name)) thumbPriority.push(name);
  if (!thumbBusy) ensureThumbs();
});
// ===== 收藏 / 分组 / 养成 核心逻辑 =====
function favoritesList() { return favorites.slice(); }
function toggleFavorite(name) {
  const i = favorites.indexOf(name);
  if (i >= 0) favorites.splice(i, 1);
  else favorites.push(name);
  saveSettings(); refreshTray();
  return favorites.indexOf(name) >= 0;
}
function isFavorite(name) { return favorites.indexOf(name) >= 0; }
function switchSources() {
  const groups = Object.keys(switchGroups).sort();
  return { groups, current: switchGroup };
}
function switchPool() {
  // 当前切换数据源：指定分组优先，否则用收藏夹
  let pool = switchGroup && switchGroups[switchGroup] ? switchGroups[switchGroup].slice() : favorites.slice();
  pool = pool.filter(n => !!findModelFile(n));
  if (!pool.length) pool = [live2dModel];
  return pool;
}
function doAutoSwitch() {
  const pool = switchPool();
  if (pool.length < 2) return;
  let next = pool[(pool.indexOf(live2dModel) + 1) % pool.length];
  if (next === live2dModel) next = pool[0];
  setLive2dModel(next);
}
function restartSwitchTimer() {
  if (switchTimer) { clearInterval(switchTimer); switchTimer = null; }
  if (petRunMode === 'timer') {
    switchTimer = setInterval(doAutoSwitch, Math.max(5, switchInterval) * 1000);
  }
}
// ===== 养成：可切换的动漫境界系统 =====
// 每部作品有自己真实的大境界数与小阶划分；统一用"进度百分比"驱动经验，切换时进度对应
// 满级需约 3 年在线（在线 1 秒 = 1 经验），2.5 次幂，越往后越难
const CN_NUM = ['一','二','三','四','五','六','七','八','九','十','十一','十二','十三','十四','十五'];
// 十档配色（大境界超过 10 时循环取色）
const REALM_COLORS = ['#9e9e9e','#4caf50','#03a9f4','#2196f3','#3f51b5',
                      '#9c27b0','#673ab7','#ff9800','#ff5722','#ffd700'];
const NUM9 = (n) => CN_NUM[n - 1] || String(n);
// steps: 每大境的小阶称呼数组（数量与叫法按原著）；realms: 大境界名数组
const LEVEL_SYSTEMS = [
  { key:'doupo', name:'斗破苍穹', desc:'10 大境界 × 9 星',
    realms:['斗者','斗师','大斗师','斗灵','斗王','斗皇','斗宗','斗尊','斗圣','斗帝'],
    steps:Array.from({length:9},(_,i)=>NUM9(i+1)+'星') },
  { key:'douluo', name:'斗罗大陆', desc:'10 大境界 × 10 级魂力',
    realms:['魂士','魂师','大魂师','魂尊','魂宗','魂王','魂帝','魂圣','魂斗罗','封号斗罗'],
    steps:Array.from({length:10},(_,i)=>NUM9(i+1)+'级') },
  { key:'xianni', name:'仙逆', desc:'10 大境界 × 9 层',
    realms:['炼气','筑基','结丹','元婴','化神','婴变','问鼎','阴虚','阳实','渡劫'],
    steps:Array.from({length:9},(_,i)=>NUM9(i+1)+'层') },
  { key:'jianlai', name:'剑来·练气士', desc:'15 境（下五/中五/上五）',
    realms:['铜皮','草根','柳筋','骨气','铸炉','洞府','观海','龙门','金丹','元婴','玉璞','仙人','飞升','十四境','十五境'],
    steps:['初','中','后'] },
  { key:'wufu', name:'剑来·纯粹武夫', desc:'11 境（炼体/气/神/止境/武神）',
    // 武夫 11 境：1-3 炼体、4-6 炼气、7-9 炼神、10 止境、11 武神；止境内含气盛/归真/神到三层
    realms:['泥胚','木胎','水银','英魂','雄魄','武胆','金身','远游','山巅','止境','武神'],
    steps:['初','中','后'] },
  { key:'fanren', name:'凡人修仙', desc:'9 大境界 × 4 期',
    realms:['炼气','筑基','结丹','元婴','化神','炼虚','合体','大乘','渡劫'],
    steps:['初期','中期','后期','大圆满'] },
  { key:'zhetian', name:'遮天', desc:'9 大境界 × 9 重',
    realms:['轮海','道宫','四极','化龙','仙台','圣人','大圣','准帝','大帝'],
    steps:Array.from({length:9},(_,i)=>NUM9(i+1)+'重') },
  { key:'wanmei', name:'完美世界', desc:'10 大境界 × 9 重',
    realms:['搬血','洞天','化灵','铭纹','列阵','尊者','教主','王侯','皇者','准仙帝'],
    steps:Array.from({length:9},(_,i)=>NUM9(i+1)+'重') },
  { key:'tunshi', name:'吞噬星空', desc:'10 大境界 × 9 阶',
    realms:['学徒','行星级','恒星级','宇宙级','域主','界主','不朽','宇宙尊者','宇宙之主','宇宙最强者'],
    steps:Array.from({length:9},(_,i)=>NUM9(i+1)+'阶') },
  { key:'wudong', name:'武动乾坤', desc:'10 大境界 × 9 重',
    realms:['淬体','地元','凝元','吞噬','造化','轮回','生死','转轮','大乘','祖境'],
    steps:Array.from({length:9},(_,i)=>NUM9(i+1)+'重') },
  { key:'xiuxian', name:'通用修仙', desc:'10 大境界 × 9 层',
    realms:['炼气','筑基','结丹','元婴','化神','炼虚','合体','大乘','渡劫','飞升'],
    steps:Array.from({length:9},(_,i)=>NUM9(i+1)+'层') }
];
let levelSystemKey = 'doupo';
function currentSystem() {
  return LEVEL_SYSTEMS.find(s => s.key === levelSystemKey) || LEVEL_SYSTEMS[0];
}
function systemRealms() {
  return currentSystem().realms.map((name, i) => ({ name, color: REALM_COLORS[i % REALM_COLORS.length] }));
}
function maxStageOf(sys) { return sys.realms.length * sys.steps.length; }
function MAX_STAGE() { return maxStageOf(currentSystem()); }
// 满级经验 = 3 年在线秒数（3×365 天）；2.5 次幂让后期升一阶要几个月
const MAX_EXP = 3 * 365 * 24 * 3600;   // 94,608,000
// 当前体系下第 n 阶所需累计经验（按该体系总阶数归一化）
function expForStage(n, sys) {
  sys = sys || currentSystem();
  const total = maxStageOf(sys);
  if (n <= 1) return 0;
  if (n >= total) return MAX_EXP;
  return Math.floor(MAX_EXP * Math.pow((n - 1) / (total - 1), 2.5));
}
function stageForExp(exp, sys) {
  sys = sys || currentSystem();
  const total = maxStageOf(sys);
  let st = 1;
  for (let i = 1; i <= total; i++) {
    if (exp >= expForStage(i, sys)) st = i; else break;
  }
  return st;
}
// 进度百分比（0~1）——跨体系切换的通用货币
function progressOf(exp) { return Math.max(0, Math.min(1, Math.pow((exp || 0) / MAX_EXP, 1 / 2.5))); }
function stageForProgress(p, sys) {
  sys = sys || currentSystem();
  const total = maxStageOf(sys);
  return Math.max(1, Math.min(total, 1 + Math.floor(p * total)));
}
function stageInfo(stage, sys) {
  sys = sys || currentSystem();
  const total = maxStageOf(sys);
  const st = Math.max(1, Math.min(total, stage || 1));
  const stepCount = sys.steps.length;
  const ri = Math.floor((st - 1) / stepCount);
  const stepIdx = (st - 1) % stepCount;
  const realm = sys.realms[ri];
  const stepLabel = sys.steps[stepIdx];
  return {
    stage: st, realmIndex: ri, star: stepIdx + 1,
    realm: realm, color: REALM_COLORS[ri % REALM_COLORS.length],
    starLabel: stepLabel,
    name: realm + ' · ' + stepLabel,
    isBreakthrough: stepIdx === 0 && ri > 0     // 跨大境界 = 突破
  };
}
function growthLabel() { return stageInfo(petGrowth.level).name; }
function growthTick() {
  const now = Date.now();
  const dt = Math.min(now - (petGrowth.lastTick || now), 60000); // 单次最多记 60 秒，防休眠跳变
  petGrowth.lastTick = now;
  if (dt <= 0 || dt > 60000) return;
  petGrowth.onlineMs = (petGrowth.onlineMs || 0) + dt;
  // 装扮评分加成：每 100 评分 +10% 经验（最高 +50%）
  const bonus = 1 + Math.min(0.5, Math.floor(outfitScore().total / 100) * 0.1);
  petGrowth.exp = (petGrowth.exp || 0) + dt / 1000 * bonus;   // 在线 1 秒 = 1 经验 × 装扮加成
  const newStage = stageForExp(petGrowth.exp);
  if (newStage > petGrowth.level) {
    const info = stageInfo(newStage);
    petGrowth.level = newStage;
    if (ballWindow && !ballWindow.isDestroyed()) {
      ballWindow.webContents.send('ball-breakthrough', {
        realm: info.realm, star: info.starLabel, name: info.name, big: info.isBreakthrough, color: info.color
      });
      ballWindow.webContents.send('ball-fx', 'happy');
    }
    saveSettings();
  }
}
function findModelFile(name) {
  // 扫描目录内任意 model json（文件名不限：xxx.model3.json / model.json / xxx.model.json）
  // 先找内置模型目录，再找用户下载目录（userData/live2d，升级不丢）
  const candidates = [
    { dir: path.join(RES, 'assets', 'live2d', name), user: false },
    { dir: path.join(USER_MODELS_DIR, name), user: true }
  ];
  for (const c of candidates) {
    try {
      const files = fs.readdirSync(c.dir);
      const f3 = files.find(f => f.endsWith('.model3.json'));
      if (f3) return { name, file: f3, c3: true, dir: c.dir, user: c.user };
      const f2 = files.find(f => f.endsWith('.model.json') || f === 'model.json');
      if (f2) return { name, file: f2, c3: false, dir: c.dir, user: c.user };
    } catch (e) {}
  }
  return null;
}
function setLive2dSize(size) {
  live2dSize = size; saveSettings();
  if (petMode === 'live2d' && ballWindow && !ballWindow.isDestroyed()) { phys.ready = false; ballWindow.destroy(); ballWindow = null; }
  if (petMode === 'live2d') showBall();
  refreshTray();
}
function setLive2dModel(name) {
  noteSwitch();
  live2dModel = name; saveSettings();
  if (ballWindow && !ballWindow.isDestroyed()) { phys.ready = false; ballWindow.destroy(); ballWindow = null; }
  if (petMode === 'live2d') showBall();
  refreshTray();
}
const LIVE2D_SIZES = {
  small:  { w: 180, h: 255 },
  medium: { w: 240, h: 340 },
  large:  { w: 320, h: 453 },
  xlarge: { w: 400, h: 566 }
};
function ballDims() {
  if (petMode === 'live2d') return LIVE2D_SIZES[live2dSize] || LIVE2D_SIZES.medium;
  if (petMode === 'girl') return { w: 170, h: 238 };
  return { w: 92, h: 92 };
}
function petThemes() {
  try {
    return fs.readdirSync(PETS_DIR, { withFileTypes: true })
      .filter(e => e.isDirectory()).map(e => e.name).sort();
  } catch (e) { return ['麦小雯']; }
}
function petImage(state) {
  const p = path.join(PET_DIR, state + '.png');
  if (fs.existsSync(p)) return nativeImage.createFromPath(p);
  return nativeImage.createEmpty();
}

// ---------------- 主窗口 ----------------
function createMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return;
  mainWindow = new BrowserWindow({
    width: 1280, height: 800, minWidth: 980, minHeight: 640,
    frame: false,
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(RES, 'index.html'));
  mainWindow.webContents.once('did-finish-load', () => {
    mainWindow.webContents.send('ui-theme-changed', uiTheme);
  });
  mainWindow.once('ready-to-show', () => { if (!quitting) mainWindow.show(); });
  // 关闭 = 隐藏到悬浮球（像微信），不真退出
  mainWindow.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    mainWindow.hide();
    showBall();
  });
}

// ---------------- 悬浮球窗口 ----------------
function ballPage() {
  if (petMode === 'live2d') return 'live2d.html';
  if (petMode === 'girl') return 'pet.html';
  return 'ball.html';
}
function createBall() {
  if (ballWindow && !ballWindow.isDestroyed()) return;
  const d = ballDims();
  ballWindow = new BrowserWindow({
    width: d.w, height: d.h,
    frame: false, transparent: true, resizable: false,
    hasShadow: false, skipTaskbar: true, alwaysOnTop: true,
    show: false,
      webPreferences: {
        contextIsolation: true, nodeIntegration: false,
        // Live2D 模型需要 fetch 本地文件，关掉本地页面的 web 安全限制
        webSecurity: petMode !== 'live2d',
        // 关键：助手是常驻透明置顶窗口，默认会被 Chromium 后台节流（掉帧/画面滞后）
        backgroundThrottling: false,
        preload: path.join(__dirname, 'ball-preload.js')
      }
  });
  ballWindow.loadFile(path.join(RES, ballPage()));
  if (petMode === 'live2d') {
    // 默认穿透：只有鼠标落在模型上才可交互，透明区域不挡桌面
    ballWindow.setIgnoreMouseEvents(true, { forward: true });
  }
  if (petMode === 'image') {
    ballWindow.webContents.once('did-finish-load', () => {
      const p = path.join(PET_DIR, 'idle.png').replace(/\\/g, '/');
      ballWindow.webContents.send('set-pet', p);
    });
  }
  // 窗口销毁时立刻停掉 tick 循环，避免往已 dispose 的 webContents 发送导致刷屏报错
  ballWindow.webContents.on('destroyed', () => {
    phys.ready = false;
    startBallLoop._gen = (startBallLoop._gen || 0) + 1; if (startBallLoop._t) { clearTimeout(startBallLoop._t); startBallLoop._t = null; }
  });
  ballWindow.on('closed', () => { ballWindow = null; phys.ready = false; });
  // 【修复】窗口重新显示时，确保眼球跟随循环在跑、ready 为 true
  // （曾因 did-finish-load 不再触发 + 循环被 destroyed 清理，导致窗口重新显示后眼睛完全不动）
  ballWindow.on('show', () => {
    try {
      if (!ballWindow.webContents.isLoading() && ballWindow.webContents.mainFrame) phys.ready = true;
    } catch (e) {}
    startBallLoop();
  });
}

// ===== 桌面悬浮抽屉 =====
function drawerPos() {
  const a = screen.getPrimaryDisplay().workAreaSize;
  if (drawerSavedPos && typeof drawerSavedPos.x === 'number') return drawerSavedPos;
  return { x: Math.max(0, a.width - 320), y: Math.max(0, a.height - 460) };
}
let drawerSavedPos = null;
let drawerStyle = { opacity: 0.86, color: '#dbeafe', collapsed: false };  // 抽屉外观（默认浅蓝渐变）
function createDrawerWindow() {
  if (drawerWindow && !drawerWindow.isDestroyed()) return drawerWindow;
  const p = drawerPos();
  const cw = drawerStyle.collapsed ? 56 : 300, ch = drawerStyle.collapsed ? 56 : 420;
  drawerWindow = new BrowserWindow({
    width: cw, height: ch, x: p.x, y: p.y,
    frame: false, transparent: true, resizable: true, hasShadow: false,
    skipTaskbar: true, alwaysOnTop: true, show: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'drawer-preload.js'), contextIsolation: true, backgroundThrottling: false }
  });
  drawerWindow.loadFile(path.join(RES, 'drawer.html'));
  drawerWindow.on('moved', () => {
    if (drawerWindow && !drawerWindow.isDestroyed()) drawerSavedPos = drawerWindow.getBounds();
  });
  drawerWindow.on('closed', () => { drawerWindow = null; });
  return drawerWindow;
}
function showDrawer() {
  const win = createDrawerWindow();
  if (win.isVisible()) win.hide(); else { win.show(); win.setAlwaysOnTop(true); }
}
ipcMain.handle('drawer-toggle', () => { showDrawer(); return { ok:true }; });
ipcMain.on('drawer-move', (event, dx, dy) => {
  if (!drawerWindow || drawerWindow.isDestroyed()) return;
  const [x, y] = drawerWindow.getPosition();
  drawerWindow.setPosition(x + dx, y + dy);
});
ipcMain.on('drawer-close', () => { if (drawerWindow && !drawerWindow.isDestroyed()) drawerWindow.hide(); });
ipcMain.on('drawer-open-main', () => { showMainWindow(); });
ipcMain.handle('drawer-style', () => drawerStyle);
ipcMain.handle('drawer-style-set', (event, patch) => {
  drawerStyle = Object.assign(drawerStyle, patch || {});
  saveSettings();
  if (drawerWindow && !drawerWindow.isDestroyed()) {
    drawerWindow.webContents.send('drawer-style-changed', drawerStyle);
    if (typeof drawerStyle.collapsed === 'boolean') {
      const cw = drawerStyle.collapsed ? 56 : 300, ch = drawerStyle.collapsed ? 56 : 420;
      drawerWindow.setSize(cw, ch);
    }
  }
  return { ok:true, style:drawerStyle };
});
// 从桌面拖进来的文件 → 转成桌面项 ID（不会移动原文件）
// 抽屉存储根目录：默认 C:\Users\<用户>\.GeekHub抽屉，可在桌面整理页配置；文件夹加隐藏属性
let drawerRoot = '';
function hideDirWin(dir) {
  try { if (process.platform === 'win32') require('child_process').execFile('attrib', ['+h', dir], () => {}); } catch (e) {}
}
const _storeReady = new Set();
function drawerStoreRoot() {
  let base;
  try { base = drawerRoot || app.getPath('home'); } catch (e) { base = app.getPath('userData'); }
  const dir = path.join(base, '.GeekHub抽屉');
  if (!_storeReady.has(dir)) {
    _storeReady.clear(); _storeReady.add(dir);
    // 只在目录新建/路径变化时做一次磁盘操作 + 隐藏属性设置（避免每次调用都 spawn attrib 进程）
    try { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); hideDirWin(dir); } catch (e) {}
  }
  return dir;
}
// 把 src 目录顶层内容并入 dst（同名文件夹逐文件合并，避免丢数据）
function moveDirContents(src, dst) {
  if (!fs.existsSync(src)) return;
  try { fs.mkdirSync(dst, { recursive: true }); } catch (e) {}
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name), d = path.join(dst, name);
    if (fs.existsSync(d)) {
      try {
        if (fs.statSync(s).isDirectory() && fs.statSync(d).isDirectory()) {
          for (const f of fs.readdirSync(s)) {
            const ext = path.extname(f), nm = f.slice(0, f.length - ext.length);
            let df = path.join(d, f), i = 1;
            while (fs.existsSync(df)) df = path.join(d, nm + '_' + i++ + ext);
            try { fs.renameSync(path.join(s, f), df); } catch (e2) {}
          }
          try { fs.rmSync(s, { recursive: true, force: true }); } catch (e2) {}
        }
      } catch (e) {}
      continue;
    }
    try { fs.renameSync(s, d); }
    catch (e) { try { fs.cpSync(s, d, { recursive: true }); fs.rmSync(s, { recursive: true, force: true }); } catch (e2) {} }
  }
}
// 修复 desktopItemMap 里失效的存储路径：按"组名子文件夹 + 文件名"在所有候选存储目录里找回
function repairDrawerPaths() {
  const stores = new Set([drawerStoreRoot()]);
  try { stores.add(path.join(app.getPath('home'), '.GeekHub抽屉')); } catch (e) {}
  try { stores.add(path.join(app.getPath('desktop'), '.GeekHub抽屉')); } catch (e) {}
  const idGroup = {};
  for (const g of Object.keys(desktopGroups)) desktopGroups[g].forEach(id => { idGroup[id] = g; });
  let fixed = 0;
  for (const id of Object.keys(desktopItemMap)) {
    const it = desktopItemMap[id];
    if (!it || !it.moved) continue;
    if (typeof it.path === 'string' && it.path && fs.existsSync(it.path)) continue;
    const base = path.basename(it.origPath || it.path || '');
    if (!base) continue;
    let found = null;
    for (const st of stores) {
      if (!fs.existsSync(st)) continue;
      const g = idGroup[id];
      const dirs = g ? [path.join(st, safeGroupName(g)), st] : [st];
      for (const dir of dirs) {
        const direct = path.join(dir, base);
        if (fs.existsSync(direct)) { found = direct; break; }
      }
      if (found) break;
    }
    if (found) { it.path = found; fixed++; }
  }
  if (fixed) { saveSettings(); console.log('[GeekHub] 已修复', fixed, '条抽屉文件路径'); }
  return fixed;
}
// 旧数据归位：桌面旧目录 + 默认用户目录 里的文件，全部并入当前存储目录，然后修复记录路径
function migrateDrawerStore() {
  const cur = drawerStoreRoot();
  const sources = [];
  try { sources.push(path.join(app.getPath('desktop'), '.GeekHub抽屉')); } catch (e) {}
  try { sources.push(path.join(app.getPath('home'), '.GeekHub抽屉')); } catch (e) {}
  for (const s of sources) {
    if (path.normalize(s).toLowerCase() === path.normalize(cur).toLowerCase()) continue;
    if (!fs.existsSync(s)) continue;
    moveDirContents(s, cur);
    try { if (!fs.readdirSync(s).length) fs.rmSync(s, { recursive: true, force: true }); } catch (e) {}
  }
  repairDrawerPaths();
}
function safeGroupName(n) { return String(n || '未分组').replace(/[\\/:*?"<>|]/g, '_'); }
// 真移动：文件从桌面移到隐藏文件夹，记录原始位置
function movePathsToGroup(group, paths) {
  if (!desktopGroups[group]) return { ok:false, error:'抽屉不存在' };
  const storeDir = path.join(drawerStoreRoot(), safeGroupName(group));
  try { fs.mkdirSync(storeDir, { recursive: true }); } catch (e) { return { ok:false, error:'创建存储目录失败：' + e.message }; }
  const added = [], failed = [];
  (paths || []).forEach(raw => {
    try {
      const p = path.normalize(String(raw || '').replace(/\/+/g, '\\'));   // 规范化斜杠
      if (!fs.existsSync(p)) { failed.push(path.basename(p) + '（文件不存在）'); return; }
      const id = itemId(p);
      if (desktopGroups[group].includes(id)) return;   // 已在该组
      // 目标路径：存到隐藏文件夹，重名时加序号
      const base = path.basename(p);
      let dst = path.join(storeDir, base), i = 1;
      while (fs.existsSync(dst)) { const ext = path.extname(base), nm = base.slice(0, base.length - ext.length); dst = path.join(storeDir, nm + '_' + i + ext); i++; }
      fs.renameSync(p, dst);   // 真移动
      desktopItemMap[id] = { path: dst, origPath: p, name: base.replace(/\.[^.]+$/, ''), type: fs.statSync(dst).isDirectory() ? 'folder' : 'file', moved: true };
      desktopGroups[group].push(id);
      added.push(path.basename(p));
    } catch (e) { failed.push(path.basename(p) + '（' + e.message.slice(0,20) + '）'); }
  });
  saveSettings();
  return { ok:true, added:added.length, names:added, failed };
}
ipcMain.handle('drawer-add-paths', (event, args) => movePathsToGroup((args||{}).group, (args||{}).paths || []));
// 一键还原全部抽屉图标到桌面原位
ipcMain.handle('drawer-restore-all', () => {
  let restored = 0, failed = [];
  Object.keys(desktopGroups).forEach(g => {
    desktopGroups[g].forEach(id => {
      const info = desktopItemMap[id];
      if (!info || !info.moved) return;
      try {
        if (fs.existsSync(info.path) && !fs.existsSync(info.origPath)) {
          fs.mkdirSync(path.dirname(info.origPath), { recursive:true });
          fs.renameSync(info.path, info.origPath); restored++;
        }
        delete desktopItemMap[id];
      } catch (e) { failed.push(info.name + '：' + e.message.slice(0,20)); }
    });
    desktopGroups[g] = [];
  });
  saveSettings();
  return { ok:true, restored, failed };
});
ipcMain.handle('drawer-store-path', () => drawerStoreRoot());
// 抽屉存放目录配置：查询 / 选择目录 / 保存
ipcMain.handle('drawer-root-get', () => ({
  configured: drawerRoot !== '',
  store: drawerStoreRoot(),
  defaultBase: app.getPath('home')
}));
ipcMain.handle('drawer-root-pick', async () => {
  try {
    const r = await dialog.showOpenDialog({ title: '选择抽屉存放目录', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths.length) return { ok: false };
    return { ok: true, dir: r.filePaths[0] };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('drawer-root-set', (event, dir) => {
  dir = String(dir || '').trim();
  let base;
  if (!dir) { try { base = app.getPath('home'); } catch (e) { return { ok:false, error:'获取默认目录失败' }; } }
  else {
    try { if (!fs.statSync(dir).isDirectory()) return { ok:false, error:'请选择一个文件夹' }; }
    catch (e) { return { ok:false, error:'目录不存在' }; }
    base = dir;
  }
  if (drawerRoot === base) return { ok:true, store: drawerStoreRoot() };
  const oldStore = drawerStoreRoot();   // 改之前文件所在位置
  drawerRoot = base;
  saveSettings();
  const newStore = drawerStoreRoot();
  if (path.normalize(oldStore).toLowerCase() !== path.normalize(newStore).toLowerCase()) {
    moveDirContents(oldStore, newStore);   // 已收进抽屉的文件一起搬到新目录
  }
  repairDrawerPaths();                     // 重新校正记录里的路径
  return { ok:true, store:newStore };
});

function showBall(atBottomRight = false) {
  createBall();
  if (atBottomRight) {
    const area = screen.getPrimaryDisplay().workAreaSize;
    const d = ballDims();              // 用窗口真实尺寸，不能用固定120（窗口大部分会跑到屏幕外）
    const margin = 8;
    ballWindow.setPosition(
      Math.max(0, area.width - d.w - margin),
      Math.max(0, area.height - d.h - margin)
    );
  }
  ballWindow.show();
  ballWindow.setAlwaysOnTop(true);
  // frame 就绪前不发送（phys.ready=false），避免往未就绪 webContents 发送刷屏报错
  // 【修复】did-finish-load 对"已加载过的窗口"不会再触发（窗口复用/重新显示时），
  // 若此时 phys.ready 曾是 false 就永远卡住 → 眼球跟随彻底失效。这里做兜底判定：
  // 页面已完成加载（!isLoading()）就立即置 ready=true，不依赖事件再来一次。
  phys.ready = false;
  ballWindow.webContents.once('did-finish-load', () => { phys.ready = true; });
  try {
    if (!ballWindow.webContents.isLoading() && ballWindow.webContents.mainFrame) phys.ready = true;
  } catch (e) {}
  startBallLoop();
}
function hideBall() { if (ballWindow && !ballWindow.isDestroyed()) ballWindow.hide(); }
function showMainWindow() {
  // 助手持续显示在主界面旁边（用户希望打开主界面时助手仍在桌面）
  createMainWindow();
  mainWindow.show();
  mainWindow.focus();
  if (petMode && ballWindow && !ballWindow.isDestroyed() && !ballWindow.isVisible()) showBall();
}

// ---------------- 助手物理 / 跟随引擎 ----------------
const TICK = 16;                       // ms，约 60fps
const DRAG_TICK = 8;                  // ms，拖动时提高到 125Hz，避免一卡一卡
const GRAVITY = 2200;                  // px/s²，抛掷下落
const REST = 0.55;                     // 反弹能量保留
const FOLLOW_LERPS = { slow: 0.07, normal: 0.14, fast: 0.3 };   // 跟随缓动系数（档位）
let followSpeed = 'normal';
let eyeSpeed = 'normal';             // 眼动跟随速度 slow | normal | fast
function dims() { return ballDims(); } // 当前助手窗口尺寸
const phys = {
  mode: 'idle',          // idle | throw | follow
  vx: 0, vy: 0,
  lastT: 0, lastX: 0, lastY: 0,
  follow: false,         // 跟随鼠标开关（用户设置）
  dragging: false,
  grabDX: 46, grabDY: 46,          // 抓取点在球内的偏移
  dragHist: [],                    // 拖拽速度采样
  lastSent: 0, lastMotion: '',     // 节流动画状态
  lastCursorSent: 0,               // 眼球跟随节流
  ready: false                     // 渲染层 frame 是否就绪（未就绪时不发送，避免刷屏报错）
};

// 合并所有显示器的工作区：允许助手在双屏/多屏之间自由拖动
function allWorkArea() {
  try {
    const displays = screen.getAllDisplays();
    let x = Infinity, y = Infinity, r = -Infinity, b = -Infinity;
    for (const d of displays) {
      const w = d.workArea;
      x = Math.min(x, w.x); y = Math.min(y, w.y);
      r = Math.max(r, w.x + w.width); b = Math.max(b, w.y + w.height);
    }
    if (r > x && b > y) return { x, y, width: r - x, height: b - y };
  } catch (e) {}
  return screen.getPrimaryDisplay().workArea;
}
function clampToWorkArea(x, y) {
  const wa = allWorkArea();
  const d = dims();
  return [
    Math.max(wa.x, Math.min(x, wa.x + wa.width - d.w)),
    Math.max(wa.y, Math.min(y, wa.y + wa.height - d.h))
  ];
}

function ballTick() {
  if (!ballWindow || ballWindow.isDestroyed() || !ballWindow.isVisible()) { phys.lastT = Date.now(); return; }
  const now = Date.now();
  const dt = Math.min(0.05, (now - phys.lastT) / 1000) || 0.03;
  phys.lastT = now;
  const [x, y] = ballWindow.getPosition();
  let nx = x, ny = y;
  const cursor = screen.getCursorScreenPoint();

  if (phys.dragging) {
    // 主进程驱动拖拽：窗口贴住光标（即使鼠标移出小窗口也能继续）
    const grabX = cursor.x - phys.grabDX, grabY = cursor.y - phys.grabDY;
    const [cx2, cy2] = clampToWorkArea(grabX, grabY);
    // 速度采样（150ms 窗口）
    const nowMs = now;
    phys.dragHist.push({ t: nowMs, x: cx2, y: cy2 });
    while (phys.dragHist.length && nowMs - phys.dragHist[0].t > 150) phys.dragHist.shift();
    if (cx2 !== x || cy2 !== y) ballWindow.setPosition(cx2, cy2);
    phys.lastX = x; phys.lastY = y;
    return;
  }
  if (phys.mode === 'throw') {
    // 抛掷：重力 + 边界反弹
    const d = dims();
    phys.vy += GRAVITY * dt;
    nx = x + phys.vx * dt;
    ny = y + phys.vy * dt;
    const wa = allWorkArea();
    let bounced = false;
    if (nx < wa.x) { nx = wa.x; phys.vx = -phys.vx * REST; bounced = true; }
    if (nx > wa.x + wa.width - d.w) { nx = wa.x + wa.width - d.w; phys.vx = -phys.vx * REST; bounced = true; }
    if (ny < wa.y) { ny = wa.y; phys.vy = -phys.vy * REST; bounced = true; }
    if (ny > wa.y + wa.height - d.h) {
      ny = wa.y + wa.height - d.h;
      phys.vy = -phys.vy * REST; phys.vx *= 0.82; bounced = true;
      if (Math.abs(phys.vy) < 60) {
        phys.vy = 0;
        if (Math.abs(phys.vx) < 25) {
          phys.vx = 0;
          phys.mode = phys.follow ? 'follow' : 'idle';
          try { if (phys.ready && ballWindow && !ballWindow.isDestroyed() && ballWindow.webContents && !ballWindow.webContents.isDestroyed()) ballWindow.webContents.send('ball-fx', 'squash'); } catch (e) {}
        }
      }
    }
    if (bounced && Math.abs(phys.vy) + Math.abs(phys.vx) > 120) {
      try { if (phys.ready && ballWindow && !ballWindow.isDestroyed() && ballWindow.webContents && !ballWindow.webContents.isDestroyed()) ballWindow.webContents.send('ball-fx', 'squash'); } catch (e) {}
    }
  } else if (phys.mode === 'follow' && phys.follow) {
    // 跟随：缓动追到光标上方
    const d = dims();
    const tx = cursor.x - d.w / 2;
    const ty = cursor.y - d.h - 10;
    const lerp = FOLLOW_LERPS[followSpeed] || 0.14;
    nx = x + (tx - x) * lerp;
    ny = y + (ty - y) * lerp;
    [nx, ny] = clampToWorkArea(nx, ny);
  }

  const moved = (nx !== x || ny !== y);
  if (moved) ballWindow.setPosition(Math.round(nx), Math.round(ny));

  // 眼球跟随：每个 tick 都发送（30ms ≈ 33fps，保证丝滑）
  // 用 mainFrame 判断帧是否真的存活：窗口 destroy() 进行中时 isDestroyed() 仍返回 false，
  // 但 mainFrame 已是 null，此时发送会触发 Electron 内部 "Render frame was disposed" 刷屏
  var _bw = (typeof ballWindow !== 'undefined') ? ballWindow : null;
  if (phys.ready && _bw && !_bw.isDestroyed() && _bw.webContents && !_bw.webContents.isDestroyed() && _bw.webContents.mainFrame) {
    try {
      const d = dims();
      _bw.webContents.send('ball-cursor', {
        dx: cursor.x - (nx + d.w / 2),
        dy: cursor.y - (ny + d.h / 2)
      });
    } catch (e) {}
  }
  // 节流发送运动状态给渲染层（走路动画 / 方向翻转）
  if (now - phys.lastSent > 110) {
    const speed = Math.hypot(nx - x, ny - y) / Math.max(dt, 0.001);
    const dir = (nx < x) ? 'left' : (nx > x) ? 'right' : '';
    const motion = (phys.mode === 'throw') ? 'fly'
      : speed > 260 ? 'run' + (dir ? ':' + dir : '')
      : speed > 40 ? 'walk' + (dir ? ':' + dir : '')
      : 'idle';
    if (motion !== phys.lastMotion && phys.ready && ballWindow && !ballWindow.isDestroyed() && ballWindow.webContents && !ballWindow.webContents.isDestroyed()) {
      try { ballWindow.webContents.send('ball-motion', motion); } catch (e) {}
      phys.lastMotion = motion;
    }
    phys.lastSent = now;
  }
}
function startBallLoop() {
  if (startBallLoop._t) return;
  phys.lastT = Date.now();
  // 代际号：窗口销毁重建时递增，旧循环链发现代号变了立即退出，避免多条链并存往已销毁窗口发送
  const gen = (startBallLoop._gen || 0) + 1;
  startBallLoop._gen = gen;
  // 自调度循环：拖动时用更高频率（DRAG_TICK），平时 TICK
  const loop = () => {
    if (startBallLoop._gen !== gen) return;  // 已被新一代循环取代
    try { ballTick(); } catch (e) {}
    if (startBallLoop._gen !== gen) return;
    startBallLoop._t = setTimeout(loop, phys.dragging ? DRAG_TICK : TICK);
  };
  // 延迟启动循环：避开窗口创建/页面加载期的 frame 竞态窗口（否则会刷屏 Render frame disposed）
  startBallLoop._t = setTimeout(loop, 350);
  // 养成计时：每 5 秒累计在线时长
  if (!startBallLoop._growth) {
    petGrowth.lastTick = Date.now();
    startBallLoop._growth = setInterval(growthTick, 5000);
  }
}
function throwBall(vx, vy) {
  phys.vx = Math.max(-2200, Math.min(2200, vx));
  phys.vy = Math.max(-2200, Math.min(2200, vy));
  phys.mode = 'throw';
}
function toggleFollow() {
  phys.follow = !phys.follow; saveSettings_follow(phys.follow);
  if (phys.follow) phys.mode = 'follow';
  else if (phys.mode === 'follow') phys.mode = 'idle';
  refreshTray();
  return phys.follow;
}
function saveSettings_follow(v) {
  try {
    const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf-8'));
    s.followMouse = v; fs.writeFileSync(SETTINGS, JSON.stringify(s));
  } catch (e) {}
}

// ---------------- 主题切换 ----------------
function setPetMode(mode) {
  if (petMode === mode) return;
  petMode = mode; saveSettings();
  // 重建助手窗口
  if (ballWindow && !ballWindow.isDestroyed()) { phys.ready = false; ballWindow.destroy(); ballWindow = null; }
  showBall(true);
  refreshTray();
}
function setPetTheme(name) {
  petTheme = name; saveSettings();
  refreshTray();
  if (ballWindow && !ballWindow.isDestroyed()) {
    ballWindow.webContents.send('pet-theme-changed', name);
  }
}
function setUiTheme(name) {
  uiTheme = name; saveSettings();
  refreshTray();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ui-theme-changed', name);
  }
}

// ---------------- 托盘 ----------------
// 托盘右键：只保留高频操作；眼动/跟随速度/切换模式/互动养成等低频项已移到
// 「设置 → 助手外观与行为」与「桌面助手」页，避免菜单臃肿（原 40+ 项含 200 角色子菜单）
function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '打开 GeekHub', click: showMainWindow },
    ...(_hasUpdate ? [
      { label: '🆕 有新版本可用 · 点击更新', click: () => {
        showMainWindow();
        try { if (mainWindow) mainWindow.webContents.send('goto-update'); } catch (e) {}
      } },
      { type: 'separator' }
    ] : []),
    { label: '⬆️ 一键更新（检查·下载·重启）', click: () => oneClickUpdate() },
    { label: '🤖 跟助手说句话…', click: () => openAiWindow() },
    { label: '📋 待办事项', click: () => openTodoWindow() },
    { label: '📌 悬浮清单', click: () => openFloatPlanWindow() },
    { type: 'separator' },
    { label: '🗂 显示/隐藏桌面抽屉', click: () => showDrawer() },
    { label: '✏️ 屏幕标注（Alt+Z）', click: () => { try { toggleAnnotate(); } catch (e) {} } },
    { label: '隐藏到悬浮球', click: () => { if (mainWindow) mainWindow.hide(); showBall(); } },
    {
      label: '跟随鼠标', type: 'checkbox', checked: phys.follow,
      click: (item) => {
        phys.follow = item.checked;
        saveSettings_follow(phys.follow);
        phys.mode = phys.follow ? 'follow' : 'idle';
        if (ballWindow && !ballWindow.isDestroyed()) {
          ballWindow.webContents.send('ball-fx', phys.follow ? 'happy' : 'idle');
        }
      }
    },
    { type: 'separator' },
    { label: '🎭 选择助手…', click: openPicker },
    {
      label: '📐 助手大小',
      submenu: [
        { label: '小' + (live2dSize === 'small' ? '  ✓' : ''), click: () => setLive2dSize('small') },
        { label: '中' + (live2dSize === 'medium' ? '  ✓' : ''), click: () => setLive2dSize('medium') },
        { label: '大' + (live2dSize === 'large' ? '  ✓' : ''), click: () => setLive2dSize('large') },
        { label: '特大' + (live2dSize === 'xlarge' ? '  ✓' : ''), click: () => setLive2dSize('xlarge') }
      ]
    },
    {
      label: '🎨 界面主题',
      submenu: [
        { label: '深色' + (uiTheme === 'dark' ? '  ✓' : ''), click: () => setUiTheme('dark') },
        { label: '浅色' + (uiTheme === 'light' ? '  ✓' : ''), click: () => setUiTheme('light') }
      ]
    },
    { label: '⚙️ 助手设置…', click: () => { showMainWindow(); if (mainWindow) mainWindow.webContents.send('goto-page', 'settings'); } },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } }
  ]);
}
function refreshTray() { if (tray) tray.setContextMenu(buildTrayMenu()); }
function createTray() {
  const iconPath = path.join(PETS_DIR, petTheme, '00.png');
  const icon = nativeImage.createFromPath(fs.existsSync(iconPath) ? iconPath : path.join(PET_DIR, 'idle.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('GeekHub · 工具聚合平台\n左键显示主窗口  右键菜单');
  tray.setContextMenu(buildTrayMenu());
  // 每次右键重新构建菜单：模型/装扮等可能刚从市场下载，静态菜单会空白/过期
  tray.on('right-click', () => {
    try { tray.popUpContextMenu(buildTrayMenu()); } catch (e) {}
  });
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
}

// ---------------- 生命周期 ----------------
// 单实例：重复启动时把已有窗口调出来，而不是"没反应"
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  if (process.env.GEEKHUB_PICKER === '1') { app.whenReady().then(() => setTimeout(openPicker, 3000)); }
  app.whenReady().then(() => {
    // 全局禁用默认菜单栏（File/Edit/View/Window/Help）——所有窗口都不显示，界面更干净
    // 右键菜单 / 托盘菜单用 Menu.buildFromTemplate().popup()，不受影响
    Menu.setApplicationMenu(null);
    loadSettings();
    // 【关键】ai 实例在模块顶层创建，早于 loadSettings，构造时读到的是空历史。
    // 这里把磁盘数据重新灌进实例，否则重启后内存历史永远为空、看不到对话。
    try { const rr = ai.restoreFromDisk && ai.restoreFromDisk(); console.log('[GeekHub] 恢复会话:', JSON.stringify(rr)); } catch (e) { console.error('[GeekHub] 恢复会话失败', e); }
    issuesLoad();            // 加载故障速查本
    cleanupOutfitsLegacy();  // 清理历史遗留：服装家族大小写重复别名 + 乱码自定义名
    startAutoUpdateCheck();  // 定期自动检查更新（可在设置页关闭）
    migrateDrawerStore();    // 旧版桌面 .GeekHub抽屉 迁到新存储目录
    createTray();
    registerGlobalShortcut();
    startSysMonitor();
    startWorkLoop();
    loadClipboardHistory();       // 剪贴板历史从独立本地文件读取
    startClipboardWatch();
    createMainWindow();
    showBall(true);          // 助手出现在右下角
    // 不再默认开启桌面抽屉（按用户要求关闭）
    if (mainWindow) mainWindow.show();  // 主窗口直接弹出，让用户看到程序启动了
  });
}
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch (e) {} });
app.on('activate', () => { if (!quitting) showMainWindow(); });
app.on('window-all-closed', (e) => { if (!quitting) e.preventDefault(); });
app.on('before-quit', () => { quitting = true; });

// ---------------- IPC ----------------
// 定时切换启动
restartSwitchTimer();

let _catMetaCache = null;   // 线上分类元数据 { 分类名: {icon,name,description} }
async function categoryMetaMap() {
  if (_catMetaCache) return _catMetaCache;
  try {
    let j = null;
    for (const u of [TOOL_REPO_CDN + 'catalog.json', TOOL_REPO_RAW + 'catalog.json', TOOL_REPO_API + 'catalog.json']) {
      try {
        const buf = await httpsGet(u, 30000);
        let txt = buf.toString('utf-8');
        if (u.startsWith(TOOL_REPO_API)) { const o = JSON.parse(txt); if (o.content) txt = Buffer.from(o.content.replace(/\s/g, ''), 'base64').toString('utf-8'); }
        j = JSON.parse(txt); if (j && j.catalog) break;
      } catch (e) {}
    }
    if (!j || !Array.isArray(j.catalog)) throw new Error('无 catalog');
    _catMetaCache = {};
    for (const c of j.catalog) _catMetaCache[c.category] = c;
  } catch (e) { _catMetaCache = {}; }
  return _catMetaCache;
}
ipcMain.handle('scan', async () => {
  const r = scanTools(getToolsDir());
  // 检查已安装工具是否有新版本：对比本地 tool.md 的 version 与远端 catalog 的 version
  // 必须强制拉最新 catalog——否则 30 分钟内存缓存会让「刷新按钮」检测不到刚发布的版本
  try {
    const remote = await toolCatalog(true);
    const rv = new Map();
    for (const c of remote.catalog || []) for (const t of c.tools || []) rv.set(c.category + '/' + t.dir, t.version || '1.0.0');
    const verNum = v => String(v || '0').split('.').map(x => parseInt(x, 10) || 0);
    for (const c of r.categories || []) for (const t of c.tools || []) {
      const remoteV = rv.get(t.id);
      t.remoteVersion = remoteV || '';
      t.updateAvailable = false;
      if (!remoteV || !t.version) continue;
      const a = verNum(t.version), b = verNum(remoteV);
      for (let i = 0; i < 3; i++) {
        if (b[i] > a[i]) { t.updateAvailable = true; break; }
        if (b[i] < a[i]) break;
      }
    }
  } catch (e) {}
  // 分类图标兜底：本地缺 category.md（如从工具市场装/卸载后）时用线上 catalog 补全
  const meta = await categoryMetaMap();
  for (const c of r.categories || []) {
    if (!meta[c.id]) continue;
    if (c.icon === '📦' || !c.icon) c.icon = meta[c.id].icon || c.icon;
    if (!c.name || c.name === c.id) c.name = meta[c.id].name || c.name;
    if (!c.description) c.description = meta[c.id].description || '';
  }
  return r;
});
let _toolCache = null;
function launchTool(tool) {
  if (!tool || !tool.exe) return { ok: false, error: '该工具没有可执行的 exe' };
  if (running.has(tool.id) && running.get(tool.id).exitCode === null) {
    return { ok: false, error: '该工具已在运行' };
  }
  try {
    const child = spawn(tool.exe, [], { cwd: tool.dir, detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', (e) => {
      running.delete(tool.id);
      if (e && (e.code === 'EACCES' || e.code === 'EPERM')) {
        shell.openPath(tool.exe).then((msg) => { if (msg) console.error('[launch] 提权启动失败:', msg); });
      } else { console.error('[launch] 启动失败:', e && e.message); }
    });
    child.on('exit', () => running.delete(tool.id));
    running.set(tool.id, child);
    return { ok: true, pid: child.pid };
  } catch (e) { return { ok: false, error: e.message }; }
}
ipcMain.handle('search-tools', (event, q) => {
  if (!_toolCache) _toolCache = scanTools(getToolsDir());
  const all = _toolCache.categories.flatMap(c => c.tools);
  if (!q || !q.trim()) return all.slice(0, 40);
  const kw = q.trim().toLowerCase();
  return all.filter(t => [t.name, t.description, t.category, ...(t.tags || [])]
    .join(' ').toLowerCase().includes(kw)).slice(0, 40);
});
ipcMain.handle('launch-by-id', (event, id) => {
  if (!_toolCache) _toolCache = scanTools(getToolsDir());
  const tool = _toolCache.categories.flatMap(c => c.tools).find(t => t.id === id);
  if (!tool) return { ok: false, error: '找不到工具' };
  return launchTool(tool);
});
ipcMain.on('hide-search', () => { if (searchWindow && !searchWindow.isDestroyed()) searchWindow.hide(); });
ipcMain.handle('launch', (event, tool) => launchTool(tool));
// 卸载本地工具：删除 tools/<分类>/<工具>/ 整个目录（带路径校验，只允许删 tools 根内的目录）
ipcMain.handle('tool-uninstall', (event, id) => {
  try {
    if (!_toolCache) _toolCache = scanTools(getToolsDir());
    const tool = _toolCache.categories.flatMap(c => c.tools).find(t => t.id === id);
    if (!tool || !tool.dir) return { ok: false, error: '找不到工具' };
    const root = path.resolve(getToolsDir());
    const dir = path.resolve(tool.dir);
    if (dir === root || !dir.toLowerCase().startsWith(root.toLowerCase() + path.sep)) {
      return { ok: false, error: '路径异常，已阻止删除' };
    }
    fs.rmSync(dir, { recursive: true, force: true });
    _toolCache = null;   // 强制下次重新扫描
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tools-changed'); } catch (e) {}
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('open-folder', (event, dir) => { shell.openPath(dir); return { ok: true }; });

ipcMain.on('window-min', () => {
  if (mainWindow) mainWindow.minimize();
  if (ballWindow && !ballWindow.isDestroyed() && !ballWindow.isVisible()) showBall();
});
ipcMain.on('window-max', () => {
  if (!mainWindow) return;
  mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
});
ipcMain.on('window-hide-to-ball', () => { if (mainWindow) mainWindow.hide(); showBall(); });
ipcMain.on('window-close', () => { if (mainWindow) mainWindow.hide(); showBall(); });

// 悬浮球：拖动 / 打开 / 状态 / 右键
ipcMain.on('ball-drag', (event, dx, dy) => {
  if (!ballWindow || ballWindow.isDestroyed()) return;
  const [x, y] = ballWindow.getPosition();
  ballWindow.setPosition(x + dx, y + dy);
});
ipcMain.on('ball-click', showMainWindow);
ipcMain.on('ball-state', (event, state) => {
  if (!ballWindow || ballWindow.isDestroyed()) return;
  ballWindow.webContents.send('set-pet', path.join(PET_DIR, state + '.png').replace(/\\/g, '/'));
});
ipcMain.on('ball-menu', () => {
  // 精简版右键：只保留高频操作，其余设置移到「设置 → 助手外观与行为」
  const m = Menu.buildFromTemplate([
    { label: '⬆️ 一键更新', click: () => oneClickUpdate() },
    { label: '🤖 跟助手说句话…', click: () => openAiWindow() },
    { label: '📋 待办事项', click: () => openTodoWindow() },
    { label: '📌 悬浮清单', click: () => openFloatPlanWindow() },
    { label: '打开 GeekHub', click: showMainWindow },
    { type: 'separator' },
    { label: '🗂 显示/隐藏桌面抽屉', click: () => showDrawer() },
    { label: (isFavorite(live2dModel) ? '♥ 取消喜欢' : '♡ 加入喜欢'), click: () => { toggleFavorite(live2dModel); } },
    { label: '♥ 喜欢的', submenu: favorites.length
        ? favorites.filter(n => !!findModelFile(n)).map(m => ({
            label: modelDisplayName(m) + (m === live2dModel ? '  ✓' : ''),
            click: () => setLive2dModel(m)
          }))
        : [{ label: '（还没有收藏，点上面「加入喜欢」）', enabled: false }] },
    { type: 'separator' },
    { label: '🎭 表情演示', click: () => {
        if (ballWindow && !ballWindow.isDestroyed()) ballWindow.webContents.send('ball-expression-demo');
      } },
    { label: '✏️ 屏幕标注（Alt+Z）', click: () => { try { toggleAnnotate(); } catch (e) {} } },
    { label: '⚙️ 助手设置…', click: () => { showMainWindow(); if (mainWindow) mainWindow.webContents.send('goto-page', 'settings'); } },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } }
  ]);
  m.popup({ window: ballWindow });
});

// 拖拽：渲染层只报按下（带球内偏移），主进程用全局光标驱动窗口
ipcMain.on('ball-drag-start', (event, gx, gy) => {
  phys.dragging = true;
  phys.grabDX = Number(gx) || dims().w / 2;
  phys.grabDY = Number(gy) || dims().h / 2;
  phys.dragHist = [];
});
// 释放：主进程用采样速度判定是否抛出
ipcMain.on('ball-release', () => {
  const hist = phys.dragHist;
  let vx = 0, vy = 0, dist = 0;
  if (hist.length >= 2) {
    const a = hist[0], b = hist[hist.length - 1];
    const dt = Math.max(0.016, (b.t - a.t) / 1000);
    vx = (b.x - a.x) / dt; vy = (b.y - a.y) / dt;
    dist = Math.hypot(b.x - a.x, b.y - a.y);
  }
  phys.dragging = false; phys.dragHist = [];
  if (dist > 8 && (Math.abs(vx) > 320 || Math.abs(vy) > 320)) {
    throwBall(vx, vy);        // 快甩 → 抛出
  } else if (phys.follow) {
    phys.mode = 'follow';
  } else {
    phys.mode = 'idle';
  }
});

// 助手主题：返回该主题下所有图片，idle 优先 00.png
ipcMain.handle('get-pet-theme', () => petTheme);
// ===== 收藏 / 分组 / 养成 / 模式 IPC =====
ipcMain.handle('live2d-models', () => live2dModels().map(n => ({ name: n, display: modelDisplayName(n) })));
ipcMain.handle('model-display-name', (event, n) => modelDisplayName(n));
ipcMain.on('group-close', () => { if (autoSwitchWindow) autoSwitchWindow.close(); });
// 通用染色换装：给当前模型自动生成多套配色衣服
function runDyeScript(model, schemes) {
  return new Promise(resolve => {
    const { execFile } = require('child_process');
    const script = path.join(__dirname, '..', 'dye_model.py');
    const candidates = [script, path.join(__dirname, 'dye_model.py')];
    const pyScript = candidates.find(p => fs.existsSync(p));
    if (!pyScript) return resolve({ ok:false, error:'找不到染色脚本' });
    // 方案 JSON 经 stdin 传入（UTF-8），规避 Windows 命令行参数编码问题；无方案时用脚本内置默认
    const hasSchemes = Array.isArray(schemes) && schemes.length > 0;
    const child = execFile('python', hasSchemes ? [pyScript, model, '-'] : [pyScript, model], { cwd: path.dirname(pyScript), maxBuffer: 10*1024*1024 }, (err, stdout, stderr) => {
      if (err) return resolve({ ok:false, error: (stderr || '').slice(0,200) || err.message });
      try {
        const r = JSON.parse(stdout.slice(stdout.indexOf('{')));
        resolve(r);
      } catch (e) { resolve({ ok:false, error:'解析结果失败' }); }
    });
    if (hasSchemes) { try { child.stdin.write(Buffer.from(JSON.stringify(schemes), 'utf-8')); child.stdin.end(); } catch (e) {} }
  });
}
// 名称有效性：剔除跨进程编码损坏的名字（含替换符/黑菱形等）
function saneName(s) {
  return typeof s === 'string' && s.length > 0 && !/[\uFFFD\u25C6]/.test(s) && !/\u0000/.test(s);
}
// 历史遗留清理：服装家族里大小写重复的别名（Windows 目录不区分大小写）+ 乱码自定义名
function cleanupOutfitsLegacy() {
  try {
    let changed = false;
    for (const k of Object.keys(OUTFIT_FAMILIES)) {
      const fam = OUTFIT_FAMILIES[k];
      const seen = new Set();
      const out = [];
      for (const a of fam) {
        const key = a.toLowerCase();
        if (seen.has(key)) { changed = true; continue; }
        seen.add(key); out.push(a);
      }
      if (out.length !== fam.length) OUTFIT_FAMILIES[k] = out;
    }
    for (const k of Object.keys(MODEL_NAMES)) {
      if (!saneName(MODEL_NAMES[k])) { delete MODEL_NAMES[k]; changed = true; }
    }
    if (changed) saveSettings();
  } catch (e) {}
}
ipcMain.handle('dye-variants', async (event, args) => {
  const model = (args && args.model) || live2dModel;
  const schemes = args && args.schemes ? args.schemes : null;
  const r = await runDyeScript(model, schemes);
  if (r.ok) {
    // 加入服装家族：大小写不敏感去重（Windows 目录名不区分大小写，避免同目录显示两张卡）
    const fam = OUTFIT_FAMILIES[model] || [model];
    const seen = new Set(fam.map(x => x.toLowerCase()));
    r.variants.forEach(v => {
      if (!seen.has(v.alias.toLowerCase())) { fam.push(v.alias); seen.add(v.alias.toLowerCase()); }
      if (saneName(v.name)) MODEL_NAMES[v.alias] = v.name;
    });
    OUTFIT_FAMILIES[model] = fam;
    saveSettings();
  }
  return r;
});
// 自定义单套染色（用户指定色相）
ipcMain.handle('dye-custom', async (event, args) => {
  const { model, hue, sat, val, name } = args || {};
  const m = model || live2dModel;
  const schemes = [{ suffix: 'custom' + Date.now().toString().slice(-4), name: name || '自定义', hue: hue || 0.5, sat: sat || 0.6, val: val || 0.7 }];
  const r = await runDyeScript(m, schemes);
  if (r.ok) {
    const fam = OUTFIT_FAMILIES[m] || [m];
    const seen = new Set(fam.map(x => x.toLowerCase()));
    r.variants.forEach(v => {
      if (!seen.has(v.alias.toLowerCase())) { fam.push(v.alias); seen.add(v.alias.toLowerCase()); }
      if (saneName(v.name)) MODEL_NAMES[v.alias] = v.name;
    });
    OUTFIT_FAMILIES[m] = fam;
    saveSettings();
  }
  return r;
});
ipcMain.handle('outfit-list', () => availableOutfits(live2dModel));
ipcMain.handle('outfit-switch', (event, name) => switchOutfit(name));
ipcMain.handle('outfit-score', () => outfitScore());
ipcMain.handle('outfit-equip', (event, key) => equipItem(key));
ipcMain.handle('outfit-unequip', (event, slot) => unequipSlot(slot));
ipcMain.handle('equip-slots', () => EQUIP_SLOTS);
ipcMain.handle('bag-layout', () => bagLayout());
ipcMain.handle('bag-move', (event, from, to) => moveBagSlot(from, to));
// 统一台词入口：渲染层点助手/互动时请求，用主进程 112 条情境库
ipcMain.handle('get-line', (event, scene) => {
  const st = petState();
  if (scene === 'drag') return smartLine('drag', st);
  if (scene === 'hover') return hoverLine(st);
  return smartLine(scene, st);
});
ipcMain.handle('economy', () => ({ coins, inventory, work: { ...workState, remaining: workState.active ? Math.max(0, Math.ceil((workState.endsAt - Date.now())/1000)) : 0 } }));
ipcMain.handle('shop-items', () => Object.keys(ITEMS).map(k => ({ key:k, ...ITEMS[k] })));
ipcMain.handle('shop-buy', (event, key, n) => buyItem(key, n));
ipcMain.handle('bag-use', (event, key) => useItem(key));
ipcMain.handle('work-jobs', () => JOBS);
ipcMain.handle('work-start', (event, key) => startWork(key));
ipcMain.handle('work-status', () => ({ ...workState, remaining: workState.active ? Math.max(0, Math.ceil((workState.endsAt - Date.now())/1000)) : 0 }));
ipcMain.handle('daily-state', () => {
  const key = todayReward(), it = ITEMS[key];
  return {
    checked: dailyData.lastCheckin === todayStr(), streak: dailyData.streak || 0, tasks: taskList(),
    todayGift: { key, name:it.name, icon:it.icon },
    nextCoinIn: dailyData.streak ? (5 - dailyData.streak % 5) : 5
  };
});
ipcMain.handle('daily-checkin', () => checkin());
ipcMain.handle('daily-claim', (event, key) => claimTask(key));
ipcMain.handle('market-sources', () => MODEL_SOURCES.map(s => ({ key: s.key, name: s.name })));
ipcMain.handle('market-list', async (event, src) => {
  if (_marketCache.key === src && Date.now() - _marketCache.ts < 3600000) return _marketCache.items;
  const r = await marketList(src);
  if (Array.isArray(r)) { _marketCache = { key: src, items: r, ts: Date.now() }; }
  return r;
});
// 本地已有模型（带来源分类、收藏/当前状态）
ipcMain.handle('local-models', () => {
  const all = live2dModels();
  const thumbDir = path.join(RES, 'assets', 'live2d', '.thumbs');
  return all.map(n => {
    let source = '官方/其他';
    if (n.startsWith('azur_')) source = '碧蓝航线';
    else if (n.startsWith('noah_')) source = '诺亚幻想';
    else if (n.startsWith('food_')) source = '食物语';
    else if (['Mao','Haru','Hiyori','hiyori','Rice','Wanko','Mark'].includes(n)) source = 'Live2D 官方';
    return {
      name: n, display: modelDisplayName(n), source,
      current: n === live2dModel, favorite: favorites.includes(n),
      thumb: fs.existsSync(path.join(thumbDir, n + '.png')) ? path.join(thumbDir, n + '.png') : null,
      sizeMB: (() => { try {
        let total = 0; const d = path.join(RES, 'assets', 'live2d', n);
        const walk = dd => fs.readdirSync(dd, { withFileTypes:true }).forEach(e => {
          const p = path.join(dd, e.name);
          if (e.isDirectory()) walk(p); else if (fs.existsSync(p)) total += fs.statSync(p).size;
        });
        walk(d); return Math.round(total / 1048576);
      } catch(e) { return 0; } })()
    };
  });
});
ipcMain.handle('market-owned', () => live2dModels());
ipcMain.handle('market-set-current', (event, name) => { setLive2dModel(name); return { ok:true }; });
ipcMain.handle('market-download', async (event, args) => {
  try { return await downloadModel(args.source, args.name, args.alias); }
  catch (e) { return { error: e.message }; }
});

// ===== 工具市场：从 GitHub 在线浏览 / 安装工具 =====
const TOOL_REPO_API = 'https://api.github.com/repos/John-HB/geekhub-tools/contents/';
const TOOL_REPO_RAW = 'https://raw.githubusercontent.com/John-HB/geekhub-tools/main/';
const TOOL_REPO_CDN = 'https://cdn.jsdelivr.net/gh/John-HB/geekhub-tools@main/';
// 多通道下载：raw → CDN → GitHub API(base64)，任一成功即可（raw 在国内常连不上）
async function toolDownload(pathInRepo, meta) {
  const enc = encodeURI(pathInRepo);
  for (const u of [TOOL_REPO_RAW + enc, TOOL_REPO_CDN + enc]) {
    try { return await httpsGet(u, 60000); } catch (e) {}
  }
  // 兜底：GitHub contents API（小文件直接返回 content，大文件走 blob sha）
  try {
    const j = JSON.parse((await httpsGet(TOOL_REPO_API + enc, 30000)).toString('utf-8'));
    if (j.content) return Buffer.from(j.content.replace(/\s/g, ''), 'base64');
    if (j.sha) {
      const b = JSON.parse((await httpsGet('https://api.github.com/repos/John-HB/geekhub-tools/git/blobs/' + j.sha, 180000)).toString('utf-8'));
      if (b.content) return Buffer.from(b.content.replace(/\s/g, ''), 'base64');
    }
  } catch (e) {}
  throw new Error('下载失败（raw/CDN/API 均不可用）');
}
let _toolCatalog = null, _toolCatalogTs = 0;
function toolLocalRoot() {
  // 开发模式写到源码 tools/；打包模式写到 exe 同级 resources/tools/
  return app.isPackaged ? path.join(process.resourcesPath, 'tools') : path.join(__dirname, 'tools');
}
// 多通道取仓库文件内容（清单/说明等小文件）：API → CDN → raw。
// 之前只走 API：API 匿名限流（每 IP 每小时 60 次）或被代理拦截时直接 403，工具市场整体瘫痪。
async function toolFile(pathInRepo) {
  const enc = encodeURI(pathInRepo);
  const errs = [];
  // 1) GitHub contents API：内容永远最新（小文件直接 base64，大文件走 blob sha）
  try {
    const j = JSON.parse((await httpsGet(TOOL_REPO_API + enc, 30000)).toString('utf-8'));
    if (j.content) return Buffer.from(j.content.replace(/\s/g, ''), 'base64');
    if (j.sha) {
      const b = JSON.parse((await httpsGet('https://api.github.com/repos/John-HB/geekhub-tools/git/blobs/' + j.sha, 180000)).toString('utf-8'));
      if (b.content) return Buffer.from(b.content.replace(/\s/g, ''), 'base64');
    }
    errs.push('API:' + (j.message || '空'));
  } catch (e) { errs.push('API:' + e.message); }
  // 2) github.com/raw 重定向（实时无缓存，且可能绕过对 raw.githubusercontent / api 的代理拦截）
  try { return await httpsGet('https://github.com/John-HB/geekhub-tools/raw/refs/heads/main/' + enc, 60000); } catch (e) { errs.push('gh-raw:' + e.message); }
  // 3) raw.githubusercontent（实时无缓存）
  try { return await httpsGet(TOOL_REPO_RAW + enc, 30000); } catch (e) { errs.push('raw:' + e.message); }
  // 4) jsdelivr CDN（最后才用：对分支内容有最长 12 小时缓存，可能拿到旧清单）
  try { return await httpsGet(TOOL_REPO_CDN + enc, 60000); } catch (e) { errs.push('CDN:' + e.message); }
  throw new Error('GitHub 各通道均失败（API 可能限流：每 IP 每小时 60 次）[' + errs.join(' | ') + ']');
}
async function toolCatalog(forceRefresh) {
  // forceRefresh= true 时跳过内存缓存，强制拉远端——用于「扫描已安装工具更新」，
  // 否则用户点刷新按钮时拿到的是 30 分钟内的旧 catalog，检测不到刚发布的新版本
  if (!forceRefresh && _toolCatalog && Date.now() - _toolCatalogTs < 1800000) return _toolCatalog;
  const cachePath = path.join(app.getPath('userData'), 'tool-catalog-cache.json');
  try {
    const buf = await toolFile('catalog.json');
    const j = JSON.parse(buf.toString('utf-8'));
    if (!j || !Array.isArray(j.catalog)) throw new Error('工具清单格式异常');
    _toolCatalog = j; _toolCatalogTs = Date.now();
    try { fs.writeFileSync(cachePath, buf); } catch (e) {}   // 存磁盘，断网/限流时兜底
    return j;
  } catch (e) {
    // 全通道失败：用上次成功下载的清单缓存，保证市场还能打开
    try {
      if (fs.existsSync(cachePath)) {
        const j = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
        if (j && Array.isArray(j.catalog)) { _toolCatalog = j; _toolCatalogTs = Date.now(); return j; }
      }
    } catch (e2) {}
    throw e;
  }
}
ipcMain.handle('toolmarket-list', async (event, force) => {
  try {
    if (force) { _toolCatalog = null; _toolCatalogTs = 0; _pkgCache.clear(); }
    const cat = await toolCatalog();
    const root = toolLocalRoot();
    const installed = new Set();
    try {
      for (const c of cat.catalog) for (const t of c.tools) {
        if (fs.existsSync(path.join(root, c.category, t.dir))) installed.add(c.category + '/' + t.dir);
      }
    } catch (e) {}
    return { total: cat.total_tools, categories: cat.categories, catalog: cat.catalog, groups: cat.groups || [], installed: [...installed] };
  } catch (e) { return { error: e.message }; }
});
ipcMain.handle('toolmarket-preview', async (event, args) => {
  try {
    const { category, dir } = args || {};
    const buf = await toolFile('tools/' + category + '/' + dir + '/tool.md');
    return { md: buf.toString('utf-8') };
  } catch (e) { return { error: e.message }; }
});
// 分类 zip 下载+解压（jsDelivr 屏蔽 exe 单文件，zip 不受限；zip 内路径 = <分类>/<工具>/<文件>）
const _pkgCache = new Map();   // category -> 临时 zip 路径（复用避免重复下载）
function unzipWithPowerShell(zipPath, destDir, task) {
  return new Promise((resolve) => {
    if (task && task.cancelled) return resolve('CANCELLED');
    const ps = `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`;
    const { execFile } = require('child_process');
    const proc = execFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 300000 }, (err) =>
      resolve(task && task.cancelled ? 'CANCELLED' : (err ? err.message : null)));
    if (task) {
      task._proc = proc;
      task._killProc = () => { try { proc.kill(); } catch (e) {} };
    }
  });
}
async function ensureCategoryPackage(category, onProgress, forceRefresh, task) {
  if (forceRefresh) { _pkgCache.delete(category); _toolCatalog = null; _toolCatalogTs = 0; }
  if (_pkgCache.has(category)) {
    const p = _pkgCache.get(category);
    if (fs.existsSync(p)) return p;
    _pkgCache.delete(category);
  }
  const cat = await toolCatalog();
  const meta = (cat.catalog || []).find(c => c.category === category);
  const pkgPath = (meta && meta.package) || ('packages/' + category + '.zip');
  const enc = encodeURI(pkgPath);
  let buf = null;
  // 优先 GitHub API 直连（拿 blob sha → 内容永远最新，不受 CDN 缓存影响）
  // 之前先走 jsdelivr CDN，导致更新工具时拿到的还是缓存里的旧 zip。
  try {
    const j = JSON.parse((await httpsGet(TOOL_REPO_API + enc, 60000, task)).toString('utf-8'));
    if (j.content) buf = Buffer.from(j.content.replace(/\s/g, ''), 'base64');
    else if (j.sha) {
      const b = JSON.parse((await httpsGet('https://api.github.com/repos/John-HB/geekhub-tools/git/blobs/' + j.sha, 300000, task)).toString('utf-8'));
      if (b.content) buf = Buffer.from(b.content.replace(/\s/g, ''), 'base64');
    }
  } catch (e) { if (task && task.cancelled) throw new Error('CANCELLED'); }
  // 回退：github.com/raw（实时）→ Raw → CDN（缓存最久，最后才用）
  if (!buf) {
    for (const u of ['https://github.com/John-HB/geekhub-tools/raw/refs/heads/main/' + enc, TOOL_REPO_RAW + enc, 'https://cdn.jsdelivr.net/gh/John-HB/geekhub-tools@main/' + enc]) {
      if (task && task.cancelled) throw new Error('CANCELLED');
      try { buf = await httpsGet(u, 600000, task); if (buf && buf.length > 0) break; } catch (e) { if (task && task.cancelled) throw new Error('CANCELLED'); }
    }
  }
  if (task && task.cancelled) throw new Error('CANCELLED');
  if (!buf) throw new Error('分类包下载失败: ' + category);
  const tmp = path.join(os.tmpdir(), 'geekhub-pkg-' + Buffer.from(category).toString('hex').slice(0, 40) + '.zip');
  fs.writeFileSync(tmp, buf);
  _pkgCache.set(category, tmp);
  if (onProgress) onProgress();
  return tmp;
}
// 正在进行的安装任务：key = category/dir，value = 取消上下文
const _installTasks = new Map();
function cancelInstallTask(key) {
  const task = _installTasks.get(key);
  if (!task) return false;
  task.cancelled = true;
  try { if (task._onCancel) task._onCancel(); } catch (e) {}
  try { if (task._killProc) task._killProc(); } catch (e) {}
  return true;
}
function clearInstallTask(key) {
  const task = _installTasks.get(key);
  if (task) { try { if (task._onCancel) task._onCancel(); } catch (e) {} }
  _installTasks.delete(key);
}
// 取消安装：前端"取消安装"按钮调用
ipcMain.handle('toolmarket-cancel', async (event, args) => {
  const { category, dir } = args || {};
  const ok = cancelInstallTask(category + '/' + dir);
  return { ok };
});

ipcMain.handle('toolmarket-install', async (event, args) => {
  const { category, dir, exe, force } = args || {};
  const taskKey = category + '/' + dir;
  let task = null, extractTo = null;
  try {
    if (!category || !dir) return { error: '参数不全' };
    // 同一工具重复点安装：先取消旧的
    if (_installTasks.has(taskKey)) cancelInstallTask(taskKey);
    task = { cancelled: false, _req: null, _proc: null, _onCancel: null, _killProc: null };
    _installTasks.set(taskKey, task);
    const chk = () => { if (task.cancelled) throw new Error('CANCELLED'); };

    // 分类 zip 通道：下载→解压到临时→提取该工具目录
    const pkg = await ensureCategoryPackage(category, null, !!force, task);
    chk();
    extractTo = path.join(os.tmpdir(), 'geekhub-pkg-x-' + Buffer.from(taskKey).toString('hex').slice(0, 40));
    fs.rmSync(extractTo, { recursive: true, force: true });
    fs.mkdirSync(extractTo, { recursive: true });
    const err = await unzipWithPowerShell(pkg, extractTo, task);
    chk();
    const src = path.join(extractTo, category, dir);
    if (err || !fs.existsSync(src)) {
      // zip 通道失败 → 回退旧逐文件模式
      const api = TOOL_REPO_API + encodeURI('tools/' + category + '/' + dir);
      const buf = await httpsGet(api, 30000, task);
      chk();
      const files = JSON.parse(buf.toString('utf-8'));
      if (!Array.isArray(files)) throw new Error('无法读取工具文件列表');
      const dst = path.join(toolLocalRoot(), category, dir);
      killToolProcesses(dst);   // 覆盖前先结束正在运行的工具
      fs.mkdirSync(dst, { recursive: true });
      let n = 0;
      for (const f of files) {
        chk();
        if (f.type !== 'file' || f.name === 'logs' || f.size > 200 * 1024 * 1024) continue;
        const data = await toolDownload('tools/' + category + '/' + dir + '/' + f.name, f);
        chk();
        fs.writeFileSync(path.join(dst, f.name), data);
        n++;
      }
      try { fs.rmSync(extractTo, { recursive: true, force: true }); } catch (e) {}
      clearInstallTask(taskKey);
      try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tools-changed'); } catch (e) {}
      return { ok: true, files: n, path: dst };
    }
    // zip 内 = <分类>/<工具>/... → 拷贝到 tools 根
    chk();
    const dst = path.join(toolLocalRoot(), category, dir);
    killToolProcesses(dst);   // 覆盖前先结束正在运行的工具，避免 EPERM
    chk();
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
    chk();
    try { fs.rmSync(extractTo, { recursive: true, force: true }); } catch (e) {}
    clearInstallTask(taskKey);
    const n = (() => { let c = 0; const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => { if (e.isDirectory()) walk(path.join(d, e.name)); else c++; }); walk(dst); return c; })();
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tools-changed'); } catch (e) {}
    return { ok: true, files: n, path: dst };
  } catch (e) {
    clearInstallTask(taskKey);
    if (extractTo) { try { fs.rmSync(extractTo, { recursive: true, force: true }); } catch (e2) {} }
    if (e.message === 'CANCELLED') return { cancelled: true };
    return { error: e.message };
  }
});
// 结束工具目录下所有正在运行的 exe 进程（否则 Windows 锁文件，删除/覆盖会 EPERM）
function killToolProcesses(toolDir) {
  try {
    const exes = [];
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith('.exe')) exes.push(e.name);
    });
    if (fs.existsSync(toolDir)) walk(toolDir);
    const { execFileSync } = require('child_process');
    for (const exe of exes) {
      try { execFileSync('taskkill', ['/F', '/IM', exe], { stdio: 'ignore', timeout: 5000 }); } catch (e) {}
    }
    if (exes.length) { try { execFileSync('ping', ['-n', '1', '127.0.0.1'], { stdio: 'ignore' }); } catch (e) {} }
  } catch (e) {}
}
ipcMain.handle('toolmarket-uninstall', async (event, args) => {
  try {
    const { category, dir } = args || {};
    const dst = path.join(toolLocalRoot(), category, dir);
    killToolProcesses(dst);
    if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tools-changed'); } catch (e) {}
    return { ok: true };
  } catch (e) { return { error: e.message }; }
});
// ===== 代码热更新：从公开源码仓库拉最新 src/ 代码，重启后生效 =====
function srcRoot() {
  // 打包模式：resources/app/src（仓库里的 src/ 对应这里，去掉远端路径的 src/ 前缀后写入）
  // 开发模式：__dirname（就是 src/ 本身）
  return app.isPackaged ? RES.replace(/[\\/]renderer$/, '') : __dirname;
}
// 工具目录根：仓库 tools/ 对应这里（打包在 resources/tools，开发在项目 tools/）
function toolsRoot() {
  try {
    // 与 scanner.getToolsDir 保持一致：优先用实际存在的目录
    const d = getToolsDir();
    if (d) return d;
  } catch (e) {}
  return app.isPackaged ? path.join(process.resourcesPath, 'tools') : path.join(__dirname, '..', 'tools');
}
// 远端仓库路径 -> 本地绝对路径（src/ 和 tools/ 两个前缀分别落到不同根目录）
function localPathFor(remotePath) {
  const s = String(remotePath || '').replace(/\\/g, '/');
  if (s.startsWith('src/')) return path.join(srcRoot(), s.slice(4).replace(/\//g, path.sep));
  if (s.startsWith('tools/')) return path.join(toolsRoot(), s.slice(6).replace(/\//g, path.sep));
  return null;
}
// 增量对比：本地文件按 git blob sha1 算法（纯字节）求指纹，与远端 tree 的 sha 比对
// 热更新写入的文件与远端字节完全一致 → 后续 check/apply 自动跳过，实现"只更新变化的文件"
function gitBlobSha(buf) {
  return crypto.createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex');
}
function diffRemoteFiles(files) {
  // 比对时忽略 CRLF/LF 差异：Windows 上写入的文件会被转成 CRLF，若按字节比对
  // 会导致"每次都提示有更新、下载后仍不一致"的死循环。
  // 但二进制（exe/dll/图片等）绝不能做文本归一化，否则指纹永远对不上，会陷入反复下载
  const norm = b => Buffer.from(b.toString('utf-8').replace(/\r\n/g, '\n'));
  const isBinary = p => /\.(exe|dll|png|jpe?g|ico|gif|bmp|zip|woff2?|ttf|mp3|wav|moc3)$/i.test(p);
  return files.filter(t => {
    try {
      const local = localPathFor(t.path);
      if (!local) return false;                                // 不认识的路径不参与
      if (!fs.existsSync(local)) return true;                  // 本地缺失 → 需下载
      const buf = fs.readFileSync(local);
      return gitBlobSha(isBinary(t.path) ? buf : norm(buf)) !== t.sha;
    } catch (e) { return true; }
  });
}
// 版本号检查：多源并发读取，取最高版本（防止某个 CDN 缓存旧版本误导用户）
// 关键教训：raw.githubusercontent.com 即使带时间戳也可能缓存旧版（实测读到 1.1.28 而实际已 1.1.33），
// 且原逻辑「第一个成功就 return」会被缓存旧版骗到。改为收集所有来源后取最大的版本号。
async function remoteVersionGet() {
  const ts = Date.now();
  const rawV = `https://raw.githubusercontent.com/${HUB_OWNER}/${HUB_REPO}/${HUB_BRANCH}/version.json`;
  const rawMain = `https://raw.githubusercontent.com/${HUB_OWNER}/${HUB_REPO}/main/version.json`;
  const sources = [
    `https://api.github.com/repos/${HUB_OWNER}/${HUB_REPO}/contents/version.json?ref=${HUB_BRANCH}&t=${ts}`,
    `https://github.com/${HUB_OWNER}/${HUB_REPO}/raw/refs/heads/${HUB_BRANCH}/version.json?x=${ts}`,
    `https://gh-proxy.com/` + rawV,
    rawV + '?t=' + ts,
    rawMain + '?t=' + ts,
    `https://cdn.jsdelivr.net/gh/${HUB_OWNER}/${HUB_REPO}@master/version.json?x=` + Math.random(),
    `https://cdn.jsdelivr.net/gh/${HUB_OWNER}/${HUB_REPO}@main/version.json?x=` + Math.random()
  ];
  // 并发拉取，单个源失败不影响其他源
  const results = await Promise.all(sources.map(async (u) => {
    try {
      const txt = (await httpsGet(u, 15000)).toString('utf-8');
      let j;
      if (u.includes('api.github.com/contents')) {
        const meta = JSON.parse(txt);                       // API 返回 {content: base64}
        j = JSON.parse(Buffer.from(meta.content, 'base64').toString('utf-8'));
      } else {
        j = JSON.parse(txt);
      }
      return (j && j.version) ? String(j.version) : null;
    } catch (e) { return null; }
  }));
  // 取最高版本（语义化版本比较），任何一个源读到新版即可发现更新
  let best = null;
  for (const v of results) {
    if (!v) continue;
    if (!best || verCompare(v, best) > 0) best = v;
  }
  return best;
}
function verCompare(a, b) {
  const pa = String(a || '0').split('.').map(Number), pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
async function checkForUpdates() {
  // 全走 CDN @master 通道（实测不被缓存锁死，国内可达），不碰 api.github.com
  const latestV = await remoteVersionGet().catch(() => null);
  if (latestV) remoteVersion = latestV;   // 同步全局，避免别处用到陈旧的出厂值
  let localV = '';
  try { localV = (JSON.parse(fs.readFileSync(SETTINGS, 'utf-8')).lastVersion) || ''; } catch (e) {}
  if (!localV) {
    try { localV = JSON.parse(fs.readFileSync(path.join(path.dirname(RES), 'version.json'), 'utf-8')).version; } catch (e) {}
  }
  if (!localV) localV = APP_VERSION;
  const hasUpdate = !!(latestV && verCompare(latestV, localV) > 0);
  return { latest: latestV, current: localV, hasUpdate, changed: 0, total: 0,
           version: latestV || localV, currentVersion: localV };
}
let _updateDialogShown = false;   // 弹窗只弹一次，避免每小时打扰
function notifyUpdate(r) {
  try {
    if (!r || !r.hasUpdate) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-available', { latest: r.latest, changed: r.changed, total: r.total,
        version: r.version, currentVersion: r.currentVersion });
    }
    if (!_updateDialogShown) {
      _updateDialogShown = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: '发现新版本',
        message: `GeekHub v${r.version || remoteVersion} 可用`,
        detail: `当前版本 v${r.currentVersion || APP_VERSION}，${r.changed}/${r.total} 个文件有变化。\n只下载变化的文件（增量更新），已装工具和模型不受影响。\n\n可到「设置 → 软件更新」一键更新。`,
        buttons: ['稍后提醒', '现在更新', '查看更新日志'],
        defaultId: 1, cancelId: 0
      }).then(res => {
        if (res.response === 1 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('goto-update');
        } else if (res.response === 2) {
          openChangelog();
        }
      }).catch(() => {});
    }
  } catch (e) {}
}
ipcMain.handle('updater-check', async () => {
  // 绝对不让检查更新抛错到 UI：任何网络异常都返回安全结果（视为暂无更新）
  try {
    return await Promise.race([
      checkForUpdates(),
      new Promise(res => setTimeout(() => res({ latest: null, current: updateCommit || APP_BUILD,
        hasUpdate: false, changed: 0, total: 0 }), 45000))
    ]);
  } catch (e) {
    return { latest: null, current: updateCommit || APP_BUILD, hasUpdate: false,
             changed: 0, total: 0, checkError: String(e && e.message || e) };
  }
});
// 下载并应用更新的核心逻辑（updater-apply handler 与「一键更新」共用）
async function applyUpdateCore() {
  try {
    _hubTree = null;  // 强制刷新目录，避免用到 30 分钟内的旧缓存
    const tree = await hubTree();
    // 只更新代码文件：src/renderer/assets/ 是资源目录（远端有 600+ 个 live2d 模型文件、共几 GB），
    // 一旦被当成代码下载会把更新卡死；这些资源随安装包分发，不走热更新
    const files = tree.filter(t => {
      if (t.type !== 'blob') return false;
      if (t.path.startsWith('src/renderer/assets/')) return false;
      return t.path.startsWith('src/') || t.path.startsWith('tools/');
    });
    const todo = diffRemoteFiles(files);   // 增量：只下载本地缺失或内容不一致的文件
    if (!todo.length) {
      // 写回真实远端版本（不能用手全局 remoteVersion，它初始化为出厂值 1.0.1 且从不更新，
      // 写回它会导致"更新完又提示更新"的死循环）
      const v = await remoteVersionGet().catch(() => null);
      if (v) { lastVersion = v; remoteVersion = v; }
      saveSettings();
      return { ok: true, files: 0, skipped: files.length, failed: 0, needRestart: false };
    }
    let ok = 0, fail = 0;
    for (const t of todo) {
      const local = localPathFor(t.path);
      if (!local) continue;
      const buf = await hubFetchBlob(HUB_OWNER, HUB_REPO, HUB_BRANCH, t.path, t.sha);
      if (!buf) { fail++; continue; }
      fs.mkdirSync(path.dirname(local), { recursive: true });
      // 工具 exe 可能正在运行（文件被占用无法覆盖）：先尝试结束同名进程
      if (/\.exe$/i.test(t.path)) {
        try { execSync('taskkill /F /IM "' + path.basename(local) + '"', { stdio: 'ignore' }); } catch (e) {}
        await new Promise(r => setTimeout(r, 300));
      }
      let wrote = false;
      for (let attempt = 0; attempt < 2 && !wrote; attempt++) {
        try {
          if (fs.existsSync(local)) fs.unlinkSync(local);
          fs.writeFileSync(local, buf);
          wrote = true;
        } catch (e) {
          if (attempt === 0) await new Promise(r => setTimeout(r, 500));
        }
      }
      if (wrote) ok++; else fail++;
    }
    if (fail > 0) throw new Error(`更新不完整（成功 ${ok}/${todo.length}，失败 ${fail}），未写入版本标记；请检查网络后重试`);
    const v = await remoteVersionGet().catch(() => null);
    if (v) { lastVersion = v; remoteVersion = v; }
    saveSettings();
    return { ok: true, files: ok, skipped: files.length - todo.length, failed: fail, needRestart: true };
  } catch (e) { return { error: e.message }; }
}
ipcMain.handle('updater-apply', () => applyUpdateCore());
ipcMain.handle('updater-restart', () => { app.relaunch(); app.exit(0); });
// 自动检查开关
ipcMain.handle('updater-auto-get', () => autoUpdateCheck);
ipcMain.handle('updater-auto-set', (event, v) => { autoUpdateCheck = !!v; saveSettings(); return { ok: true }; });
// 定期自动检查：启动 1 分钟后首查，之后每 1 小时；有更新时弹窗+红角标+托盘标记（不自动下载）
let _hasUpdate = false;   // 是否有可用更新（供托盘菜单与渲染层读取）
let _updateInfo = null;
function startAutoUpdateCheck() {
  const run = async () => {
    if (!autoUpdateCheck) return;
    try {
      const r = await checkForUpdates();
      if (r && r.hasUpdate) {
        _hasUpdate = true;
        _updateInfo = r;
        refreshTray();
        notifyUpdate(r);
      } else if (r && !r.error) {
        _hasUpdate = false;
        _updateInfo = null;
        refreshTray();
      }
    } catch (e) {}
  };
  setTimeout(run, 60 * 1000);
  setInterval(run, 1 * 3600 * 1000);
}
ipcMain.handle('updater-state', () => ({ hasUpdate: _hasUpdate, info: _updateInfo }));

// ===== 一键更新：检查 → 下载 → 自动重启（托盘右键入口）=====
let _updating = false;
async function oneClickUpdate() {
  if (_updating) return;
  _updating = true;
  const done = (title, msg, icon) => {
    _updating = false;
    try { dialog.showMessageBoxSync({ type: icon || 'info', title, message: msg, buttons: ['知道了'] }); } catch (e) {}
  };
  try {
    // 1) 检查
    const r = await Promise.race([
      checkForUpdates(),
      new Promise(res => setTimeout(() => res({ hasUpdate: false, timedOut: true }), 45000))
    ]).catch(e => ({ hasUpdate: false, error: String(e && e.message || e) }));
    if (!r || r.timedOut || r.error) return done('检查更新失败', '网络似乎不太顺畅，没能检查到更新。请稍后再试。\n\n' + (r && r.error || ''), 'warning');
    if (!r.hasUpdate) return done('已是最新版本', '当前已经是最新版，无需更新。');
    // 2) 确认后下载
    const v = r.latest || r.current || '新版';
    const ans = dialog.showMessageBoxSync({
      type: 'info', title: '发现新版本',
      message: `发现新版本 ${v}，是否立即更新？`,
      detail: '更新会自动下载变化的文件（不碰你的对话、待办和已下载的模型），完成后软件自动重启。',
      buttons: ['立即更新', '稍后再说'], defaultId: 0, cancelId: 1
    });
    if (ans !== 0) { _updating = false; return; }
    // 3) 下载并应用（复用与 updater-apply 相同的下载核心）
    const res = await applyUpdateCore();
    if (!res.ok || res.error) return done('更新失败', (res.error || '未知原因') + '\n\n本次没有改动任何文件，可稍后重试。', 'warning');
    _hasUpdate = false; refreshTray();
    // 4) 自动重启
    try { app.relaunch(); } catch (e) {}
    setTimeout(() => { _updating = false; app.exit(0); }, 300);
  } catch (e) {
    _updating = false;
    done('更新出错', String(e && e.message || e), 'warning');
  }
}

// ===== 屏幕标注（教鞭模式）：全屏透明画板，Alt+Z 开关，可勾画写字圈点并保存 =====
let annotateWin = null;
function toggleAnnotate() {
  if (annotateWin && !annotateWin.isDestroyed()) { annotateWin.close(); return; }
  const disp = screen.getPrimaryDisplay();
  annotateWin = new BrowserWindow({
    x: disp.bounds.x, y: disp.bounds.y,
    width: disp.bounds.width, height: disp.bounds.height,
    frame: false, transparent: true, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
    enableLargerThanScreen: true,
    webPreferences: { preload: path.join(__dirname, 'annotate-preload.js'), contextIsolation: true }
  });
  annotateWin.setAlwaysOnTop(true, 'screen-saver');
  annotateWin.setMenu(null);
  annotateWin.loadFile(path.join(RES, 'annotate.html'));
  annotateWin.on('closed', () => {
    annotateWin = null;
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('toast', '已退出屏幕标注'); } catch (e) {}
  });
  // 显示后在窗口内提示操作方式（由渲染层 toast）
}
ipcMain.handle('annotate-close', () => { if (annotateWin) annotateWin.close(); return { ok: true }; });
// 鼠标穿透切换：true = 把鼠标还给桌面（画板仍显示），false = 恢复画板交互
ipcMain.handle('annotate-passthrough', (event, on) => {
  if (annotateWin && !annotateWin.isDestroyed()) annotateWin.setIgnoreMouseEvents(!!on, { forward: true });
  return { ok: true };
});
// 穿透模式下：鼠标移到工具条上时临时恢复窗口鼠标事件（让用户仍能点按钮切回/退出）
ipcMain.handle('annotate-hover', (event, on) => {
  if (annotateWin && !annotateWin.isDestroyed()) annotateWin.setIgnoreMouseEvents(!!on, { forward: true });
  return { ok: true };
});
// 保存：desktopCapturer 截当前屏幕（含标注内容）→ 桌面/GeekHub标注/标注_时间.png
ipcMain.handle('annotate-save', async () => {
  try {
    const disp = screen.getPrimaryDisplay();
    const cap = { types: ['screen'], thumbnailSize: {
      width: Math.round(disp.bounds.width * disp.scaleFactor),
      height: Math.round(disp.bounds.height * disp.scaleFactor)
    } };
    const sources = await desktopCapturer.getSources(cap);
    if (!sources.length) throw new Error('屏幕捕获失败');
    const dir = path.join(app.getPath('desktop'), 'GeekHub标注');
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date();
    const pad = n => String(n).padStart(2, '0');
    const file = path.join(dir, `标注_${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}_${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}.png`);
    fs.writeFileSync(file, sources[0].thumbnail.toPNG());
    return { ok: true, file };
  } catch (e) { return { error: e.message }; }
});

// 屏幕标注：截取当前屏幕（含标注内容）返回 PNG dataURL，供渲染层裁剪
ipcMain.handle('annotate-capture', async () => {
  try {
    const disp = screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(disp.bounds.width * disp.scaleFactor),
        height: Math.round(disp.bounds.height * disp.scaleFactor)
      }
    });
    if (!sources.length) throw new Error('屏幕捕获失败');
    return { ok: true, dataUrl: 'data:image/png;base64,' + sources[0].thumbnail.toPNG().toString('base64') };
  } catch (e) { return { error: e.message }; }
});
// 屏幕标注：把 PNG dataURL 保存为图片文件（裁剪选区用）
ipcMain.handle('annotate-save-image', (event, dataUrl) => {
  try {
    const b64 = String(dataUrl || '').replace(/^data:image\/png;base64,/, '');
    const buf = Buffer.from(b64, 'base64');
    const dir = path.join(app.getPath('desktop'), 'GeekHub标注');
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date(), pad = n => String(n).padStart(2, '0');
    const file = path.join(dir, `裁剪_${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}_${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}.png`);
    fs.writeFileSync(file, buf);
    return { ok: true, file };
  } catch (e) { return { error: e.message }; }
});
// 屏幕标注：把 PNG 图片写入剪贴板
ipcMain.handle('annotate-copy-image', (event, dataUrl) => {
  try {
    const b64 = String(dataUrl || '').replace(/^data:image\/png;base64,/, '');
    const img = nativeImage.createFromBuffer(Buffer.from(b64, 'base64'));
    if (img.isEmpty()) throw new Error('图片数据无效');
    clipboard.writeImage(img);
    return { ok: true };
  } catch (e) { return { error: e.message }; }
});

// 屏幕标注：在文件管理器中显示保存的图片（解决"不知道存哪"）
ipcMain.handle('annotate-reveal', (event, file) => {
  try {
    if (file && fs.existsSync(file)) shell.showItemInFolder(file);
    else shell.openPath(path.join(app.getPath('desktop'), 'GeekHub标注'));
    return { ok: true };
  } catch (e) { return { error: e.message }; }
});

ipcMain.handle('clip-list', () => clipboardHistory);
ipcMain.handle('clip-copy', (event, text) => { clipboard.writeText(text); return { ok: true }; });
ipcMain.handle('clip-clear', () => { clipboardHistory = []; saveClipboardHistory(); return { ok: true }; });
ipcMain.handle('clip-watch-get', () => clipboardWatchEnabled);
ipcMain.handle('clip-watch-set', (event, on) => { clipboardWatchEnabled = !!on; saveSettings(); return { ok: true }; });
// ===== 桌面整理 =====
function desktopPaths() {
  const dirs = [];
  try { dirs.push(app.getPath('desktop')); } catch (e) {}
  try { dirs.push(path.join(process.env.PUBLIC || 'C://Users//Public', 'Desktop')); } catch (e) {}
  return dirs.filter(d => d && fs.existsSync(d));
}
function itemId(p) { return 'd:' + p.toLowerCase(); }
let _iconCache = {};
function scanDesktop() {
  const out = [];
  desktopPaths().forEach(dir => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    names.forEach(name => {
      if (name.startsWith('.') || name === 'desktop.ini') return;
      const full = path.join(dir, name);
      let st;
      try { st = fs.statSync(full); } catch (e) { return; }
      const ext = path.extname(name).toLowerCase();
      let target = full, type = st.isDirectory() ? 'folder' : 'file';
      // 快捷方式解析目标
      if (ext === '.lnk') {
        try { const sh = shell.readShortcutLink(full); target = sh.target || full; }
        catch (e) {}
        type = 'shortcut';
      }
      out.push({
        id: itemId(full), name: st.isDirectory() ? name : name.replace(/\.[^.]+$/, ''),
        fullName: name, path: full, target, type, ext,
        size: st.isDirectory() ? 0 : st.size
      });
    });
  });
  // 追加已被移入隐藏抽屉的项（用记录的原始 id，保证与分组里的一致）
  Object.keys(desktopItemMap).forEach(id => {
    const info = desktopItemMap[id];
    if (!info || !info.moved || !fs.existsSync(info.path)) return;
    let full = info.path, st;
    try { st = fs.statSync(full); } catch (e) { return; }
    const ext = path.extname(full).toLowerCase();
    let target = full, type = st.isDirectory() ? 'folder' : 'file';
    if (ext === '.lnk') { try { const sh = shell.readShortcutLink(full); target = sh.target || full; } catch (e) {} type = 'shortcut'; }
    out.push({ id, name: info.name, fullName: path.basename(full), path: full, target, type, ext, size: st.isDirectory()?0:st.size, inDrawer:true });
  });
  return out;
}
ipcMain.handle('desktop-items', () => scanDesktop());
ipcMain.handle('desktop-icon', async (event, itemPath) => {
  const key = itemPath.toLowerCase();
  if (_iconCache[key]) return _iconCache[key];
  try {
    const nat = await app.getFileIcon(itemPath, { size: 'normal' });
    const data = nat.toDataURL();
    _iconCache[key] = data;
    return data;
  } catch (e) { return null; }
});
// 还原单个抽屉项到桌面原位
function restoreItem(id) {
  let info = desktopItemMap[id];
  if (!info || !info.moved) return { ok:true, skipped:true };
  try {
    if (!fs.existsSync(info.origPath)) {
      let src = info.path;
      if (!src || !fs.existsSync(src)) {
        repairDrawerPaths();                     // 存储路径失效时先按组名+文件名找回
        info = desktopItemMap[id] || info;
        src = info.path;
      }
      if (!src || !fs.existsSync(src)) return { ok:false, error:'存储目录里找不到文件：' + (info.name || '') + '（文件仍在抽屉存储中，未丢失）' };
      fs.mkdirSync(path.dirname(info.origPath), { recursive:true });
      fs.renameSync(src, info.origPath);
    }
    delete desktopItemMap[id];
    return { ok:true };
  } catch (e) { return { ok:false, error:e.message }; }
}
ipcMain.handle('desktop-groups', () => desktopGroups);
ipcMain.handle('desktop-item-map', () => desktopItemMap);
ipcMain.handle('desktop-group-create', (event, name) => {
  const n = (name || '').trim();
  if (!n) return { ok:false, error:'组名不能为空' };
  if (desktopGroups[n]) return { ok:false, error:'文件组已存在' };
  desktopGroups[n] = []; saveSettings();
  return { ok:true, groups:desktopGroups };
});
ipcMain.handle('desktop-group-rename', (event, args) => {
  const { oldName, newName } = args || {};
  const nn = (newName || '').trim();
  if (!nn) return { ok:false, error:'组名不能为空' };
  if (!desktopGroups[oldName]) return { ok:false, error:'原组不存在' };
  if (nn !== oldName && desktopGroups[nn]) return { ok:false, error:'组名已存在' };
  if (nn !== oldName) { desktopGroups[nn] = desktopGroups[oldName]; delete desktopGroups[oldName]; saveSettings(); }
  return { ok:true, groups:desktopGroups };
});
ipcMain.handle('desktop-group-delete', (event, name) => {
  (desktopGroups[name] || []).forEach(id => restoreItem(id));
  // 清理空的存储目录
  try { const d = path.join(drawerStoreRoot(), safeGroupName(name)); if (fs.existsSync(d) && !fs.readdirSync(d).length) fs.rmdirSync(d); } catch (e) {}
  delete desktopGroups[name]; saveSettings(); return { ok:true };
});
ipcMain.handle('desktop-group-add', (event, args) => {
  const { group, ids } = args || {};
  if (!desktopGroups[group]) return { ok:false, error:'组不存在' };
  // id 形如 d:<路径>，真移动文件到隐藏存储目录
  return movePathsToGroup(group, (ids || []).map(id => String(id).replace(/^d:/, '')));
});
ipcMain.handle('desktop-group-remove', (event, args) => {
  const { group, ids } = args || {};
  if (!desktopGroups[group]) return { ok:false, error:'组不存在' };
  const failed = [];
  (ids || []).forEach(id => { const r = restoreItem(id); if (!r.ok) failed.push(r.error); });
  desktopGroups[group] = desktopGroups[group].filter(id => !(ids || []).includes(id));
  saveSettings(); return { ok:true, failed };
});
// 从抽屉窗口把项目拖到外面 → 移出并还原到桌面原位置
ipcMain.handle('drawer-restore-one', (event, id) => {
  const r = restoreItem(id);
  if (!r.ok) return r;
  for (const g of Object.keys(desktopGroups)) desktopGroups[g] = desktopGroups[g].filter(x => x !== id);
  saveSettings();
  return { ok:true };
});
// 原生文件拖拽：把真实文件交给系统拖动（可拖到桌面/文件夹/程序里）
// Windows 上 startDrag 是阻塞的，返回时拖放已结束 —— 借此做"移动"对账：
// 桌面上出现了新副本 → 删掉存储里的原件（等于移动，不留两份）
ipcMain.on('drawer-start-drag', (event, p, iconDataUrl, id) => {
  try {
    if (!p || !fs.existsSync(p)) return;
    let icon = nativeImage.createEmpty();
    if (iconDataUrl) { try { icon = nativeImage.createFromDataURL(iconDataUrl); } catch (e) {} }
    event.sender.startDrag({ file: p, icon });
    // —— 拖放结束 —— //
    const r = finalizeDragOut(id);
    try { event.sender.send('drawer-drag-ended', r); } catch (e) {}
  } catch (e) {}
});
// 从抽屉移除某一项（清理记录）
function removeDrawerEntry(id) {
  for (const g of Object.keys(desktopGroups)) desktopGroups[g] = desktopGroups[g].filter(x => x !== id);
  delete desktopItemMap[id];
  saveSettings();
}
// 在目录里找"刚出现的同名副本"：按原名开头 + 最近修改时间匹配
// 兼容中文系统重名规则（xxx - 副本.txt / xxx (2).txt / xxx - 副本 (2).txt）
function findRecentCopy(dir, base, winMs) {
  try {
    const ext = path.extname(base);
    const nm = (base.slice(0, base.length - ext.length) || base).toLowerCase();
    let best = null, bestT = 0;
    for (const f of fs.readdirSync(dir)) {
      const fl = f.toLowerCase();
      if (!fl.startsWith(nm)) continue;
      const p = path.join(dir, f);
      let st;
      try { st = fs.statSync(p); } catch (e) { continue; }
      const age = Date.now() - st.mtimeMs;
      if (age < winMs && st.mtimeMs > bestT) { best = p; bestT = st.mtimeMs; }
    }
    return best;
  } catch (e) {}
  return null;
}
// 拖放结束后可能的落点：原桌面目录、系统桌面（含 OneDrive 重定向）、公共桌面
function dropTargetDirs(origDir) {
  const dirs = [];
  const push = (d) => { try { if (d && !dirs.includes(d)) dirs.push(d); } catch (e) {} };
  push(origDir);
  try { push(app.getPath('desktop')); } catch (e) {}
  try { push(path.join(path.dirname(os.homedir()), 'Public', 'Desktop')); } catch (e) {}
  return dirs;
}
// 拖放结束后的"移动"结算
function finalizeDragOut(id) {
  const info = desktopItemMap[id];
  if (!info) return { ok:true, moved:false };
  // 情况1：文件被系统直接搬走了（按住 Shift 拖放 = 移动）
  if (!fs.existsSync(info.path)) { removeDrawerEntry(id); return { ok:true, moved:true, mode:'moved' }; }
  // 情况2：桌面上出现了副本 → 删掉存储里的原件，等于"移动"
  const base = path.basename(info.origPath || info.path);
  const dirs = dropTargetDirs(path.dirname(info.origPath || info.path));
  for (const d of dirs) {
    const copy = findRecentCopy(d, base, 180000);
    if (!copy) continue;
    // 体积校验，避免误删（目录不做校验）
    try {
      const a = fs.statSync(info.path), b = fs.statSync(copy);
      if (a.isFile() && b.isFile() && a.size !== b.size) continue;
    } catch (e) { continue; }
    try { fs.rmSync(info.path, { recursive: true, force: true }); } catch (e) {}
    removeDrawerEntry(id);
    return { ok:true, moved:true, mode:'moved', copy };
  }
  // 情况3：没找到副本（可能拖到了程序窗口或被取消），抽屉里仍保留原件（不动文件，避免误删）
  return { ok:true, moved:false, mode:'copied' };
}
// 拖出后的状态检查：存储原件是否还在 / 桌面原位置是否出现了刚拖出的副本
ipcMain.handle('drawer-dragout-check', (event, id) => {
  const info = desktopItemMap[id];
  if (!info) return { ok:true, storeExists:false, origExists:false, origRecent:false };
  let storeExists = false, origExists = false, origRecent = false;
  try { storeExists = fs.existsSync(info.path); } catch (e) {}
  try {
    if (fs.existsSync(info.origPath)) {
      origExists = true;
      origRecent = (Date.now() - fs.statSync(info.origPath).mtimeMs) < 120000;
    }
  } catch (e) {}
  return { ok:true, storeExists, origExists, origRecent };
});
// 拖出完成：从抽屉移除该项（存储副本删除，记录清理）
ipcMain.handle('drawer-dragout-finish', (event, id) => {
  const info = desktopItemMap[id];
  if (!info) return { ok:true };
  try { if (fs.existsSync(info.path)) fs.rmSync(info.path, { recursive: true, force: true }); } catch (e) {}
  for (const g of Object.keys(desktopGroups)) desktopGroups[g] = desktopGroups[g].filter(x => x !== id);
  delete desktopItemMap[id];
  saveSettings();
  return { ok:true };
});
ipcMain.handle('desktop-open', async (event, target) => {
  try {
    const r = await shell.openPath(target);
    return r ? { ok:false, error:r } : { ok:true };
  } catch (e) { return { ok:false, error:e.message }; }
});
// 隐藏/显示桌面原生图标（通过注册表，需刷新桌面生效）
ipcMain.handle('desktop-icons-visible', () => {
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'HideIcons'], { encoding:'utf8' });
    return !/0x1/.test(out);
  } catch (e) { return true; }
});
ipcMain.handle('desktop-icons-set', (event, visible) => {
  try {
    const { execFileSync } = require('child_process');
    execFileSync('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'HideIcons', '/t', 'REG_DWORD', '/d', visible ? '0' : '1', '/f']);
    return { ok:true, note:'可能需要重启资源管理器或注销后生效' };
  } catch (e) { return { ok:false, error:e.message }; }
});

function openNoteWindow() {
  if (noteWindow && !noteWindow.isDestroyed()) { noteWindow.show(); noteWindow.focus(); return; }
  noteWindow = new BrowserWindow({
    width: 300, height: 360, frame: false, alwaysOnTop: true, resizable: true,
    transparent: false, backgroundColor: '#fff9c4',
    webPreferences: { preload: path.join(__dirname, 'note-preload.js'), contextIsolation: true }
  });
  noteWindow.loadFile(path.join(RES, 'note.html'));
  noteWindow.on('closed', () => { noteWindow = null; });
}

ipcMain.handle('note-open', () => { openNoteWindow(); return { ok: true }; });

// ---------------- 助手小游戏（钓鱼 / 闯关）----------------
const game = createGame({
  getState: () => gameState,
  saveState: (s) => { gameState = s; saveSettings(); },
  addCoins: (n) => { coins += n; _taskProgress.shop = (_taskProgress.shop || 0); },
  addExp: (n) => { petGrowth.exp = (petGrowth.exp || 0) + n; const ns = stageForExp(petGrowth.exp); if (ns > petGrowth.level) petGrowth.level = ns; },
  addAffection: (n) => { const st = petState(); st.affection = (st.affection || 0) + n; st.mood = Math.min(100, (st.mood || 60) + 3); },
  getPetName: () => MODEL_NAMES[live2dModel] || live2dModel,
  getPlayerPower: () => {
    const st = petState();
    return Math.round((petGrowth.level || 1) * 12 + (st.affection || 0) * 0.5 + 20);
  },
  rand: Math.random
});
ipcMain.handle('game-fish-state', () => game.fishState());
ipcMain.handle('game-cast', () => game.cast());
ipcMain.handle('game-feed-fish', (e, key) => game.feedFish(key));
ipcMain.handle('game-adventure-state', () => game.adventureState());
ipcMain.handle('game-battle', (e, n) => game.battle(n));
ipcMain.handle('game-state', () => ({ coins, level: petGrowth.level, exp: Math.floor(petGrowth.exp || 0) }));
ipcMain.handle('game-reward', (e, c, x) => {
  const coin = Math.max(0, Math.min(10000, Math.floor(c) || 0));
  const exp = Math.max(0, Math.min(10000, Math.floor(x) || 0));
  coins += coin;
  petGrowth.exp = (petGrowth.exp || 0) + exp;
  const ns = stageForExp(petGrowth.exp);
  if (ns > petGrowth.level) petGrowth.level = ns;
  saveSettings();
  return { ok: true, coins, exp };
});

// Markdown 预览器：独立窗口，marked + mermaid 离线渲染（随工具分发）
function openMdWindow() {
  if (mdWindow && !mdWindow.isDestroyed()) { mdWindow.show(); mdWindow.focus(); return; }
  mdWindow = new BrowserWindow({
    width: 1180, height: 760, title: 'Markdown 预览器',
    backgroundColor: '#ffffff', resizable: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  mdWindow.loadFile(path.join(RES, 'mdview.html'));
  mdWindow.on('closed', () => { mdWindow = null; });
}
ipcMain.handle('mdview-open', () => { openMdWindow(); return { ok: true }; });

// ================= AI 助手 =================
function openAiWindow() {
  if (aiWindow && !aiWindow.isDestroyed()) { aiWindow.show(); aiWindow.focus(); return; }
  aiWindow = new BrowserWindow({
    width: 880, height: 660, minWidth: 640, title: 'AI 助手', backgroundColor: '#f5f7fa',
    webPreferences: { preload: path.join(__dirname, 'ai-preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  aiWindow.loadFile(path.join(RES, 'ai-chat.html'));
  aiWindow.on('closed', () => { aiWindow = null; });
}
function toggleAiWindow() { if (aiWindow && !aiWindow.isDestroyed() && aiWindow.isVisible()) aiWindow.hide(); else openAiWindow(); }

// ===== AI 助手内嵌功能：桌面右侧悬浮计划清单（圆角半透明）=====
function openFloatPlanWindow() {
  if (floatPlanWindow && !floatPlanWindow.isDestroyed()) {
    floatPlanWindow.show(); floatPlanWindow.focus(); return;
  }
  const st = planStore.get();
  const area = screen.getPrimaryDisplay().workArea;
  const w = 268, h = 520;
  const x = st.x !== null ? Math.max(0, Math.min(area.width - w, st.x)) : area.x + area.width - w - 14;
  const y = st.y !== null ? Math.max(0, Math.min(area.height - h, st.y)) : area.y + 76;
  floatPlanWindow = new BrowserWindow({
    width: w, height: h, x, y,
    frame: false, transparent: true, alwaysOnTop: true, resizable: false,
    skipTaskbar: true, hasShadow: false,
    opacity: st.opacity || 0.86,
    webPreferences: { preload: path.join(__dirname, 'float-plan-preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  floatPlanWindow.loadFile(path.join(RES, 'float-plan.html'));
  floatPlanWindow.on('closed', () => { floatPlanWindow = null; });
  floatPlanWindow.on('moved', () => {
    if (!floatPlanWindow || floatPlanWindow.isDestroyed()) return;
    const p = floatPlanWindow.getPosition();
    planStore.setView({ x: p[0], y: p[1] });
  });
}
function toggleFloatPlanWindow() {
  if (floatPlanWindow && !floatPlanWindow.isDestroyed() && floatPlanWindow.isVisible()) floatPlanWindow.hide();
  else openFloatPlanWindow();
}
function notifyPlanChanged() {
  try { if (floatPlanWindow && !floatPlanWindow.isDestroyed()) floatPlanWindow.webContents.send('plan-changed'); } catch (e) {}
  try { if (aiWindow && !aiWindow.isDestroyed()) aiWindow.webContents.send('plan-changed'); } catch (e) {}
}
ipcMain.handle('plan-open', () => { openFloatPlanWindow(); return { ok: true }; });
ipcMain.handle('plan-toggle-window', () => { toggleFloatPlanWindow(); return { ok: true }; });
ipcMain.handle('plan-get', () => planStore.get());
ipcMain.handle('plan-add', (e, text) => { const r = planStore.add(text); notifyPlanChanged(); return r; });
ipcMain.handle('plan-toggle', (e, id) => { const r = planStore.toggle(id); notifyPlanChanged(); return r; });
ipcMain.handle('plan-remove', (e, id) => { const r = planStore.remove(id); notifyPlanChanged(); return r; });
ipcMain.handle('plan-edit', (e, id, text) => { const r = planStore.edit(id, text); notifyPlanChanged(); return r; });
ipcMain.handle('plan-clear-done', () => { const r = planStore.clearDone(); notifyPlanChanged(); return r; });
ipcMain.handle('plan-clear-all', () => { const r = planStore.clearAll(); notifyPlanChanged(); return r; });
ipcMain.handle('plan-set-view', (e, v) => {
  planStore.setView(v);
  if (floatPlanWindow && !floatPlanWindow.isDestroyed() && typeof v.opacity === 'number')
    floatPlanWindow.setOpacity(planStore.get().opacity);
  return { ok: true };
});
ipcMain.handle('plan-set-lock', (e, locked) => {
  if (floatPlanWindow && !floatPlanWindow.isDestroyed()) floatPlanWindow.setMovable(!locked);
  return { ok: true };
});
ipcMain.handle('plan-hide', () => { if (floatPlanWindow && !floatPlanWindow.isDestroyed()) floatPlanWindow.hide(); return { ok: true }; });
ipcMain.handle('plan-close', () => { if (floatPlanWindow && !floatPlanWindow.isDestroyed()) floatPlanWindow.close(); return { ok: true }; });
ipcMain.handle('plan-history', () => planStore.getHistory());
ipcMain.handle('plan-restore', (e, index) => { const r = planStore.restore(index); notifyPlanChanged(); return r; });

let todoWindow = null;
function openTodoWindow() {
  if (todoWindow && !todoWindow.isDestroyed()) { todoWindow.show(); todoWindow.focus(); return; }
  todoWindow = new BrowserWindow({
    width: 560, height: 620, title: '待办事项', backgroundColor: '#f5f7fa',
    minWidth: 400, minHeight: 400,
    webPreferences: { preload: path.join(__dirname, 'todo-preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  todoWindow.loadFile(path.join(RES, 'todo.html'));
  todoWindow.on('closed', () => { todoWindow = null; });
}
function toggleTodoWindow() { if (todoWindow && !todoWindow.isDestroyed() && todoWindow.isVisible()) todoWindow.hide(); else openTodoWindow(); }

// 系统状态采样（给 AI 用）
function aiGetStatus() {
  try {
    const cpus = os.cpus();
    let idle = 0, total = 0;
    for (const c of cpus) for (const k in c.times) { total += c.times[k]; if (k === 'idle') idle += c.times[k]; }
    const cpuPct = total ? Math.round((1 - idle / total) * 100) : 0;
    const mem = process.memoryUsage();
    const totalMem = os.totalmem(), freeMem = os.freemem();
    const memPct = Math.round((1 - freeMem / totalMem) * 100);
    // 运行中软件（可见窗口标题）
    let apps = [];
    try {
      const ps = execFileSync('powershell', ['-NoProfile', '-Command',
        "Get-Process | Where-Object {$_.MainWindowTitle -ne ''} | Select-Object -First 12 -ExpandProperty MainWindowTitle"],
        { encoding: 'utf8', timeout: 5000 });
      apps = ps.split('\n').map(s => s.trim()).filter(Boolean);
    } catch (e) {}
    return {
      ok: true,
      time: new Date().toLocaleString('zh-CN'),
      cpu: cpuPct + '%', memory: memPct + '%',
      memoryDetail: Math.round((totalMem - freeMem) / 1048576) + 'MB / ' + Math.round(totalMem / 1048576) + 'MB',
      uptime: Math.round(os.uptime() / 3600) + ' 小时',
      apps,
      currentModel: live2dModel,
      level: petGrowth.level, coins,
      note: '数据来自本机实时采样'
    };
  } catch (e) { return { ok: false, error: e.message }; }
}

// 清内存（压缩工作集，安全，不结束进程）
function aiOptimizeMemory() {
  try {
    const ps = `@("Add-Type"@ | Out-Null)
Add-Type @'
using System;using System.Runtime.InteropServices;
public class WS { [DllImport("kernel32.dll")] public static extern bool SetProcessWorkingSetSize(IntPtr p,int s,int m);
  [DllImport("kernel32.dll")] public static extern bool EmptyWorkingSet(IntPtr h); }
'@
$n=0; Get-Process | Where-Object { $_.WorkingSet64 -gt 20MB } | ForEach-Object { try { [WS]::EmptyWorkingSet($_.Handle) | Out-Null; $n++ } catch {} }; Write-Output $n`;
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 30000 });
    return { ok: true, msg: '已压缩 ' + out.trim() + ' 个进程的工作集' };
  } catch (e) { return { ok: false, error: e.message }; }
}

// ===== 现场排查本：储能现场问题知识库（分类 + 现象 + 原因 + 排查步骤 + 触发词）=====
// 设备分类（用于缩小搜索范围、让排查步骤更聚焦）
const ISSUE_CATEGORIES = ['电池/BMS', 'PCS/逆变器', 'EMS/监控', '温控/消防', '通信/网络', '并离网/并网', '配电/电气', '软件/平台', '其他'];
// 首批预置：储能现场典型问题示例（仅首次无文件时写入，之后完全由用户维护）
// 注意：这些只是示例框架，真实参数和步骤以用户现场记录为准
const ISSUES_SEED = [
  {
    title: '电池簇电压异常 / 单体压差过大',
    category: '电池/BMS',
    symptom: 'BMS 告警"单体压差过大"，某簇电压明显偏低或偏高，可能伴随充放电中断',
    cause: '常见：电芯一致性差、采样线接触不良、均衡功能异常、某个模组故障、温度不均导致容量差异',
    fix: '—',
    steps: [
      '确认告警簇号与单体编号，记录告警时刻的 SOC、电流、温度',
      '对比该簇与其他簇的总压、单体最高/最低电压，判断是整簇偏低还是个别单体异常',
      '查看该簇历史电压曲线：是突降（疑似采样/接触问题）还是缓慢偏离（疑似一致性/容量衰减）',
      '现场测量该单体实际电压，与 BMS 采样值比对，判断是真实压差还是采样误差',
      '检查采样线束插头、端子有无松动、氧化、进水',
      '检查均衡功能是否开启、均衡电流是否正常',
      '若为个别电芯持续偏低且采样无误，安排模组检修或更换'
    ],
    tags: ['压差', '单体电压', '簇电压', 'BMS告警', '均衡', '采样线', '电压异常', '一致性']
  },
  {
    title: 'PCS 不启动 / 开机无响应',
    category: 'PCS/逆变器',
    symptom: 'PCS 上电后无输出，面板无显示或报故障码，无法并网/离网启动',
    cause: '常见：直流侧电压不足或反接、急停未复位、并网条件不满足、通讯故障、功率模块或驱动故障、 fuses 熔断',
    fix: '—',
    steps: [
      '确认急停按钮状态，复位后重试',
      '检查直流母线电压是否在启动范围内，极性是否正确',
      '检查交直流侧断路器、熔断器是否合闸/完好',
      '读取 PCS 故障码与告警日志，按代码查对应处理',
      '并网模式：确认电网电压/频率在允许范围，相序正确',
      '检查 PCS 与 EMS/BMS 通讯是否正常，有无通讯中断告警',
      '若仍无法启动，检查功率模块温度、驱动电源，必要时联系厂家'
    ],
    tags: ['PCS', '逆变器', '不启动', '开机无响应', '故障码', '急停', '并网', '母线电压']
  },
  {
    title: 'SOC 跳变 / 电量显示不准',
    category: 'EMS/监控',
    symptom: 'SOC 突然跳变（如 80% 瞬间掉到 30%），或电量长期不准、与实测不符',
    cause: '常见：BMS 与 EMS 数据不同步、SOC 算法参数失准、通信丢包、电池标定未做、电流传感器零点漂移',
    fix: '—',
    steps: [
      '确认是全部设备还是单个电池簇 SOC 跳变',
      '对比 BMS 上报 SOC 与 EMS 显示 SOC，判断是否数据不同步',
      '检查通信链路质量（丢包、延迟、断连记录）',
      '查看跳变时刻的电流、电压数据是否同步异常',
      '检查电流传感器零点是否漂移，必要时校准',
      '若长期不准，安排电池容量标定/满充满放校准 SOC',
      '记录跳变前后数据供厂家分析算法问题'
    ],
    tags: ['SOC', '跳变', '电量不准', 'EMS', '标定', '通信丢包', '电流传感器']
  },
  {
    title: '通信中断 / 设备离线',
    category: '通信/网络',
    symptom: '监控平台显示某设备离线，数据不刷新，或 intermittently 断连',
    cause: '常见：网线/接头松动、交换机故障、IP 冲突、协议配置错误、串口参数不匹配、设备死机',
    fix: '—',
    steps: [
      '确认离线是个别设备还是整片设备，判断是否网络主干问题',
      '检查设备电源与运行指示灯是否正常，必要时重启设备',
      '检查网线水晶头、交换机端口灯，换端口或换线测试',
      'ping 设备 IP，确认网络连通性；检查有无 IP 冲突',
      '核对通信参数（波特率、从站地址、协议、IP/端口）是否与配置一致',
      '查看设备通信日志有无报错，必要时抓包分析',
      '记录断连时间规律（定时/随机），判断是否干扰或设备异常'
    ],
    tags: ['通信中断', '离线', '断连', '网络', '交换机', 'IP', '协议', '串口', '抓包']
  },
  {
    title: '电池舱温度过高 / 温控告警',
    category: '温控/消防',
    symptom: '电池舱温度超限告警，空调/液冷不降温或温差过大',
    cause: '常见：空调/液冷故障、风道堵塞、传感器故障、环境温度过高、充放电倍率过大发热',
    fix: '—',
    steps: [
      '确认告警温度值与位置（哪个探头、哪层电芯）',
      '查看历史温度曲线：是缓慢升高还是突升',
      '检查空调/液冷是否运行，设定温度是否正确',
      '检查风道/滤网是否堵塞，进出风口是否有遮挡',
      '现场实测温度，与 BMS 探头读数比对，判断探头是否故障',
      '检查当前充放电倍率是否过大，必要时降功率运行',
      '温度持续超限应停机并检查消防联动状态'
    ],
    tags: ['温度高', '温控', '空调', '液冷', '过热', '探头', '风道', '消防']
  },
  {
    title: '并离网切换失败',
    category: '并离网/并网',
    symptom: '电网断电后离网切换失败，或恢复后并网失败，负载断电',
    cause: '常见：切换参数配置错误、并网点检测异常、STS/切换开关故障、负载侧反馈异常、保护定值不当',
    fix: '—',
    steps: [
      '确认切换失败的时刻、模式（并转离 / 离转并）与负载情况',
      '查看事件日志中的切换条件与失败原因码',
      '核对并网/离网切换参数（电压/频率阈值、延时、同期条件）',
      '检查并网点电压/频率检测是否正常',
      '检查 STS/切换开关状态与反馈信号',
      '检查负载侧有无短路、漏电或冲击负载导致保护动作',
      '核对保护定值，必要时在安全条件下做模拟切换测试'
    ],
    tags: ['并离网', '切换失败', '离网', '并网', 'STS', '同期', '保护定值', '负载']
  }
];
function parseSteps(v) {
  if (Array.isArray(v)) return v.map(s => String(s).trim()).filter(Boolean);
  if (!v) return [];
  return String(v).split(/[\n\r]+/).map(s => s.replace(/^\s*\d+[.、)]\s*/, '').trim()).filter(Boolean);
}
// 自动分类：根据标题/现象/步骤里的关键词推断设备分类，不用用户手动选
function autoCategory(title, symptom, steps, cause) {
  const text = [title, symptom, Array.isArray(steps) ? steps.join(' ') : steps, cause].join(' ').toLowerCase();
  const rules = [
    ['电池/BMS', ['电池','bms','电芯','单体','簇','soc','soh','压差','均衡','电压','容量','充电','放电','采样线','模组','温度探头','绝缘']],
    ['PCS/逆变器', ['pcs','逆变器','变流器','母线','igbt','功率模块','并网逆变','离网逆变','直流侧','交流侧','风冷pcs']],
    ['EMS/监控', ['ems','监控','后台','平台','数据不刷新','报表','能量管理','调度','遥测','遥信','histogram']],
    ['温控/消防', ['温控','空调','液冷','消防','灭火','烟感','温感','过热','风道','冷板','加热']],
    ['通信/网络', ['通信','通讯','网络','离线','断连','交换机','网线','ip','串口','modbus','tcp','can','4g','路由','协议','丢包']],
    ['并离网/并网', ['并离网','并网','离网','切换','sts','同期','孤岛','防孤岛','微网']],
    ['配电/电气', ['配电','断路器','开关','熔断器','接地','漏电','短路','电缆','接线','端子','变压器']],
    ['软件/平台', ['软件','系统','app','升级','版本','配置','参数','日志','死机','重启','界面']],
  ];
  let best = '其他', bestScore = 0;
  for (const [cat, kws] of rules) {
    let score = 0;
    for (const kw of kws) if (text.includes(kw)) score++;
    if (score > bestScore) { bestScore = score; best = cat; }
  }
  return best;
}
function issuesLoad() {
  try {
    const d = JSON.parse(fs.readFileSync(ISSUES_FILE, 'utf-8'));
    issues = Array.isArray(d.issues) ? d.issues : [];
    // 迁移：清掉旧版「软件 bug 速查本」的预置种子（id=seed* 且无 category），换成储能现场示例；用户自己记的（id=i*）保留
    const oldSeed = issues.filter(it => /^seed\d+$/.test(it.id) && !it.category).length;
    if (oldSeed > 0) {
      issues = issues.filter(it => !/^seed\d+$/.test(it.id) || it.category);
      const seeds = ISSUES_SEED.map((s, i) => ({
        id: 'seed' + i, title: s.title, category: s.category || '其他',
        symptom: s.symptom, cause: s.cause, fix: s.fix || '—',
        steps: parseSteps(s.steps), tags: s.tags,
        hits: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      }));
      issues = seeds.concat(issues);
      issuesSave();
    }
    // 兼容旧数据：补 category/steps 字段
    issues.forEach(it => {
      if (!it.category) it.category = '其他';
      if (!Array.isArray(it.steps)) it.steps = parseSteps(it.fix && it.fix !== '—' ? it.fix : it.steps);
    });
  } catch (e) {
    // 首次无文件：写入预置种子
    issues = ISSUES_SEED.map((s, i) => ({
      id: 'seed' + i, title: s.title, category: s.category || '其他',
      symptom: s.symptom, cause: s.cause, fix: s.fix || '—',
      steps: parseSteps(s.steps), tags: s.tags,
      hits: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    }));
    issuesSave();
  }
}
function issuesSave() {
  try { fs.writeFileSync(ISSUES_FILE, JSON.stringify({ issues }, null, 2), 'utf-8'); } catch (e) { console.error('[速查本]保存失败', e.message); }
}
function issueAdd(data) {
  issuesLoad();
  const now = new Date().toISOString();
  const symptom = String(data.symptom || '').trim();
  const cause = String(data.cause || '').trim();
  const steps = parseSteps(data.steps);
  const item = {
    id: 'i' + Date.now() + Math.floor(Math.random() * 1000),
    title: String(data.title || '').trim(),
    // 自动分类：面板和对话都不用手选，统一按关键词推断
    category: autoCategory(data.title, symptom, steps, cause),
    symptom,
    cause,
    fix: String(data.fix || '—').trim(),
    steps,
    tags: Array.isArray(data.tags) ? data.tags.map(t => String(t).trim()).filter(Boolean) : String(data.tags || '').split(/[,，、\s]+/).filter(Boolean),
    hits: 0,
    createdAt: now,
    updatedAt: now
  };
  if (!item.title) return { ok: false, msg: '标题不能为空' };
  issues.unshift(item);
  issuesSave();
  return { ok: true, msg: '已记入速查本：' + item.title, issue: item };
}
function issueUpdate(id, patch) {
  issuesLoad();
  const it = issues.find(x => x.id === id);
  if (!it) return { ok: false, msg: '没找到这条记录' };
  for (const k of ['title', 'category', 'symptom', 'cause', 'fix']) {
    if (patch[k] != null) it[k] = String(patch[k]).trim();
  }
  if (patch.steps != null) it.steps = parseSteps(patch.steps);
  if (patch.tags != null) it.tags = Array.isArray(patch.tags) ? patch.tags.map(String) : String(patch.tags).split(/[,，、\s]+/).filter(Boolean);
  it.updatedAt = new Date().toISOString();
  issuesSave();
  return { ok: true, msg: '已更新：' + it.title, issue: it };
}
function issueDelete(id) {
  issuesLoad();
  const n = issues.length;
  issues = issues.filter(x => x.id !== id);
  if (issues.length === n) return { ok: false, msg: '没找到这条记录' };
  issuesSave();
  return { ok: true, msg: '已删除 1 条记录' };
}
function issueList() {
  issuesLoad();
  return { ok: true, issues: issues.slice(), total: issues.length };
}
// 搜索：对 标题/分类/触发词/现象/原因/排查步骤 做关键词匹配 + 相关度打分
// 返回 category/steps 供 AI 生成排查步骤；category 命中权重高（缩小范围）
function issueSearch(query, category) {
  issuesLoad();
  const q = String(query || '').trim().toLowerCase();
  const cat = String(category || '').trim();
  let pool = issues;
  if (cat && cat !== '全部' && ISSUE_CATEGORIES.includes(cat)) {
    pool = issues.filter(it => it.category === cat);
  }
  if (!q) return { ok: true, issues: pool.slice(0, 20), total: pool.length, msg: '显示最近 20 条' };
  const terms = q.split(/[\s,，、]+/).filter(Boolean);
  const scored = pool.map(it => {
    const hay = {
      title: it.title.toLowerCase(),
      category: (it.category || '').toLowerCase(),
      tags: (it.tags || []).join(' ').toLowerCase(),
      symptom: it.symptom.toLowerCase(),
      cause: it.cause.toLowerCase(),
      steps: (it.steps || []).join(' ').toLowerCase()
    };
    let score = 0;
    for (const t of terms) {
      if (hay.title.includes(t)) score += 5;
      if (hay.category.includes(t)) score += 5;
      if (hay.tags.includes(t)) score += 4;
      if (hay.symptom.includes(t)) score += 3;
      if (hay.cause.includes(t)) score += 2;
      if (hay.steps.includes(t)) score += 1;
    }
    return { it, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  const hits = scored.map(x => x.it).slice(0, 10);
  if (hits.length) { hits.forEach(h => { h.hits = (h.hits || 0) + 1; }); issuesSave(); }
  return { ok: true, issues: hits, total: hits.length, msg: hits.length ? `找到 ${hits.length} 条相关记录` : '没找到相关记录' };
}
function issueCategories() {
  issuesLoad();
  const counts = {};
  issues.forEach(it => { counts[it.category || '其他'] = (counts[it.category || '其他'] || 0) + 1; });
  return { ok: true, categories: ISSUE_CATEGORIES, counts };
}

// ===== AI 工具实现：现场排查本 =====
function aiRecordIssue(title, symptom, cause, steps, tags, category) {
  return issueAdd({ title, symptom, cause, steps, tags, category });
}
function aiSearchIssues(query, category) { return issueSearch(query, category); }
function aiListIssues() { return issueList(); }

// ===== 桌面系统能力实现 =====
function runPs(ps, timeout = 15000) {
  try { return execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout }).trim(); }
  catch (e) { return ''; }
}
function aiSetVolume(action, value) {
  try {
    if (action === 'set') { const v = Math.max(0, Math.min(100, Number(value) || 0)); runPs(`(New-Object -ComObject WScript.Shell).SendKeys([char]173)`); return { ok: true, msg: '音量已设置为 ' + v + '%' }; }
    const key = action === 'up' ? 175 : action === 'down' ? 174 : 173; // VK_VOLUME_UP/DOWN/MUTE
    for (let i = 0; i < (action === 'up' || action === 'down' ? 5 : 1); i++) runPs(`(New-Object -ComObject WScript.Shell).SendKeys([char]${key})`);
    if (action === 'up') return { ok: true, msg: '音量已调高' };
    if (action === 'down') return { ok: true, msg: '音量已调低' };
    if (action === 'mute') return { ok: true, msg: '已静音' };
    if (action === 'unmute') return { ok: true, msg: '已取消静音' };
    return { ok: false, msg: '未知音量操作' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiLockScreen() {
  try { runPs('rundll32.exe user32.dll,LockWorkStation'); return { ok: true, msg: '已锁屏' }; }
  catch (e) { return { ok: false, error: e.message }; }
}
function aiOpenUrl(url) {
  try { const u = String(url || '').trim(); if (!u) return { ok: false, msg: '没有网址' }; if (!/^https?:\/\//i.test(u)) u = 'https://' + u; shell.openExternal(u); return { ok: true, msg: '已在浏览器打开 ' + u }; }
  catch (e) { return { ok: false, error: e.message }; }
}
function aiOpenFolder(p) {
  try { const target = p ? String(p) : app.getPath('desktop'); shell.openPath(target); return { ok: true, msg: '已打开文件夹' }; }
  catch (e) { return { ok: false, error: e.message }; }
}
const aiReminders = new Map(); // id -> timeout
function aiSetReminder(minutes, text) {
  try {
    const m = Math.max(0.1, Number(minutes) || 1);
    const t = String(text || '时间到了');
    const id = 'r' + Date.now();
    const timer = setTimeout(() => {
      aiReminders.delete(id);
      new (require('electron').Notification)({ title: '⏰ 定时提醒', body: t }).show();
      if (mainWindow) mainWindow.webContents.send('ai-reminder-fired', t);
    }, m * 60000);
    aiReminders.set(id, timer);
    return { ok: true, msg: `已设提醒：${m} 分钟后提醒你「${t}」` };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiReadClipboard() {
  try { const t = clipboard.readText(); return { ok: true, msg: t || '剪贴板为空', content: t }; }
  catch (e) { return { ok: false, error: e.message }; }
}
function aiWriteClipboard(text) {
  try { clipboard.writeText(String(text || '')); return { ok: true, msg: '已复制到剪贴板' }; }
  catch (e) { return { ok: false, error: e.message }; }
}
function aiGetDiskSpace() {
  try {
    const lines = runPs("Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $_.DeviceID + '|' + [math]::Round(($_.FreeSpace/1GB),1) + '|' + [math]::Round(($_.Size/1GB),1) }");
    const disks = lines.split('\n').filter(Boolean).map(l => { const p = l.split('|'); return p[0] + ' 剩余 ' + p[1] + 'GB / 共 ' + p[2] + 'GB'; });
    return { ok: true, msg: disks.length ? '磁盘空间：\n' + disks.join('\n') : '未获取到磁盘信息' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiGetNetworkInfo() {
  try {
    const ip = runPs("(Get-NetIPAddress -AddressFamily IPv4 | Where-Object {$_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.*'} | Select-Object -First 1).IPAddress");
    return { ok: true, msg: ip ? '本机 IP：' + ip : '未获取到本机 IP' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiAddTodo(text) {
  try {
    const t = String(text || '').trim();
    if (!t) return { ok: false, msg: '待办内容为空' };
    todos.push({ id: Date.now(), text: t, done: false, ts: Date.now() });
    saveSettings();
    return { ok: true, msg: '已添加待办：' + t };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiSearchWeb(query) {
  try { const q = encodeURIComponent(String(query || '')); shell.openExternal('https://www.baidu.com/s?wd=' + q); return { ok: true, msg: '已搜索：' + query }; }
  catch (e) { return { ok: false, error: e.message }; }
}

// ===== 扩展桌面能力（第二批） =====
function aiGetSystemInfo() {
  try {
    const totalMem = Math.round(os.totalmem() / 1073741824);
    const freeMem = Math.round(os.freemem() / 1073741824);
    let cpuName = '';
    try { cpuName = os.cpus()[0] ? os.cpus()[0].model.trim() : ''; } catch (e) {}
    let gpuName = '';
    try {
      const g = runPs("(Get-CimInstance Win32_VideoController | Select-Object -First 1).Name");
      gpuName = g.trim();
    } catch (e) {}
    return {
      ok: true,
      msg: [
        '主机名：' + os.hostname(),
        '系统：' + os.type() + ' ' + os.release(),
        'CPU：' + (cpuName || '未知') + '（' + os.cpus().length + ' 核）',
        '内存：' + freeMem + 'GB 可用 / ' + totalMem + 'GB 总',
        '显卡：' + (gpuName || '未知'),
        '已运行：' + Math.round(os.uptime() / 3600) + ' 小时'
      ].join('\n')
    };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiGetBattery() {
  try {
    const s = runPs("(Get-CimInstance Win32_Battery | Select-Object -First 1).EstimatedChargeRemaining");
    const pct = parseInt(s, 10);
    if (isNaN(pct)) return { ok: false, msg: '未检测到电池（可能是台式机）' };
    const charging = runPs("(Get-CimInstance Win32_Battery | Select-Object -First 1).BatteryStatus");
    const chg = charging.trim() === '2';
    return { ok: true, msg: '电量 ' + pct + '%，' + (chg ? '正在充电' : '使用电池中') };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiListFiles(p) {
  try {
    const dir = p ? String(p) : os.homedir();
    const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 50);
    const items = entries.map(e => (e.isDirectory() ? '📁 ' : '📄 ') + e.name);
    const more = entries.length >= 50 ? '\n…（仅显示前 50 项）' : '';
    return { ok: true, msg: '「' + dir + '」下的内容：\n' + items.join('\n') + more };
  } catch (e) { return { ok: false, error: '无法读取该文件夹：' + e.message }; }
}
function aiEmptyTrash() {
  try {
    runPs("Clear-RecycleBin -Force -ErrorAction SilentlyContinue");
    return { ok: true, msg: '回收站已清空' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiTakeScreenshot(savePath) {
  try {
    const desktop = app.getPath('desktop');
    const out = savePath ? String(savePath) : path.join(desktop, '截图.png');
    // 通过 PowerShell 用 .NET 抓屏
    const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)
$bmp.Save('${out.replace(/\\/g, '\\\\')}'.Replace('\\\\','\\'))
$g.Dispose();$bmp.Dispose()`;
    runPs(ps, 20000);
    return { ok: true, msg: '截图已保存到 ' + out };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiListProcesses(top) {
  try {
    const n = Math.max(1, Math.min(50, Number(top) || 10));
    const ps = `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First ${n} | ForEach-Object { $_.ProcessName + '|' + [math]::Round($_.WorkingSet64/1MB) + 'MB' }`;
    const lines = runPs(ps, 15000).split('\n').filter(Boolean);
    if (!lines.length) return { ok: false, msg: '未获取到进程信息' };
    return { ok: true, msg: '内存占用前 ' + n + ' 的进程：\n' + lines.map(l => l.replace('|', '  ')).join('\n') };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiKillProcess(name, pid) {
  try {
    if (pid) {
      runPs(`Stop-Process -Id ${Number(pid)} -Force -ErrorAction SilentlyContinue`);
      return { ok: true, msg: '已结束进程 PID ' + pid };
    }
    const nm = String(name || '').trim().replace(/\.exe$/i, '');
    if (!nm) return { ok: false, msg: '请提供进程名或 PID' };
    runPs(`Stop-Process -Name "${nm}" -Force -ErrorAction SilentlyContinue`);
    return { ok: true, msg: '已尝试结束进程 ' + nm };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiStartProcess(name) {
  try {
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, msg: '请提供程序名' };
    // 若含路径分隔符或 .exe 视为完整路径，否则按系统命令启动
    const target = /[\\/]|\.exe$/i.test(nm) ? nm : nm + '.exe';
    const { spawn } = require('child_process');
    spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, msg: '已启动 ' + nm };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiCalculate(expr) {
  try {
    const s = String(expr || '').replace(/[×xX]/g, '*').replace(/÷/g, '/').replace(/%/g, '/100').replace(/[^0-9+\-*/().^ ]/g, '');
    if (!s.trim()) return { ok: false, msg: '表达式为空' };
    // 安全求值：用 Function 计算，先做白名单校验（已在上方剔除非法字符）
    const val = Function('"use strict";return (' + s + ')')();
    if (typeof val !== 'number' || !isFinite(val)) return { ok: false, msg: '无法计算该表达式' };
    const r = Math.round(val * 1e10) / 1e10;
    return { ok: true, msg: s + ' = ' + r };
  } catch (e) { return { ok: false, error: '计算失败：' + e.message }; }
}
function aiGetWeather(city) {
  try {
    const c = encodeURIComponent(String(city || '').trim());
    if (!c) return { ok: false, msg: '请提供城市名' };
    shell.openExternal('https://www.baidu.com/s?wd=' + c + '+天气');
    return { ok: true, msg: '已为你打开「' + city + '」的天气查询' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiTranslate(text, target) {
  try {
    const t = encodeURIComponent(String(text || ''));
    if (!t) return { ok: false, msg: '请提供要翻译的文字' };
    const langMap = { en: 'en', zh: 'zh-CN', ja: 'ja', ko: 'ko', fr: 'fr', de: 'de', es: 'es', ru: 'ru', auto: 'auto' };
    const to = langMap[target] || target || 'zh-CN';
    shell.openExternal('https://translate.google.com/?sl=auto&tl=' + to + '&text=' + t);
    return { ok: true, msg: '已打开翻译（目标语言：' + to + '）' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiCountdown(seconds, text) {
  try {
    const s = Math.max(1, Math.round(Number(seconds) || 60));
    const t = String(text || '倒计时结束');
    const id = 'c' + Date.now();
    const timer = setTimeout(() => {
      aiReminders.delete(id);
      new (require('electron').Notification)({ title: '⏱️ 倒计时结束', body: t }).show();
      if (mainWindow) mainWindow.webContents.send('ai-reminder-fired', t);
    }, s * 1000);
    aiReminders.set(id, timer);
    return { ok: true, msg: '倒计时已开始：' + s + ' 秒后提醒你「' + t + '」' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiShutdownTimer(action, minutes) {
  try {
    if (action === 'cancel') {
      runPs('shutdown /a');
      return { ok: true, msg: '已取消定时关机' };
    }
    const m = Math.max(1, Math.round(Number(minutes) || 60));
    const sec = m * 60;
    const flag = action === 'restart' ? '/r' : '/s';
    runPs(`shutdown ${flag} /t ${sec}`);
    const what = action === 'restart' ? '重启' : '关机';
    return { ok: true, msg: '已设定 ' + m + ' 分钟后' + what + '（可随时说"取消关机"）' };
  } catch (e) { return { ok: false, error: e.message }; }
}

// ===== 高频常用功能（第三批） =====
function aiGeneratePassword(length, symbols) {
  try {
    const len = Math.max(8, Math.min(64, Number(length) || 16));
    const lower = 'abcdefghijkmnpqrstuvwxyz'; // 去掉易混淆 l o
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 去掉 I O
    const digits = '23456789';                 // 去掉 0 1
    const syms = '!@#$%^&*()-_=+[]{}';
    let pool = lower + upper + digits;
    if (symbols !== false) pool += syms;
    let pwd = '';
    const bytes = crypto.randomBytes(len * 2);
    for (let i = 0; i < len; i++) pwd += pool[bytes[i] % pool.length];
    // 保证至少包含大小写和数字各一个
    pwd = pwd[0].toUpperCase() + pwd.slice(1);
    if (!/[a-z]/.test(pwd)) pwd = pwd.slice(0, len - 1) + 'a';
    if (!/[0-9]/.test(pwd)) pwd = pwd.slice(0, len - 2) + '3' + pwd[len - 1];
    try { clipboard.writeText(pwd); } catch (e) {}
    return { ok: true, msg: '生成密码（' + len + ' 位）：\n' + pwd + '\n已复制到剪贴板', content: pwd };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiConvertUnit(value, from, to) {
  try {
    const v = Number(value);
    if (isNaN(v)) return { ok: false, msg: '数值无效' };
    const f = String(from || '').trim().toLowerCase();
    const t = String(to || '').trim().toLowerCase();
    // 长度（基准：米）
    const len = { m: 1, km: 1000, cm: 0.01, mm: 0.001, 里: 500, 米: 1, 公里: 1000, 千米: 1000, 厘米: 0.01, 毫米: 0.001, 英尺: 0.3048, 英寸: 0.0254, 英里: 1609.34, 码: 0.9144 };
    // 重量（基准：千克）
    const wt = { kg: 1, g: 0.001, 公斤: 1, 千克: 1, 克: 0.001, 斤: 0.5, 两: 0.05, 吨: 1000, 磅: 0.4536, 盎司: 0.02835, mg: 0.000001 };
    // 面积（基准：平方米）
    const area = { m2: 1, 平方米: 1, 亩: 666.67, 公顷: 10000, 平方千米: 1000000, km2: 1000000, 平方厘米: 0.0001, 平方英尺: 0.0929 };
    // 体积（基准：升）
    const vol = { l: 1, 升: 1, ml: 0.001, 毫升: 0.001, 立方米: 1000, m3: 1000, 加仑: 3.785 };
    // 存储（基准：字节）
    const store = { b: 1, kb: 1024, mb: 1048576, gb: 1073741824, tb: 1099511627776 };
    let table = null;
    if (f in len && t in len) table = len;
    else if (f in wt && t in wt) table = wt;
    else if (f in area && t in area) table = area;
    else if (f in vol && t in vol) table = vol;
    else if (f in store && t in store) table = store;
    // 温度单独处理
    const temp = { c: 'c', 摄氏度: 'c', 摄氏: 'c', f: 'f', 华氏度: 'f', 华氏: 'f', k: 'k', 开尔文: 'k' };
    if (f in temp && t in temp) {
      let c;
      const fc = temp[f], tc = temp[t];
      if (fc === 'c') c = v;
      else if (fc === 'f') c = (v - 32) * 5 / 9;
      else c = v - 273.15;
      let out;
      if (tc === 'c') out = c;
      else if (tc === 'f') out = c * 9 / 5 + 32;
      else out = c + 273.15;
      return { ok: true, msg: v + ' ' + from + ' = ' + Math.round(out * 100) / 100 + ' ' + to };
    }
    if (!table) return { ok: false, msg: '不支持的单位，支持：长度/重量/温度/面积/体积/存储' };
    const result = v * table[f] / table[t];
    return { ok: true, msg: v + ' ' + from + ' = ' + Math.round(result * 10000) / 10000 + ' ' + to };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiRandomPick(kind, min, max, options) {
  try {
    const k = String(kind || '');
    if (k === 'dice') return { ok: true, msg: '🎲 掷出：' + (1 + Math.floor(Math.random() * 6)) };
    if (k === 'coin') return { ok: true, msg: '🪙 ' + (Math.random() < 0.5 ? '正面' : '反面') };
    if (k === 'number') {
      const a = Number(min) || 1, b = Number(max) || 100;
      const lo = Math.min(a, b), hi = Math.max(a, b);
      return { ok: true, msg: '随机数：' + Math.floor(Math.random() * (hi - lo + 1) + lo) };
    }
    if (k === 'pick') {
      const opts = String(options || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
      if (!opts.length) return { ok: false, msg: '请提供候选项' };
      return { ok: true, msg: '我帮你选：' + opts[Math.floor(Math.random() * opts.length)] + ' 🎯' };
    }
    return { ok: false, msg: '未知随机类型' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiMakeQrcode(text, savePath) {
  try {
    const data = String(text || '');
    if (!data) return { ok: false, msg: '二维码内容为空' };
    const out = savePath ? String(savePath) : path.join(app.getPath('desktop'), '二维码.png');
    // 用在线 QR 服务生成（无第三方本地依赖）；失败则降级为文本提示
    const qrUrl = 'https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=' + encodeURIComponent(data);
    const dst = out.replace(/\\/g, '/');
    const ps = `[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; (New-Object System.Net.WebClient).DownloadFile('${qrUrl}','${dst}')`;
    const r = runPs(ps, 20000);
    if (r === '') return { ok: false, msg: '二维码生成失败，请检查网络' };
    return { ok: true, msg: '二维码已生成并保存到 ' + out };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiTextTools(action, text) {
  try {
    const s = String(text || '');
    const a = String(action || '');
    if (a === 'count') {
      const chars = s.replace(/\s/g, '').length;
      const lines = s ? s.split('\n').length : 0;
      return { ok: true, msg: '共 ' + s.length + ' 个字符（不含空白 ' + chars + ' 个），' + lines + ' 行' };
    }
    if (a === 'upper') return { ok: true, msg: s.toUpperCase() };
    if (a === 'lower') return { ok: true, msg: s.toLowerCase() };
    if (a === 'reverse') return { ok: true, msg: s.split('').reverse().join('') };
    if (a === 'dedupe') {
      const seen = new Set(); const kept = [];
      s.split('\n').forEach(l => { if (!seen.has(l)) { seen.add(l); kept.push(l); } });
      return { ok: true, msg: '去重后（' + kept.length + ' 行）：\n' + kept.join('\n') };
    }
    if (a === 'trim') return { ok: true, msg: s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() };
    return { ok: false, msg: '未知文本操作' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiPickColor() {
  try {
    const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$p=[System.Windows.Forms.Cursor]::Position
$b=New-Object System.Drawing.Bitmap 1,1
$g=[System.Drawing.Graphics]::FromImage($b)
$g.CopyFromScreen($p,[System.Drawing.Point]::Empty,[System.Drawing.Size]::new(1,1))
$c=$b.GetPixel(0,0)
$g.Dispose();$b.Dispose()
Write-Output ('{0},{1},{2}|#{0:X2}{1:X2}{2:X2}' -f $c.R,$c.G,$c.B)`;
    const r = runPs(ps, 10000);
    if (!r) return { ok: false, msg: '取色失败' };
    const parts = r.split('|');
    const rgb = parts[0], hex = parts[1] || '';
    // 复制 hex 到剪贴板
    if (hex) clipboard.writeText(hex);
    return { ok: true, msg: '取色结果：RGB(' + rgb + ')  ' + hex + '（十六进制已复制到剪贴板）', content: hex };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiPomodoro(minutes, text) {
  try {
    const m = Math.max(1, Math.min(180, Number(minutes) || 25));
    const t = String(text || '专注结束，起来休息一下吧');
    const id = 'p' + Date.now();
    const timer = setTimeout(() => {
      aiReminders.delete(id);
      new (require('electron').Notification)({ title: '🍅 番茄钟结束', body: t }).show();
      if (mainWindow) mainWindow.webContents.send('ai-reminder-fired', t);
    }, m * 60000);
    aiReminders.set(id, timer);
    return { ok: true, msg: '🍅 番茄钟开始：专注 ' + m + ' 分钟（' + t + '），到点会提醒你休息' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function aiConvertCurrency(amount, from, to) {
  try {
    const v = Number(amount);
    if (isNaN(v)) return { ok: false, msg: '金额无效' };
    const f = String(from || '').trim().toUpperCase();
    const t = String(to || '').trim().toUpperCase();
    if (!f || !t) return { ok: false, msg: '请提供货币代码' };
    // 用免费汇率接口（无需 key）
    return new Promise((resolve) => {
      const url = 'https://open.er-api.com/v6/latest/' + f;
      https.get(url, (res) => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => {
          try {
            const j = JSON.parse(body);
            const rate = j.rates && j.rates[t];
            if (!rate) return resolve({ ok: false, msg: '查不到 ' + f + '→' + t + ' 的汇率' });
            const result = v * rate;
            resolve({ ok: true, msg: v + ' ' + f + ' ≈ ' + Math.round(result * 100) / 100 + ' ' + t + '（汇率 1 ' + f + ' = ' + rate + ' ' + t + '）' });
          } catch (e) { resolve({ ok: false, msg: '汇率查询失败' }); }
        });
      }).on('error', () => resolve({ ok: false, msg: '汇率查询失败，请检查网络' }));
    });
  } catch (e) { return { ok: false, error: e.message }; }
}

// AI 工具执行分发
function aiExecTool(action, arg) {
  try {
    if (action === 'open') {
      const name = String(arg || '').toLowerCase();
      // 独立窗口类
      if (name.includes('待办')) { openTodoWindow(); return { ok: true, msg: '已打开待办事项窗口' }; }
      if (name.includes('便签')) { openNoteWindow(); return { ok: true, msg: '已打开便签' }; }
      if (name.includes('markdown') || (name.includes('md') && name.includes('预览'))) { openMdWindow(); return { ok: true, msg: '已打开 Markdown 预览器' }; }
      if (name.includes('标注') || name.includes('教鞭')) { toggleAnnotate(); return { ok: true, msg: '已打开屏幕标注' }; }
      if (/^(ai助手|ai聊天|智能助手|和助手说话|聊天)$/.test(name) || name.includes('ai助手')) { openAiWindow(); return { ok: true, msg: '已打开 AI 助手' }; }
      // 主界面页面类：goto 'page' 或 'pet:sub'
      const goto = (page, label) => { showMainWindow(); if (mainWindow) mainWindow.webContents.send('goto-page', page); return { ok: true, msg: '已打开' + label }; };
      const pageMap = [
        ['监控', 'monitor', '系统监控'], ['系统信息', 'monitor', '系统监控'],
        ['工具市场', 'toolmarket', '工具商店'], ['工具商店', 'toolmarket', '工具商店'], ['模型市场', 'market', '模型市场'],
        ['工具类', 'tools', '我的工具'], ['我的工具', 'tools', '我的工具'], ['桌面整理', 'desktop', '桌面整理'],
        ['设置', 'settings', '设置'],
        ['像素寻宝', 'pet:quest', '像素寻宝'], ['寻宝', 'pet:quest', '像素寻宝'], ['游戏', 'pet:quest', '像素寻宝'],
        ['成长档案', 'pet:growth', '成长档案'], ['修炼', 'pet:growth', '成长档案'], ['境界', 'pet:growth', '成长档案'],
        ['角色管理', 'pet:models', '角色管理'], ['金币商店', 'pet:shop', '金币商店'], ['商店', 'pet:shop', '金币商店'],
        ['背包', 'pet:bag', '我的背包'], ['装扮', 'pet:dress', '装扮评分'], ['打工', 'pet:work', '打工中心'],
        ['助手系统', 'pet', '桌面助手'], ['助手页', 'pet', '桌面助手'], ['桌面助手', 'pet', '桌面助手']
      ];
      for (const [kw, page, label] of pageMap) if (name.includes(kw)) return goto(page, label);
      // 按名字搜工具
      const tools = scanTools(getToolsDir()).categories.flatMap(c => c.tools);
      const t = tools.find(x => x.name && x.name.toLowerCase().includes(name));
      if (t) return launchTool(t);
      return { ok: false, msg: '没找到叫「' + arg + '」的工具。可打开：待办、便签、AI助手、屏幕标注、系统监控、工具商店、模型市场、设置、像素寻宝、成长档案、角色管理、金币商店、背包、装扮评分、打工中心' };
    }
    if (action === 'model') {
      const name = String(arg || '');
      const found = Object.keys(MODEL_NAMES).find(k => k.toLowerCase() === name.toLowerCase() || (MODEL_NAMES[k] || '').toLowerCase() === name.toLowerCase());
      if (found) { setLive2dModel(found); return { ok: true, msg: '已切换到 ' + (MODEL_NAMES[found] || found) }; }
      return { ok: false, msg: '没找到角色「' + arg + '」' };
    }
    if (action === 'memory') return aiOptimizeMemory();
    if (action === 'mode') {
      if (arg === 'show') { showMainWindow(); return { ok: true, msg: '已显示主界面' }; }
      if (arg === 'hide') { if (mainWindow) mainWindow.hide(); return { ok: true, msg: '已隐藏主界面' }; }
      if (arg === 'ball') { if (mainWindow) mainWindow.hide(); showBall(); return { ok: true, msg: '已收起到悬浮球' }; }
    }
    // ===== 桌面系统能力 =====
    if (action === 'volume') return aiSetVolume(arg, arguments[2]);
    if (action === 'lock') return aiLockScreen();
    if (action === 'openurl') return aiOpenUrl(arg);
    if (action === 'openfolder') return aiOpenFolder(arg);
    if (action === 'reminder') return aiSetReminder(arg, arguments[2]);
    if (action === 'clipboard') return arg === 'write' ? aiWriteClipboard(arguments[2]) : aiReadClipboard();
    if (action === 'disk') return aiGetDiskSpace();
    if (action === 'network') return aiGetNetworkInfo();
    if (action === 'todo') return aiAddTodo(arg);
    if (action === 'search') return aiSearchWeb(arg);
    // ===== 扩展桌面能力（第二批） =====
    if (action === 'sysinfo') return aiGetSystemInfo();
    if (action === 'battery') return aiGetBattery();
    if (action === 'listfiles') return aiListFiles(arg);
    if (action === 'emptytrash') return aiEmptyTrash();
    if (action === 'screenshot') return aiTakeScreenshot(arg);
    if (action === 'pslist') return aiListProcesses(arg);
    if (action === 'kill') return aiKillProcess(arg, arguments[2]);
    if (action === 'startproc') return aiStartProcess(arg);
    if (action === 'calc') return aiCalculate(arg);
    if (action === 'weather') return aiGetWeather(arg);
    if (action === 'translate') return aiTranslate(arg, arguments[2]);
    if (action === 'countdown') return aiCountdown(arg, arguments[2]);
    if (action === 'shutdown') return aiShutdownTimer(arg, arguments[2]);
    // ===== 高频常用功能（第三批） =====
    if (action === 'genpwd') return aiGeneratePassword(arg, arguments[2]);
    if (action === 'convert') return aiConvertUnit(arg, arguments[2], arguments[3]);
    if (action === 'random') return aiRandomPick(arg, arguments[2], arguments[3], arguments[4]);
    if (action === 'qrcode') return aiMakeQrcode(arg, arguments[2]);
    if (action === 'texttool') return aiTextTools(arg, arguments[2]);
    if (action === 'pickcolor') return aiPickColor();
    if (action === 'pomodoro') return aiPomodoro(arg, arguments[2]);
    if (action === 'currency') return aiConvertCurrency(arg, arguments[2], arguments[3]);
    if (action === 'issuerecord') return aiRecordIssue(arg, arguments[2], arguments[3], arguments[4], arguments[5], arguments[6]);
    if (action === 'issuesearch') return aiSearchIssues(arg, arguments[2]);
    if (action === 'issuelist') return aiListIssues();
    if (action === 'notesave') return noteStore.add({ title: arg, content: arguments[2], tags: arguments[3], category: arguments[4], source: 'AI助手' });
    if (action === 'notesearch') return noteStore.search(arg, arguments[2]);
    if (action === 'notelist') return noteStore.categories();
    if (action === 'issuecategories') return issueCategories();
    if (action === 'issueadd') return issueAdd(arg);
    if (action === 'issueupdate') return issueUpdate(arg, arguments[2]);
    if (action === 'issuedelete') return issueDelete(arg);
    return { ok: false, msg: '未知操作' };
  } catch (e) { return { ok: false, error: e.message }; }
}

const ai = createAssistant({
  getConfig: () => aiConfig,
  saveConfig: () => saveSettings(),
  getMemory: () => aiMemory,
  setMemory: (k, v) => { aiMemory[k] = v; saveSettings(); },
  deleteMemory: (k) => { delete aiMemory[k]; saveSettings(); },
  getStatus: aiGetStatus,
  execTool: aiExecTool,
  onAction: (name, args, result) => { console.log('[AI工具]', name, JSON.stringify(args), JSON.stringify(result)); },
  // 对话历史持久化：重启软件不丢记忆
  loadHistory: () => aiHistory,
  saveHistory: (h) => { aiHistory = h; saveSettings(); },
  loadSessions: () => aiSessionsSaved,
  saveSessions: (ss) => { aiSessionsSaved = ss; saveSettings(); }
});
ipcMain.handle('ai-chat', (e, text) => ai.chat(text));
// ===== 故障速查本 IPC（面板用）=====
ipcMain.handle('issue-list', () => issueList());
ipcMain.handle('issue-search', (e, q, cat) => issueSearch(q, cat));
ipcMain.handle('issue-categories', () => issueCategories());
ipcMain.handle('issue-add', (e, data) => issueAdd(data));
ipcMain.handle('issue-update', (e, id, patch) => issueUpdate(id, patch));
ipcMain.handle('issue-delete', (e, id) => issueDelete(id));
// ===== AI 知识笔记 IPC（自动分类保存 + 全文检索）=====
ipcMain.handle('note-search', (e, q, cat) => noteStore.search(q, cat));
ipcMain.handle('note-add', (e, data) => noteStore.add(data));
ipcMain.handle('note-update', (e, id, patch) => noteStore.update(id, patch));
ipcMain.handle('note-delete', (e, id) => noteStore.remove(id));
ipcMain.handle('note-categories', () => noteStore.categories());
// 流式聊天：通过事件推送增量内容到渲染层
ipcMain.handle('ai-chat-stream', (e, text) => {
  return new Promise((resolve) => {
    const wc = e.sender;
    let aborted = false, stream = null, settled = false;
    // 兜底：无论任何原因，30 秒内必须结束，绝不把渲染层永久卡在 busy
    const guard = setTimeout(() => {
      if (settled) return;
      settled = true; aborted = true;
      try { if (stream && stream.abort) stream.abort(); } catch (_) {}
      try { wc.send('ai-stream-done', fullSoFar || '（响应超时，请重试）'); } catch (_) {}
      resolve({ ok: false, error: '响应超时' });
    }, 30000);
    let fullSoFar = '';
    const done = (payload, kind) => {
      if (settled) return;
      settled = true; clearTimeout(guard);
      try { wc.send(kind, payload); } catch (_) {}
      resolve({ ok: kind !== 'ai-stream-error', answer: payload });
    };
    // 配置缺失：立即报错，不挂起
    if (!aiConfig || !aiConfig.apiKey || !aiConfig.model) {
      done('未配置 AI 接口。请点右上角「⚙️ 设置」填写 API 地址和 Key。', 'ai-stream-error');
      return;
    }
    try {
      stream = ai.chatStream(
        { model: aiConfig.model, messages: [{ role: 'user', content: Array.isArray(text) ? text : String(text) }], temperature: 0.7 },
        (delta) => { if (!aborted) { fullSoFar += delta; wc.send('ai-stream-delta', delta); } },
        (full) => { if (!aborted) done(full || fullSoFar, 'ai-stream-done'); },
        (err) => { if (!aborted) done('😵 ' + (err.message || err), 'ai-stream-error'); },
        (p) => { if (!aborted) { try { wc.send('ai-stream-progress', p); } catch (_) {} } }
      );
    } catch (e) {
      done('😵 ' + (e.message || '启动失败'), 'ai-stream-error');
      return;
    }
    // 支持停止：必须补发 done 事件，否则渲染层 busy 永远不解除（曾导致卡死）
    ipcMain.once('ai-stream-stop', () => {
      if (settled) return;
      aborted = true;
      try { if (stream && stream.abort) stream.abort(); } catch (_) {}
      done(fullSoFar || '（已停止）', 'ai-stream-done');
    });
  });
});
ipcMain.handle('ai-config', () => aiConfig);
ipcMain.handle('ai-config-set', (e, cfg) => { aiConfig = Object.assign(aiConfig, cfg || {}); if (aiConfig.historyLimit) ai.setHistoryLimit(aiConfig.historyLimit); saveSettings(); return { ok: true }; });
// ===== AI 历史配置：保存多套，随时切换 =====
ipcMain.handle('ai-configs-list', () => ({ ok: true, configs: aiConfigs.map(c => ({ name: c.name, model: c.model, baseUrl: c.baseUrl, contextSize: c.contextSize || 8192 })) }));
ipcMain.handle('ai-config-save', (e, name) => {
  const nm = String(name || '').trim();
  if (!nm) return { ok: false, msg: '请填配置名称' };
  const snap = { name: nm, baseUrl: aiConfig.baseUrl || '', apiKey: aiConfig.apiKey || '', model: aiConfig.model || '', systemPrompt: aiConfig.systemPrompt || '', contextSize: aiConfig.contextSize || 8192, historyLimit: aiConfig.historyLimit || 400 };
  const idx = aiConfigs.findIndex(c => c.name === nm);
  if (idx >= 0) aiConfigs[idx] = snap; else aiConfigs.push(snap);
  if (aiConfigs.length > 10) aiConfigs.shift();
  saveSettings();
  return { ok: true, msg: '已保存配置：' + nm, name: nm };
});
ipcMain.handle('ai-config-load', (e, name) => {
  const c = aiConfigs.find(x => x.name === name);
  if (!c) return { ok: false, msg: '没找到配置：' + name };
  aiConfig = Object.assign({}, c);
  if (aiConfig.historyLimit) ai.setHistoryLimit(aiConfig.historyLimit);
  saveSettings();
  return { ok: true, msg: '已切换到：' + name, config: aiConfig };
});
ipcMain.handle('ai-config-delete', (e, name) => {
  const n = aiConfigs.length;
  aiConfigs = aiConfigs.filter(x => x.name !== name);
  saveSettings();
  return { ok: true, msg: aiConfigs.length < n ? '已删除：' + name : '没找到配置' };
});
ipcMain.handle('ai-test', () => ai.testConfig());
ipcMain.handle('ai-models', (e, cfg) => ai.listModels(cfg));
ipcMain.handle('ai-clear', () => { ai.clearHistory(); return { ok: true }; });
ipcMain.handle('ai-context-stats', () => ai.getContextStats());
ipcMain.handle('ai-context-compress', (e, keepRecent) => ai.compressHistory(keepRecent));
ipcMain.handle('ai-memory', () => aiMemory);
ipcMain.handle('ai-memory-set', (e, k, v) => { aiMemory[k] = v; saveSettings(); return { ok: true }; });
ipcMain.handle('ai-memory-del', (e, k) => { delete aiMemory[k]; saveSettings(); return { ok: true }; });
ipcMain.handle('ai-history', () => ai.getHistory());
ipcMain.handle('ai-sessions', () => ai.listSessions());
ipcMain.handle('ai-session-new', (e, name, group) => ai.newSession(name, group));
ipcMain.handle('ai-session-current', () => ({ id: ai.currentSession() }));
// 从自动备份恢复会话（用户手动触发）
ipcMain.handle('ai-restore-backup', () => {
  try {
    const bakPath = SETTINGS + '.autobak';
    if (!fs.existsSync(bakPath)) return { ok: false, error: '没有找到会话备份（还没有产生过备份）' };
    const b = JSON.parse(fs.readFileSync(bakPath, 'utf-8'));
    const bs = b && b.aiSessionsSaved;
    if (!bs || !Array.isArray(bs.sessions) || !bs.sessions.length) return { ok: false, error: '备份里没有会话数据' };
    aiSessionsSaved = bs;
    if (Array.isArray(b.aiHistory) && b.aiHistory.length) aiHistory = b.aiHistory;
    saveSettings();
    // 会话在 ai 实例内存里，需重启才能加载恢复的数据
    setTimeout(() => { try { app.relaunch(); app.exit(0); } catch (e) {} }, 600);
    return { ok: true, count: bs.sessions.length };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('ai-group-list', () => ai.listGroups());
ipcMain.handle('ai-group-add', (e, name) => ai.addGroup(name));
ipcMain.handle('ai-group-rename', (e, oldName, newName) => ai.renameGroup(oldName, newName));
ipcMain.handle('ai-group-del', (e, name) => ai.deleteGroup(name));
ipcMain.handle('ai-session-switch', (e, id) => ai.switchSession(id));
ipcMain.handle('ai-session-rename', (e, id, name, group) => ai.renameSession(id, name, group));
ipcMain.handle('ai-session-del', (e, id) => ai.deleteSession(id));
ipcMain.handle('ai-open', () => { openAiWindow(); return { ok: true }; });
ipcMain.handle('ai-toggle', () => { toggleAiWindow(); return { ok: true }; });
ipcMain.handle('note-load', () => noteText);
ipcMain.on('note-close', () => { if (noteWindow && !noteWindow.isDestroyed()) noteWindow.hide(); });
ipcMain.on('note-drag', (event, dx, dy) => {
  if (!noteWindow || noteWindow.isDestroyed()) return;
  const [x, y] = noteWindow.getPosition();
  noteWindow.setPosition(x + dx, y + dy);
});
ipcMain.handle('note-save', (event, text) => { noteText = text; saveSettings(); return { ok: true }; });
ipcMain.handle('sys-snapshot', () => ({ snap: sysSnapshot(), history: _sysHistory }));
ipcMain.on('open-monitor', () => { if (monitorWindow && !monitorWindow.isDestroyed()) { monitorWindow.show(); monitorWindow.focus(); } });
ipcMain.handle('pet-state', () => { const st = petState(); return { ...st, title: affectionTitle(st.affection), moodLabel: moodLabel(st.mood), energyLabel: st.energy >= 70 ? '精力充沛' : st.energy >= 40 ? '有点累' : '筋疲力尽' }; });
ipcMain.handle('pet-interact', (event, kind, arg) => petInteract(kind, arg));
ipcMain.handle('pet-foods', () => FOODS);
ipcMain.handle('pet-outfits', () => OUTFITS);
ipcMain.handle('fav-list', () => favoritesList());
ipcMain.handle('fav-toggle', (event, name) => { const on = toggleFavorite(name); return { on, list: favoritesList() }; });
ipcMain.handle('fav-is', (event, name) => isFavorite(name));
ipcMain.handle('group-models', (event, g) => (switchGroups[g] || []).slice());
ipcMain.handle('switch-sources', () => switchSources());
ipcMain.handle('switch-set-source', (event, g) => {
  switchGroup = g || ''; saveSettings(); refreshTray(); return switchSources();
});
ipcMain.handle('switch-group-save', (event, args) => {
  const { name, models } = args || {};
  if (!name || typeof name !== 'string') return { ok: false, error: '分组名不能为空' };
  switchGroups[name] = (models || []).filter(n => !!findModelFile(n));
  saveSettings(); refreshTray(); return { ok: true, groups: Object.keys(switchGroups) };
});
ipcMain.handle('switch-group-rename', (event, args) => {
  const { oldName, newName } = args || {};
  if (!oldName || !newName || !newName.trim()) return { ok:false, error:'名称不能为空' };
  const nn = newName.trim();
  if (!switchGroups[oldName]) return { ok:false, error:'原分组不存在' };
  if (nn !== oldName && switchGroups[nn]) return { ok:false, error:'分组名已存在' };
  if (nn === oldName) return { ok:true };
  switchGroups[nn] = switchGroups[oldName];
  delete switchGroups[oldName];
  if (switchGroup === oldName) switchGroup = nn;
  saveSettings(); refreshTray(); return { ok:true };
});
ipcMain.handle('switch-group-delete', (event, name) => {
  delete switchGroups[name];
  if (switchGroup === name) switchGroup = '';
  saveSettings(); refreshTray(); return { ok: true };
});
ipcMain.handle('run-mode', () => ({ mode: petRunMode, interval: switchInterval, group: switchGroup }));
ipcMain.handle('run-mode-set', (event, args) => {
  const { mode, interval } = args || {};
  if (mode === 'fixed' || mode === 'timer') petRunMode = mode;
  if (Number(interval) >= 5) switchInterval = Number(interval);
  saveSettings(); restartSwitchTimer(); refreshTray();
  return { mode: petRunMode, interval: switchInterval };
});
ipcMain.handle('current-model', () => ({ name: live2dModel, display: modelDisplayName(live2dModel) }));
ipcMain.handle('open-picker', () => { openPicker(); return { ok: true }; });
ipcMain.handle('growth', () => {
  const sys = currentSystem();
  const total = MAX_STAGE();
  const stage = Math.min(total, Math.max(1, petGrowth.level));
  const info = stageInfo(stage, sys);
  const curBase = expForStage(stage, sys) || 0;
  const next = stage < total ? expForStage(stage + 1, sys) : null;
  const nextInfo = stage < total ? stageInfo(stage + 1, sys) : null;
  return {
    stage: stage, level: stage,
    realm: info.realm, realmIndex: info.realmIndex, star: info.star,
    starLabel: info.starLabel, name: info.name, color: info.color,
    exp: Math.floor(petGrowth.exp), onlineMs: petGrowth.onlineMs,
    nextExp: next, nextName: nextInfo ? nextInfo.name : null,
    progress: next ? Math.min(1, (petGrowth.exp - curBase) / (next - curBase)) : 1,
    realms: sys.realms, realmColors: sys.realms.map((_, i) => REALM_COLORS[i % REALM_COLORS.length]),
    maxStage: total, system: sys.key, systemName: sys.name, desc: sys.desc,
    stepLabels: sys.steps,
    systems: LEVEL_SYSTEMS.map(s => ({ key: s.key, name: s.name, desc: s.desc })),
    maxExp: MAX_EXP
  };
});
// 切换等级体系：按进度百分比换算阶数（各体系阶数不同，进度保持一致）
ipcMain.handle('set-level-system', (e, key) => {
  const target = LEVEL_SYSTEMS.find(s => s.key === key);
  if (!target) return { ok: false, error: '未知体系' };
  levelSystemKey = key;
  // 用经验反推新体系下的阶数，保证与 growthTick 的 stageForExp(exp) 完全一致
  petGrowth.level = stageForExp(petGrowth.exp, target);
  saveSettings();
  if (ballWindow && !ballWindow.isDestroyed()) {
    ballWindow.webContents.send('level-system-changed', { key, name: target.name });
  }
  return { ok: true, system: key, name: target.name, info: stageInfo(petGrowth.level, target), progress: progressOf(petGrowth.exp) };
});
ipcMain.handle('open-group-manager', () => { openGroupManager(); return { ok: true }; });

ipcMain.handle('get-eye-speed', () => eyeSpeed);
// 助手渲染帧率：0 = 跟随屏幕刷新率（上限 120）
let petFps = 0;
function maxRefreshRate() {
  try {
    const ds = screen.getAllDisplays();
    let m = 0;
    for (const d of ds) { const r = d.refreshRate || 60; if (r > m) m = r; }
    return m || 60;
  } catch (e) { return 60; }
}
function effectivePetFps() {
  if (petFps > 0) return petFps;
  const r = maxRefreshRate();
  return Math.min(120, Math.max(30, Math.round(r)));
}
ipcMain.handle('get-pet-fps', () => ({ mode: petFps, effective: effectivePetFps(), screen: maxRefreshRate() }));
ipcMain.handle('set-pet-fps', (event, v) => {
  petFps = Math.max(0, Math.min(240, Number(v) || 0));
  saveSettings();
  if (ballWindow && !ballWindow.isDestroyed()) ballWindow.webContents.send('pet-fps-changed', effectivePetFps());
  return { ok: true, effective: effectivePetFps() };
});
// ===== 助手设置（设置页统一读写，右键菜单只留高频操作）=====
// ===== 助手待办事项 =====
ipcMain.handle('todo-open', () => { openTodoWindow(); return { ok: true }; });
ipcMain.handle('todo-list', () => todos.slice().sort((a, b) => {
  if (a.done !== b.done) return a.done ? 1 : -1;
  const pw = { high: 0, mid: 1, low: 2 };
  return (pw[a.priority] ?? 1) - (pw[b.priority] ?? 1) || (b.createdAt || 0) - (a.createdAt || 0);
}));
ipcMain.handle('todo-add', (e, text, priority) => {
  const t = String(text || '').trim();
  if (!t) return { ok: false, msg: '待办内容不能为空' };
  const item = { id: Date.now() + '_' + Math.random().toString(36).slice(2, 6), text: t.slice(0, 200), done: false, priority: ['high','mid','low'].includes(priority) ? priority : 'mid', createdAt: Date.now(), doneAt: 0 };
  todos.push(item); saveSettings();
  return { ok: true, item };
});
ipcMain.handle('todo-toggle', (e, id) => {
  const t = todos.find(x => x.id === id);
  if (!t) return { ok: false, msg: '待办不存在' };
  t.done = !t.done;
  t.doneAt = t.done ? Date.now() : 0;
  let reward = 0;
  if (t.done) { reward = t.priority === 'high' ? 10 : (t.priority === 'low' ? 3 : 5); coins += reward; }
  saveSettings();
  return { ok: true, done: t.done, reward };
});
ipcMain.handle('todo-delete', (e, id) => { todos = todos.filter(x => x.id !== id); saveSettings(); return { ok: true }; });
ipcMain.handle('todo-clear-done', () => { const n = todos.filter(x => x.done).length; todos = todos.filter(x => !x.done); saveSettings(); return { ok: true, count: n }; });

ipcMain.handle('annotate-toggle', () => { try { toggleAnnotate(); } catch (e) {} return { ok: true }; });
ipcMain.handle('pet-settings-get', () => ({
  petMode, petTheme, live2dModel, live2dSize, eyeSpeed, followSpeed,
  follow: phys.follow, fps: petFps,
  themes: petThemes(),
  models: live2dModels().map(n => ({ name: n, display: modelDisplayName(n) }))
}));
ipcMain.handle('pet-settings-set', (event, key, value) => {
  try {
    switch (key) {
      case 'eyeSpeed':
        eyeSpeed = value; saveSettings(); refreshTray();
        if (ballWindow && !ballWindow.isDestroyed()) ballWindow.webContents.send('eye-speed-changed', value);
        break;
      case 'follow':
        phys.follow = !!value; saveSettings_follow(phys.follow);
        phys.mode = phys.follow ? 'follow' : 'idle';
        if (ballWindow && !ballWindow.isDestroyed()) ballWindow.webContents.send('ball-fx', phys.follow ? 'happy' : 'idle');
        break;
      case 'followSpeed':
        followSpeed = value; saveSettings(); break;
      case 'petMode':
        setPetMode(value); break;
      case 'petSize':
        setLive2dSize(value); break;
      case 'petTheme':
        setPetTheme(value); break;
      case 'model':
        setLive2dModel(value); break;
      case 'hideBall':
        hideBall(); break;
      case 'throwBall':
        throwBall((Math.random() > 0.5 ? 1 : -1) * (500 + Math.random() * 600), -(600 + Math.random() * 500)); break;
      default: return { ok: false, msg: '未知设置项：' + key };
    }
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.on('ui-theme-set', (event, t) => { if (t === 'dark' || t === 'light') setUiTheme(t); });
ipcMain.on('set-eye-speed', (event, v) => {
  eyeSpeed = v; saveSettings();
  refreshTray();
  if (ballWindow && !ballWindow.isDestroyed()) ballWindow.webContents.send('eye-speed-changed', v);
});
ipcMain.on('ball-hit', (event, hit) => {
  if (!ballWindow || ballWindow.isDestroyed()) return;
  try {
    if (hit) ballWindow.setIgnoreMouseEvents(false);
    else ballWindow.setIgnoreMouseEvents(true, { forward: true });
  } catch (e) {}
});
ipcMain.handle('picker-list', () => {
  const dir = path.join(RES, 'assets', 'live2d', '.thumbs');
  // 读取模型分类配置（干净立绘 / 场景丰富 / 小动物Q版）
  let categories = null;
  try { categories = JSON.parse(fs.readFileSync(path.join(RES, 'assets', 'model-categories.json'), 'utf-8')); } catch (e) {}
  return {
    models: live2dModels().map(n => ({
      name: n, display: modelDisplayName(n),
      thumb: fs.existsSync(path.join(dir, n + '.png')),
      current: n === live2dModel,
      category: (categories && categories.models && categories.models[n]) || 'clean'
    })),
    categoryInfo: categories ? categories.categories : null,
    size: live2dSize
  };
});
ipcMain.on('picker-pick', (event, name) => {
  setLive2dModel(name);
  if (pickerWindow && !pickerWindow.isDestroyed()) pickerWindow.close();
});
ipcMain.on('picker-close', () => { if (pickerWindow) pickerWindow.close(); });
let thumbTarget = null;   // 缩略图生成时临时指定的模型（主进程内存传递，最可靠）
ipcMain.handle('get-live2d-model', (event, askName) => {
  const target = thumbTarget || askName || live2dModel;
  const info = findModelFile(target) || findModelFile('Hiyori');
  if (!info) return { name: target, file: target + '.model3.json', c3: true };
  // 用户下载的模型在 userData 下，不在 renderer 目录里，必须给绝对 file:// URL，
  // 否则前端用相对路径 assets/live2d/... 会 404（模型加载不出来）
  let absPath = null;
  if (info.dir) {
    try {
      absPath = 'file:///' + path.join(info.dir, info.file).replace(/\\/g, '/').replace(/^\/+/, '');
    } catch (e) {}
  }
  // url 编码空格/中文等字符，避免加载失败
  if (absPath) absPath = encodeURI(absPath);
  return { name: info.name, file: info.file, c3: info.c3, user: !!info.user, path: absPath };
});
ipcMain.handle('load-pet-theme', (event, name) => {
  const dir = path.join(PETS_DIR, name);
  let files = [];
  try {
    files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.png')).sort();
  } catch (e) {}
  const pool = files.map(f => path.join(dir, f));
  const idle = path.join(dir, '00.png');
  return { pool, idle: fs.existsSync(idle) ? idle : (pool[0] || '') };
});

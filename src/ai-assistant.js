/* GeekHub AI 助手核心模块
 * 通用 OpenAI 兼容 API（DeepSeek / 通义 / OpenAI / 任何兼容端点）
 * 能力：聊天问答 / 桌面状态感知 / 操作软件 / 长期记忆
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
      description: '获取当前电脑状态：时间、CPU占用、内存占用、运行中的软件列表',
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
  }
];

function createAssistant(ctx) {
  // ctx: { getConfig, saveConfig, getMemory, setMemory, deleteMemory, getStatus, execTool, onAction }
  const history = [];  // {role, content, tool_calls?} 会话历史（不持久化，重启清空）
  const MAX_HISTORY = 40;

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
      return rawRequest({ base, method: 'POST', path, body: JSON.stringify(payload), timeoutMs });
    }).catch(e => { throw new Error(friendlyError(e)); });
  }

  function buildSystemPrompt() {
    const cfg = ctx.getConfig();
    const memory = ctx.getMemory();
    const memText = Object.keys(memory).length
      ? '\n\n【你记住的关于用户的信息】\n' + Object.entries(memory).map(([k, v]) => `- ${k}: ${v}`).join('\n')
      : '';
    return `你是 GeekHub 桌面上 Live2D 助手的「大脑」，一个贴心、聪明、有个性的中文 AI 伙伴。
你不是冷冰冰的客服——你像住在用户桌面上的小伙伴，说话自然、亲切，偶尔带点幽默。
回答简洁（一般 2-5 句话），除非用户要求详细。用中文回答。

你可以调用工具来感知电脑状态、帮用户操作软件、记住重要信息。工具调用要主动但不要滥用。
如果用户问你现在的状态/时间在干嘛，用 get_desktop_status 查真实数据，不要编造。
如果用户让你记住什么，用 remember 工具；让你忘记，用 forget。
用户说"打开XX""切到XX""清理内存"这类要求时，调用相应工具去做，不要只说"好的"。
【重要】用户要求打开 GeekHub 的任何功能（包括待办事项、助手系统里的小页面、右键菜单里的功能、设置页等），都要调用 open_tool 尝试，不要回答"我打不开""我没有这个工具""你得手动点"——你确实有 open_tool 能打开这些！即使不确定名字，也要试着调用一次。${memText}
${cfg.systemPrompt || ''}`;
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
    if (!userText || !String(userText).trim()) return { ok: false, error: '说点什么吧～' };
    const cfg = ctx.getConfig();
    // 快照本轮开始前的历史长度，出错时回滚到这一点，避免半截工具调用污染后续对话
    const histStart = history.length;
    history.push({ role: 'user', content: String(userText) });
    if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);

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
      return { ok: true, answer, usage: resp.usage };
    } catch (e) {
      // 出错时把本轮新增的记录全部回滚，避免污染历史
      history.length = histStart;
      return { ok: false, error: e.message };
    }
  }

  function clearHistory() { history.length = 0; }
  function getHistory() { return history.slice(); }
  function testConfig() {
    return apiRequest({ model: ctx.getConfig().model, messages: [{ role: 'user', content: '回复" ok "两个字母即可' }], max_tokens: 10 }, 20000)
      .then(r => {
        const content = r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
        if (!content) return { ok: false, error: '接口返回为空，请检查模型名是否正确' };
        return { ok: true, reply: content };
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

  return { chat, clearHistory, getHistory, testConfig, listModels, TOOLS };
}

module.exports = { createAssistant, TOOLS };

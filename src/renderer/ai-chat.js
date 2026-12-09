/* AI 助手聊天窗口 - 增强版：流式输出、快捷指令、会话管理、记忆管理、导出 */
(function(){
  'use strict';
  const $ = s => document.querySelector(s);
  const msgs = $('#msgs'), input = $('#input'), sendBtn = $('#btnSend');
  const settings = $('#settings'), statusEl = $('#status');
  let busy = false;
  let lastUserText = '';   // 用于"重新生成"

  if (!window.api) {
    addMsg('assistant', '⚠️ 助手接口未初始化，请重新打开窗口', true);
    return;
  }

  // ===== 消息渲染 =====
  function addMsg(role, text, err) {
    const div = document.createElement('div');
    div.className = 'msg' + (role === 'user' ? ' me' : '');
    const av = document.createElement('div'); av.className = 'avatar'; av.textContent = role === 'user' ? '我' : '🤖';
    const bubble = document.createElement('div'); bubble.className = 'bubble' + (err ? ' err' : '');
    bubble.textContent = text;
    div.appendChild(av); div.appendChild(bubble);
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    return { div, bubble };
  }
  // 添加带操作按钮（复制/重新生成）的助手消息
  function addAssistantMsg() {
    const div = document.createElement('div');
    div.className = 'msg';
    const av = document.createElement('div'); av.className = 'avatar'; av.textContent = '🤖';
    const wrap = document.createElement('div');
    const bubble = document.createElement('div'); bubble.className = 'bubble';
    const meta = document.createElement('div'); meta.className = 'meta';
    const btnCopy = document.createElement('button'); btnCopy.textContent = '复制';
    const btnRegen = document.createElement('button'); btnRegen.textContent = '重新生成';
    const btnStop = document.createElement('button'); btnStop.textContent = '停止'; btnStop.style.display = 'none';
    meta.appendChild(btnCopy); meta.appendChild(btnRegen); meta.appendChild(btnStop);
    wrap.appendChild(bubble); wrap.appendChild(meta);
    div.appendChild(av); div.appendChild(wrap);
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    btnCopy.onclick = () => window.api && window.api.aiMemorySet ? navigator.clipboard.writeText(bubble.textContent) : 0;
    btnRegen.onclick = () => { if (lastUserText) send(lastUserText, true); };
    btnStop.onclick = () => { if (window.api.aiStreamStop) window.api.aiStreamStop(); };
    return { div, bubble, btnCopy, btnRegen, btnStop };
  }

  async function updateStatus() {
    try {
      const cfg = window.api ? await window.api.aiConfig() : null;
      statusEl.textContent = (cfg && cfg.apiKey && cfg.model) ? ('已连接 · ' + cfg.model) : '未配置 · 点设置填写 API';
    } catch (e) { statusEl.textContent = '未配置 · 点设置填写 API'; }
  }

  // ===== 发送（支持流式） =====
  async function send(text, isRegen) {
    if (busy) return;
    if (!text) { text = input.value.trim(); if (!text) return; input.value = ''; }
    lastUserText = text;
    if (!isRegen) addMsg('user', text);
    busy = true; sendBtn.disabled = true; sendBtn.textContent = '停止';
    sendBtn.classList.add('stop');
    const m = addAssistantMsg();
    m.btnStop.style.display = '';
    m.btnRegen.style.display = 'none';

    let full = '';
    let stopped = false;
    const onDelta = (d) => { full += d; m.bubble.textContent = full; msgs.scrollTop = msgs.scrollHeight; };
    const onDone = (f) => { full = f || full; m.bubble.textContent = full || '（无内容）'; finish(); };
    const onErr = (msg) => { m.bubble.textContent = '😵 ' + msg; m.bubble.classList.add('err'); finish(); };
    const finish = () => {
      busy = false; sendBtn.disabled = false; sendBtn.textContent = '发送';
      sendBtn.classList.remove('stop');
      m.btnStop.style.display = 'none';
      m.btnRegen.style.display = '';
      if (full) m.btnCopy.style.display = '';
      input.focus();
    };

    // 优先用流式，失败回退普通
    if (window.api.aiChatStream && window.api.onStreamDelta) {
      window.api.onStreamDelta(onDelta);
      window.api.onStreamDone(onDone);
      window.api.onStreamError(onErr);
      try {
        await window.api.aiChatStream(text);
      } catch (e) { /* 已由事件处理 */ }
    } else {
      // 回退普通模式
      m.bubble.textContent = '思考中…'; m.bubble.classList.add('typing');
      try {
        const r = await window.api.aiChat(text);
        m.bubble.classList.remove('typing');
        if (r.ok) { m.bubble.textContent = r.answer; full = r.answer; }
        else { m.bubble.textContent = '😵 ' + (r.error || '出错了'); m.bubble.classList.add('err'); }
      } catch (e) { m.bubble.classList.remove('typing'); m.bubble.textContent = '😵 ' + (e.message || '出错了'); m.bubble.classList.add('err'); }
      finish();
    }
  }

  sendBtn.onclick = () => { if (busy) { if (window.api.aiStreamStop) window.api.aiStreamStop(); } else send(); };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (busy) { if (window.api.aiStreamStop) window.api.aiStreamStop(); } else send(); }
  });

  $('#btnClear').onclick = async () => {
    if (busy) { addMsg('assistant', '正在思考中，稍等一下再清空～'); return; }
    await window.api.aiClear();
    msgs.innerHTML = '';
    addMsg('assistant', '对话已清空，我们重新开始吧～');
  };

  // ===== 快捷指令栏 =====
  const QUICK = [
    { label: '💻 电脑状态', text: '看一下我电脑现在的状态' },
    { label: '🧹 清理内存', text: '帮我清理一下内存' },
    { label: '🔊 音量', text: '把音量调大' },
    { label: '⏰ 提醒', text: '10分钟后提醒我起来活动一下' },
    { label: '📝 记待办', text: '帮我记一条待办' },
    { label: '📋 读剪贴板', text: '读一下剪贴板里有什么' },
    { label: '🔑 生成密码', text: '帮我生成一个16位强密码' },
    { label: '🎲 掷骰子', text: '帮我掷个骰子' },
    { label: '🪙 抛硬币', text: '抛个硬币' },
    { label: '📐 单位换算', text: '10公里换算成米' },
    { label: '💱 汇率换算', text: '100美元等于多少人民币' },
    { label: '🔢 算数学', text: '帮我算一下 128*15+36' },
    { label: '🌡 温度换算', text: '100华氏度等于多少摄氏度' },
    { label: '🎨 取色', text: '帮我取一下屏幕颜色' },
    { label: '🍅 番茄钟', text: '开始一个25分钟的番茄钟' },
    { label: '🌤 天气', text: '帮我搜一下今天天气' },
    { label: '🔒 锁屏', text: '锁定屏幕' },
    { label: '🎮 打开工具', text: '打开工具商店' }
  ];
  // 默认只显示前 6 个高频指令，其余收起；末尾箭头展开/收起，避免横向滚动条
  const QUICK_SHOW = 6;
  let quickExpanded = false;
  function renderQuick() {
    const qb = $('#quickbar');
    qb.innerHTML = '';
    const visible = quickExpanded ? QUICK : QUICK.slice(0, QUICK_SHOW);
    visible.forEach(q => {
      const b = document.createElement('button');
      b.textContent = q.label;
      b.title = q.text;
      b.onclick = () => { input.value = q.text; input.focus(); };
      qb.appendChild(b);
    });
    if (QUICK.length > QUICK_SHOW) {
      const more = document.createElement('button');
      more.className = 'qb-more' + (quickExpanded ? ' open' : '');
      more.textContent = quickExpanded ? '收起 ▲' : `更多 ${QUICK.length - QUICK_SHOW} ▼`;
      more.title = quickExpanded ? '收起其余快捷指令' : '展开全部快捷指令';
      more.onclick = () => { quickExpanded = !quickExpanded; renderQuick(); };
      qb.appendChild(more);
    }
  }

  // ===== 会话管理 =====
  async function renderSessions() {
    let list = [];
    try { list = (await window.api.aiSessions()) || []; } catch (e) {}
    const el = $('#sessionList');
    el.innerHTML = '';
    list.forEach(s => {
      const div = document.createElement('div');
      div.className = 's-item';
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = s.name;
      const del = document.createElement('span'); del.className = 'del'; del.textContent = '✕';
      del.onclick = async (ev) => { ev.stopPropagation(); await window.api.aiSessionDel(s.id); renderSessions(); };
      div.appendChild(nm); div.appendChild(del);
      div.onclick = async () => {
        await window.api.aiSessionSwitch(s.id);
        const r = await window.api.aiSessionSwitch(s.id);
        msgs.innerHTML = '';
        (r.history || []).forEach(h => addMsg(h.role === 'user' ? 'user' : 'assistant', h.content));
        document.querySelectorAll('.s-item').forEach(x => x.classList.remove('active'));
        div.classList.add('active');
      };
      el.appendChild(div);
    });
  }
  $('#btnToggleSession').onclick = () => { $('#sessions').classList.toggle('open'); };
  $('#btnNewSession').onclick = async () => {
    await window.api.aiClear();
    msgs.innerHTML = '';
    addMsg('assistant', '新会话开始，有什么可以帮你的？');
    renderSessions();
  };

  // ===== 记忆管理 =====
  async function renderMemory() {
    let mem = {};
    try { mem = (await window.api.aiMemory()) || {}; } catch (e) {}
    const el = $('#memList');
    el.innerHTML = '';
    const keys = Object.keys(mem);
    if (!keys.length) { el.innerHTML = '<p style="font-size:12px;color:var(--muted)">还没有任何记忆</p>'; }
    keys.forEach(k => {
      const div = document.createElement('div'); div.className = 'mem-item';
      const kEl = document.createElement('span'); kEl.className = 'k'; kEl.textContent = k;
      const vEl = document.createElement('span'); vEl.className = 'v'; vEl.textContent = mem[k];
      const x = document.createElement('span'); x.className = 'x'; x.textContent = '✕';
      x.onclick = async () => { await window.api.aiMemoryDel(k); renderMemory(); };
      div.appendChild(kEl); div.appendChild(vEl); div.appendChild(x);
      el.appendChild(div);
    });
  }
  $('#btnMemory').onclick = async () => { renderMemory(); $('#memoryPanel').classList.add('show'); };
  $('#btnMemClose').onclick = () => $('#memoryPanel').classList.remove('show');
  $('#btnMemAdd').onclick = async () => {
    const k = $('#memKey').value.trim(), v = $('#memVal').value.trim();
    if (!k || !v) return;
    await window.api.aiMemorySet(k, v);
    $('#memKey').value = ''; $('#memVal').value = '';
    renderMemory();
  };

  // ===== 导出对话 =====
  $('#btnExport').onclick = () => {
    const items = [...msgs.querySelectorAll('.msg')].map(m => {
      const role = m.classList.contains('me') ? '我' : '助手';
      const bubble = m.querySelector('.bubble');
      return role + '：' + (bubble ? bubble.textContent : '');
    });
    if (!items.length) { addMsg('assistant', '还没有对话内容可导出'); return; }
    const text = items.join('\n\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'AI助手对话_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.txt';
    a.click();
  };

  // ===== 设置面板 =====
  async function openSettings() {
    let cfg = {};
    try { cfg = (await window.api.aiConfig()) || {}; } catch (e) {}
    $('#cfgUrl').value = cfg.baseUrl || '';
    $('#cfgKey').value = cfg.apiKey || '';
    $('#cfgModel').value = cfg.model || '';
    $('#cfgPrompt').value = cfg.systemPrompt || '';
    $('#testResult').textContent = '';
    settings.classList.add('show');
  }
  $('#btnSettings').onclick = openSettings;
  $('#btnCancel').onclick = () => settings.classList.remove('show');
  document.querySelectorAll('.presets button').forEach(b => b.onclick = () => {
    $('#cfgUrl').value = b.dataset.url;
    $('#cfgModel').value = b.dataset.model;
  });
  $('#btnSave').onclick = async () => {
    const cfg = {
      baseUrl: $('#cfgUrl').value.trim(),
      apiKey: $('#cfgKey').value.trim(),
      model: $('#cfgModel').value.trim(),
      systemPrompt: $('#cfgPrompt').value.trim()
    };
    await window.api.aiConfigSet(cfg);
    settings.classList.remove('show');
    updateStatus();
    addMsg('assistant', '设置已保存，现在可以聊天啦～');
  };
  // ===== 模型自定义下拉（完整显示，不受输入值过滤）=====
  let fetchedModels = [];
  function renderModelMenu() {
    const menu = $('#modelList');
    if (!fetchedModels.length) {
      menu.innerHTML = '<div class="empty">点「获取模型」拉取列表</div>';
      return;
    }
    const cur = $('#cfgModel').value.trim();
    menu.innerHTML = fetchedModels.map(m => {
      const safe = String(m).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `<div class="mi${m === cur ? ' active' : ''}" data-model="${safe}">${safe}</div>`;
    }).join('');
    menu.querySelectorAll('.mi').forEach(el => {
      el.onclick = () => {
        $('#cfgModel').value = el.dataset.model;
        menu.classList.remove('show');
      };
    });
  }
  renderModelMenu();
  $('#btnModelDrop').onclick = (e) => {
    e.stopPropagation();
    renderModelMenu();
    $('#modelList').classList.toggle('show');
  };
  document.addEventListener('click', (e) => {
    if (!$('#modelList').contains(e.target) && e.target !== $('#btnModelDrop')) {
      $('#modelList').classList.remove('show');
    }
  });

  $('#btnModels').onclick = async () => {
    const cfg = { baseUrl: $('#cfgUrl').value.trim(), apiKey: $('#cfgKey').value.trim() };
    if (!cfg.baseUrl || !cfg.apiKey) { $('#testResult').textContent = '❌ 请先填 API 地址和 Key'; return; }
    $('#testResult').textContent = '正在获取模型列表…';
    $('#btnModels').disabled = true;
    try {
      const r = await window.api.aiModels(cfg);
      if (r.ok && r.models && r.models.length) {
        fetchedModels = r.models.slice();
        renderModelMenu();
        $('#testResult').textContent = `✅ 找到 ${r.models.length} 个模型，点输入框右侧 ▼ 查看`;
        if (!r.models.includes($('#cfgModel').value.trim())) $('#cfgModel').value = r.models[0];
      } else { $('#testResult').textContent = '❌ ' + (r.error || '没有获取到模型'); }
    } catch (e) { $('#testResult').textContent = '❌ ' + e.message; }
    $('#btnModels').disabled = false;
  };
  $('#btnTest').onclick = async () => {
    const cfg = {
      baseUrl: $('#cfgUrl').value.trim(), apiKey: $('#cfgKey').value.trim(),
      model: $('#cfgModel').value.trim(), systemPrompt: $('#cfgPrompt').value.trim()
    };
    await window.api.aiConfigSet(cfg);
    $('#testResult').textContent = '测试中…';
    const r = await window.api.aiTest();
    $('#testResult').textContent = r.ok ? ('✅ 连接成功：' + r.reply) : ('❌ ' + r.error);
    updateStatus();
  };

  // ===== 初始化 =====
  updateStatus();
  renderQuick();
  renderSessions();
  addMsg('assistant', '嗨！我是你的桌面助手 🤖\n我能陪你聊天、查电脑状态、打开工具、记住你说的话。\n\n现在我还能：调音量、锁屏、设提醒、记待办、读写剪贴板、查磁盘/网络、打开网址/文件夹、搜索网页、生成密码、单位换算、随机决策、生成二维码、文本处理、屏幕取色、番茄钟、汇率换算…… 点下方快捷指令试试～\n\n第一次使用点右上角「设置」填一下 AI 接口。');
})();

/* AI 助手聊天窗口 */
(function(){
  'use strict';
  const $ = s => document.querySelector(s);
  const msgs = $('#msgs'), input = $('#input'), sendBtn = $('#btnSend');
  const settings = $('#settings'), statusEl = $('#status');
  let busy = false;

  // 防御：preload 未注入（异常环境）时避免直接抛错
  if (!window.api) {
    addMsg('assistant', '⚠️ 助手接口未初始化，请重新打开窗口', true);
    return;
  }

  function addMsg(role, text, err) {
    const div = document.createElement('div');
    div.className = 'msg' + (role === 'user' ? ' me' : '');
    const av = document.createElement('div'); av.className = 'avatar'; av.textContent = role === 'user' ? '我' : '🤖';
    const bubble = document.createElement('div'); bubble.className = 'bubble' + (err ? ' err' : '');
    bubble.textContent = text;
    div.appendChild(av); div.appendChild(bubble);
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    return bubble;
  }

  async function updateStatus() {
    try {
      const cfg = window.api ? await window.api.aiConfig() : null;
      statusEl.textContent = (cfg && cfg.apiKey && cfg.model) ? ('已连接 · ' + cfg.model) : '未配置 · 点设置填写 API';
    } catch (e) { statusEl.textContent = '未配置 · 点设置填写 API'; }
  }

  async function send() {
    if (busy) return;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    addMsg('user', text);
    busy = true; sendBtn.disabled = true;
    const tip = addMsg('assistant', '思考中…');
    tip.classList.add('typing');
    try {
      const r = await window.api.aiChat(text);
      tip.classList.remove('typing');
      if (r.ok) tip.textContent = r.answer;
      else { tip.textContent = '😵 ' + (r.error || '出错了'); tip.classList.add('err'); }
    } catch (e) {
      tip.classList.remove('typing');
      tip.textContent = '😵 ' + (e.message || '出错了'); tip.classList.add('err');
    }
    busy = false; sendBtn.disabled = false;
    input.focus();
  }

  sendBtn.onclick = send;
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });

  $('#btnClear').onclick = async () => {
    if (busy) { addMsg('assistant', '正在思考中，稍等一下再清空～'); return; }
    await window.api.aiClear();
    msgs.innerHTML = '';
    addMsg('assistant', '对话已清空，我们重新开始吧～');
  };

  // 记忆查看（弹出一个简单列表）
  async function showMemory() {
    let mem = {};
    try { mem = (await window.api.aiMemory()) || {}; } catch (e) {}
    const keys = Object.keys(mem);
    if (!keys.length) { addMsg('assistant', '我还没有记住关于你的任何信息。让我「记住XX」我就会存下来～'); return; }
    const list = keys.map(k => `· ${k}：${mem[k]}`).join('\n');
    addMsg('assistant', '📌 我记住的关于你的信息：\n' + list);
  }
  $('#btnMemory').onclick = showMemory;

  // 设置面板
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
  // 获取模型列表（用当前输入框里的值，不要求先保存）
  $('#btnModels').onclick = async () => {
    const cfg = {
      baseUrl: $('#cfgUrl').value.trim(), apiKey: $('#cfgKey').value.trim()
    };
    if (!cfg.baseUrl || !cfg.apiKey) { $('#testResult').textContent = '❌ 请先填 API 地址和 Key'; return; }
    $('#testResult').textContent = '正在获取模型列表…';
    $('#btnModels').disabled = true;
    try {
      const r = await window.api.aiModels(cfg);
      if (r.ok && r.models && r.models.length) {
        $('#modelList').innerHTML = r.models.map(m => `<option value="${m.replace(/"/g, '&quot;')}">`).join('');
        $('#testResult').textContent = `✅ 找到 ${r.models.length} 个模型，点模型名输入框即可选择`;
        // 如果当前模型名不在列表里，自动选第一个
        if (!r.models.includes($('#cfgModel').value.trim())) $('#cfgModel').value = r.models[0];
      } else {
        $('#testResult').textContent = '❌ ' + (r.error || '没有获取到模型');
      }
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

  // 初始化
  updateStatus();
  addMsg('assistant', '嗨！我是你的桌面助手 🤖\n我可以陪你聊天、查电脑状态、帮你打开工具、记住你说的话。\n\n第一次使用点右上角「设置」填一下 AI 接口～');
})();

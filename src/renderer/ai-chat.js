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
    // 多模态 content（含 image_url）→ 渲染图片 + 文字
    if (Array.isArray(text)) {
      let txt = '';
      for (const part of text) {
        if (part.type === 'text') txt += part.text || '';
        else if (part.type === 'image_url') {
          const url = part.image_url && part.image_url.url;
          if (url) { const img = document.createElement('img'); img.className = 'msgimg'; img.src = url; img.onclick = () => window.open(url); bubble.appendChild(img); }
        }
      }
      if (txt) { const span = document.createElement('div'); span.className = 'imgtext'; span.textContent = txt; bubble.appendChild(span); }
    } else bubble.textContent = text;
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

  // ===== 图片附件（选择 / 粘贴 → base64）=====
  let pendingImages = [];   // [{url:'data:image/...;base64,...', name}]
  function renderAttachPreview() {
    const box = $('#attachPreview'); if (!box) return;
    box.innerHTML = '';
    pendingImages.forEach((im, i) => {
      const d = document.createElement('div'); d.className = 'thumb';
      const img = document.createElement('img'); img.src = im.url; img.title = im.name || '';
      const rm = document.createElement('span'); rm.className = 'rm'; rm.textContent = '✕';
      rm.onclick = () => { pendingImages.splice(i, 1); renderAttachPreview(); };
      d.appendChild(img); d.appendChild(rm); box.appendChild(d);
    });
    box.classList.toggle('show', pendingImages.length > 0);
  }
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve({ url: r.result, name: file.name || '图片' });
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }
  async function addImages(files) {
    const imgs = [...files].filter(f => f.type && f.type.startsWith('image/'));
    if (!imgs.length) return;
    // 限制 5 张、每张 5MB，避免撑爆上下文
    for (const f of imgs) {
      if (pendingImages.length >= 5) break;
      if (f.size > 5 * 1024 * 1024) { await uiAlert('图片过大', '「' + (f.name || '图片') + '」超过 5MB，已跳过。'); continue; }
      try { pendingImages.push(await fileToDataUrl(f)); } catch (e) {}
    }
    renderAttachPreview();
    if (input) input.focus();
  }
  if ($('#btnAttach') && $('#fileInput')) {
    $('#btnAttach').onclick = () => $('#fileInput').click();
    $('#fileInput').onchange = (e) => { addImages(e.target.files); e.target.value = ''; };
  }
  // Ctrl+V 粘贴图片
  document.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const it of items) if (it.kind === 'file' && it.type.startsWith('image/')) { const f = it.getAsFile(); if (f) files.push(f); }
    if (files.length) { e.preventDefault(); addImages(files); }
  });

  // ===== 发送（支持流式） =====
  async function send(text, isRegen) {
    if (busy) return;
    const hasImages = pendingImages.length > 0;
    if (!text) { text = input.value.trim(); if (!text && !hasImages) return; input.value = ''; }
    lastUserText = text;
    // 组装多模态 content：文字 + 图片
    let payloadText = text;
    if (hasImages) {
      pendingImages.forEach(im => { lastUserText += ' [图片:' + (im.name || 'image') + ']'; });
      const parts = [];
      if (text) parts.push({ type: 'text', text });
      pendingImages.forEach(im => parts.push({ type: 'image_url', image_url: { url: im.url } }));
      payloadText = parts;
      pendingImages = []; renderAttachPreview();
    }
    if (!isRegen) addMsg('user', payloadText);
    busy = true; sendBtn.disabled = true; sendBtn.textContent = '停止';
    sendBtn.classList.add('stop');
    const m = addAssistantMsg();
    m.btnStop.style.display = '';
    m.btnRegen.style.display = 'none';

    let full = '';
    let finished = false;
    let gotDelta = false;
    // 思考/工具调用阶段显示进度，避免用户以为卡死
    const showProgress = (text) => {
      if (gotDelta || finished) return;
      m.bubble.classList.add('thinking');
      m.bubble.innerHTML = '<span class="spin"></span><span class="think-text"></span>';
      m.bubble.querySelector('.think-text').textContent = text;
    };
    showProgress('正在理解你的问题…');
    const onDelta = (d) => {
      if (!gotDelta) { gotDelta = true; m.bubble.classList.remove('thinking'); }
      full += d; m.bubble.textContent = full; msgs.scrollTop = msgs.scrollHeight;
    };
    const onDone = (f) => {
      // 停止时主进程发的是"（已停止）"占位，保留已生成内容更合理
      if (f && f !== '（已停止）' && f !== '（响应超时，请重试）') full = f;
      m.bubble.classList.remove('thinking');
      m.bubble.textContent = full || '（无内容）';
      finish();
    };
    const onErr = (msg) => { m.bubble.classList.remove('thinking'); m.bubble.textContent = '😵 ' + msg; m.bubble.classList.add('err'); finish(); };
    const finish = () => {
      if (finished) return;
      finished = true; clearTimeout(watchdog);
      busy = false; sendBtn.disabled = false; sendBtn.textContent = '发送';
      sendBtn.classList.remove('stop');
      m.btnStop.style.display = 'none';
      m.btnRegen.style.display = '';
      if (full) m.btnCopy.style.display = '';
      input.focus();
      refreshCtxStat();
    };
    // 渲染层看门狗：35 秒无论如何解除 busy，绝不卡死
    const watchdog = setTimeout(() => {
      m.bubble.classList.remove('thinking');
      if (!full) m.bubble.textContent = '😵 响应超时，请重试或检查网络';
      finish();
    }, 35000);

    // 优先用流式，失败回退普通
    if (window.api.aiChatStream && window.api.onStreamDelta) {
      window.api.onStreamDelta(onDelta);
      window.api.onStreamDone(onDone);
      window.api.onStreamError(onErr);
      if (window.api.onStreamProgress) window.api.onStreamProgress((p) => { if (p && p.text) showProgress(p.text); });
      try {
        await window.api.aiChatStream(payloadText);
      } catch (e) { /* 已由事件处理 */ }
    } else {
      // 回退普通模式
      m.bubble.textContent = '思考中…'; m.bubble.classList.add('typing');
      try {
        const r = await window.api.aiChat(payloadText);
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
    { label: '💻 电脑状态', text: '调用工具查一下这台电脑的实时状态（CPU、内存、运行中的软件）' },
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

  // 快捷指令栏显示/隐藏（默认隐藏，点 ⚡ 展开）
  if ($('#btnQuickToggle')) $('#btnQuickToggle').onclick = () => {
    const qb = $('#quickbar');
    qb.classList.toggle('hidden');
    if (!qb.classList.contains('hidden')) renderQuick();
  };

  // ===== 会话管理 =====
  let currentSessionId = null;
  const collapsedGroups = new Set();  // 折叠的分组名
  async function renderSessions() {
    let list = [];
    try { list = (await window.api.aiSessions()) || []; } catch (e) {}
    const el = $('#sessionList');
    el.innerHTML = '';
    // 按分组归类（分组顺序用独立的 groups 列表，空分组也能显示）
    let groupList = [];
    try { groupList = ((await window.api.aiGroupList()) || []).map(x => x.name || x); } catch (e) {}
    const groups = {};
    list.forEach(s => { const g = s.group || '默认'; (groups[g] = groups[g] || []).push(s); });
    // 合并：groups 列表里有的（含空组）+ 会话里出现的
    const allGroups = [...new Set([...groupList, ...Object.keys(groups)])];
    if (!allGroups.includes('默认')) allGroups.unshift('默认');
    allGroups.forEach(g => {
      const collapsed = collapsedGroups.has(g);
      const gh = document.createElement('div');
      gh.className = 's-group' + (collapsed ? ' collapsed' : '');
      const gt = document.createElement('span'); gt.className = 'g-label';
      gt.textContent = (collapsed ? '▸ ' : '▾ ') + g + (groups[g] ? ' (' + groups[g].length + ')' : '');
      gt.title = collapsed ? '点击展开分组' : '点击折叠分组';
      // 点分组标题：折叠/展开
      gt.onclick = () => { if (collapsedGroups.has(g)) collapsedGroups.delete(g); else collapsedGroups.add(g); renderSessions(); };
      gh.appendChild(gt);
      // 分组操作按钮：右键/点击小按钮弹出明确菜单（改名、删除）——只在非默认组显示
      if (g !== '默认') {
        const gEdit = document.createElement('span');
        gEdit.className = 'g-edit'; gEdit.textContent = '⋯'; gEdit.title = '分组「' + g + '」的操作';
        const showGroupMenu = async () => {
          const act = await uiChoose('分组「' + g + '」', ['重命名分组', '删除分组（会话移回默认）']);
          if (act === 0) {
            const newG = await uiPrompt('重命名分组', '只改分组名，该组会话会跟着移到新名字。其他分组不受影响。', g);
            if (!newG || newG === g) return;
            const r = await window.api.aiGroupRename(g, newG);
            if (r.ok) renderSessions(); else await uiAlert('改名失败', r.error || '未知原因');
          } else if (act === 1) {
            const ok = await uiConfirm('删除分组', '删除分组「' + g + '」？该组会话会移到「默认」，对话内容不会丢。');
            if (!ok) return;
            const r = await window.api.aiGroupDel(g);
            if (r.ok) renderSessions(); else await uiAlert('删除失败', r.error || '未知原因');
          }
        };
        gEdit.onclick = (ev) => { ev.stopPropagation(); showGroupMenu(); };
        gh.appendChild(gEdit);
      }
      el.appendChild(gh);
      if (collapsed) return;  // 折叠：不渲染该组会话项
      (groups[g] || []).forEach(s => {
        const div = document.createElement('div');
        div.className = 's-item' + (s.id === currentSessionId ? ' active' : '');
        const nm = document.createElement('span'); nm.className = 'nm';
        nm.textContent = s.name + (s.count ? ' (' + s.count + ')' : '');
        // 会话改名（独立）
        const edit = document.createElement('span'); edit.className = 'act edit'; edit.textContent = '✎';
        edit.title = '重命名会话';
        edit.onclick = async (ev) => {
          ev.stopPropagation();
          const newName = await uiPrompt('重命名会话', '当前名称：' + s.name, s.name);
          if (!newName || newName === s.name) return;
          await window.api.aiSessionRename(s.id, newName, s.group || '默认');
          renderSessions();
        };
        // 改会话所属分组（独立）
        const move = document.createElement('span'); move.className = 'act move'; move.textContent = '📁';
        move.title = '移动到分组（可直接输入新分组名）';
        move.onclick = async (ev) => {
          ev.stopPropagation();
          const existing = [...new Set(list.map(x => x.group || '默认'))].filter(x => x !== (s.group || '默认'));
          const newG = await uiPrompt('移动会话到分组',
            '当前分组：' + (s.group || '默认') + '\n现有分组：' + (existing.join('、') || '无') + '\n\n输入分组名（可填新的）',
            s.group || '默认');
          if (!newG || newG === (s.group || '默认')) return;
          await window.api.aiSessionRename(s.id, s.name, newG);
          renderSessions();
        };
        const del = document.createElement('span'); del.className = 'act del'; del.textContent = '✕';
        del.onclick = async (ev) => {
          ev.stopPropagation();
          if (!await uiConfirm('删除会话', '确定删除「' + s.name + '」？此操作不可恢复。')) return;
          await window.api.aiSessionDel(s.id);
          if (currentSessionId === s.id) { msgs.innerHTML = ''; currentSessionId = null; refreshCtxStat(); }
          renderSessions();
        };
        div.appendChild(nm); div.appendChild(edit); div.appendChild(move); div.appendChild(del);
        div.onclick = async () => {
          const r = await window.api.aiSessionSwitch(s.id);  // 只调一次
          if (!r.ok) return;
          currentSessionId = s.id;
          msgs.innerHTML = '';
          (r.history || []).forEach(h => addMsg(h.role === 'user' ? 'user' : 'assistant', h.content));
          document.querySelectorAll('.s-item').forEach(x => x.classList.remove('active'));
          div.classList.add('active');
          refreshCtxStat();  // 切换会话后同步刷新顶部上下文条数
        };
        el.appendChild(div);
      });
    });
  }
  $('#btnToggleSession').onclick = () => { $('#sessions').classList.toggle('open'); };
  if ($('#btnRestore')) $('#btnRestore').onclick = async () => {
    const ok = await uiConfirm('恢复会话备份',
      '从最近的自动备份恢复会话？\n\n当前会话会被备份里的版本替换，恢复后软件会自动重启。确定继续？');
    if (!ok) return;
    const r = await window.api.aiRestoreBackup();
    if (r.ok) await uiAlert('正在恢复', '已从备份恢复 ' + r.count + ' 个会话，软件即将重启…');
    else await uiAlert('恢复失败', r.error || '未知原因');
  };
  $('#btnNewGroup').onclick = async () => {
    const name = await uiPrompt('新建分组', '输入新分组名称（建好后可把会话移动进来）：', '新分组');
    if (!name) return;
    const r = await window.api.aiGroupAdd(name);
    if (r.ok) { renderSessions(); $('#sessions').classList.add('open'); }
    else await uiAlert('新建分组失败', r.error || '未知原因');
  };
  $('#btnNewSession').onclick = async () => {
    // 真新建会话（不再清空当前）。默认归到「默认」组；重命名/改分组在侧栏会话上操作
    try {
      const r = await window.api.aiSessionNew('新会话 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }), '默认');
      currentSessionId = r.id;
      msgs.innerHTML = '';
      addMsg('assistant', '新会话开始，有什么可以帮你的？');
      renderSessions();
      refreshCtxStat();  // 新会话是空的，顶部上下文应立即归零
      $('#sessions').classList.add('open');
      if (input) input.focus();
    } catch (e) { await uiAlert('新建会话失败', e.message); }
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
  $('#btnPlan').onclick = () => window.api.planToggleWindow();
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
  async function fillConfigForm(cfg) {
    $('#cfgUrl').value = cfg.baseUrl || '';
    $('#cfgKey').value = cfg.apiKey || '';
    $('#cfgModel').value = cfg.model || '';
    $('#cfgPrompt').value = cfg.systemPrompt || '';
    $('#cfgContextSize').value = String(cfg.contextSize || 8192);
    $('#cfgHistoryLimit').value = String(cfg.historyLimit || 400);
    if ($('#cfgSkin')) $('#cfgSkin').value = cfg.skin || 'light-blue';
  }
  async function loadConfigPresets(selectName) {
    try {
      const r = await window.api.aiConfigsList();
      const sel = $('#cfgPreset');
      sel.innerHTML = '<option value="">（当前临时配置）</option>' + (r.configs || []).map(c =>
        `<option value="${escHtml(c.name)}">${escHtml(c.name)} · ${escHtml(c.model || '?')}</option>`).join('');
      if (selectName) sel.value = selectName;
    } catch (e) {}
  }
  async function openSettings() {
    let cfg = {};
    try { cfg = (await window.api.aiConfig()) || {}; } catch (e) {}
    await fillConfigForm(cfg);
    await loadConfigPresets();
    $('#testResult').textContent = '';
    settings.classList.add('show');
  }
  $('#btnSettings').onclick = openSettings;
  $('#btnCancel').onclick = () => settings.classList.remove('show');
  // 历史配置：切换 / 保存为 / 删除
  $('#btnCfgLoad').onclick = async () => {
    const name = $('#cfgPreset').value;
    if (!name) { $('#testResult').textContent = '请先选择一套已保存的配置'; return; }
    const r = await window.api.aiConfigLoad(name);
    if (!r.ok) { $('#testResult').textContent = '❌ ' + r.msg; return; }
    await fillConfigForm(r.config);
    $('#testResult').textContent = '✅ 已切换到：' + name;
    updateStatus();
  };
  $('#btnCfgSave').onclick = async () => {
    // 先把当前表单存为现行配置，再保存为命名方案
    await window.api.aiConfigSet({
      baseUrl: $('#cfgUrl').value.trim(), apiKey: $('#cfgKey').value.trim(),
      model: $('#cfgModel').value.trim(), systemPrompt: $('#cfgPrompt').value.trim(),
      contextSize: Number($('#cfgContextSize').value) || 8192,
      historyLimit: Number($('#cfgHistoryLimit').value) || 400,
      skin: $('#cfgSkin') ? $('#cfgSkin').value : 'light-blue'
    });
    const name = prompt('给这套配置起个名字（如：DeepSeek日常 / 通义长文）：');
    if (!name) return;
    const r = await window.api.aiConfigSave(name);
    $('#testResult').textContent = r.ok ? ('✅ ' + r.msg) : ('❌ ' + (r.msg || '保存失败'));
    await loadConfigPresets(name);
  };
  $('#btnCfgDel').onclick = async () => {
    const name = $('#cfgPreset').value;
    if (!name) { $('#testResult').textContent = '请先选择要删除的配置'; return; }
    if (!confirm('确定删除配置「' + name + '」？')) return;
    const r = await window.api.aiConfigDelete(name);
    $('#testResult').textContent = r.ok ? ('✅ ' + r.msg) : ('❌ ' + (r.msg || '删除失败'));
    await loadConfigPresets();
  };
  document.querySelectorAll('.presets button').forEach(b => b.onclick = () => {
    $('#cfgUrl').value = b.dataset.url;
    $('#cfgModel').value = b.dataset.model;
  });
  $('#btnSave').onclick = async () => {
    const cfg = {
      baseUrl: $('#cfgUrl').value.trim(),
      apiKey: $('#cfgKey').value.trim(),
      model: $('#cfgModel').value.trim(),
      systemPrompt: $('#cfgPrompt').value.trim(),
      contextSize: Number($('#cfgContextSize').value) || 8192,
      historyLimit: Number($('#cfgHistoryLimit').value) || 400,
      skin: $('#cfgSkin') ? $('#cfgSkin').value : 'light-blue'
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
      model: $('#cfgModel').value.trim(), systemPrompt: $('#cfgPrompt').value.trim(),
      contextSize: Number($('#cfgContextSize').value) || 8192,
      historyLimit: Number($('#cfgHistoryLimit').value) || 400,
      skin: $('#cfgSkin') ? $('#cfgSkin').value : 'light-blue'
    };
    await window.api.aiConfigSet(cfg);
    $('#testResult').textContent = '测试中…';
    const r = await window.api.aiTest();
    $('#testResult').textContent = r.ok ? ('✅ 连接成功：' + r.reply) : ('❌ ' + r.error);
    updateStatus();
  };

  // ===== 故障速查本面板 =====
  let editingIssueId = null;
  let issueCategoriesList = [];
  function escHtml(s) { return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  async function loadIssueCategories() {
    try {
      const r = await window.api.issueCategories();
      issueCategoriesList = r.categories || [];
      const sel = $('#issueCategory');
      const cur = sel.value;
      sel.innerHTML = '<option value="">全部分类</option>' + issueCategoriesList.map(c => {
        const n = (r.counts && r.counts[c]) || 0;
        return `<option value="${escHtml(c)}">${escHtml(c)}${n ? ' (' + n + ')' : ''}</option>`;
      }).join('');
      sel.value = cur;
    } catch (e) {}
  }
  function renderIssueCards(list) {
    const box = $('#issueList');
    if (!list || !list.length) { box.innerHTML = '<div class="issue-empty">没有记录。点「＋ 新增」或跟助手说「记一下这个问题」。</div>'; return; }
    box.innerHTML = list.map(it => {
      const steps = it.steps || [];
      return `
      <div class="issue-card" data-id="${escHtml(it.id)}">
        <div class="ic-head">
          <span class="ic-cat">${escHtml(it.category || '其他')}</span>
          <span class="ic-title">${escHtml(it.title)}</span>
          <span class="ic-hits">${it.hits || 0}次</span>
          <span class="ic-toggle">▾</span>
        </div>
        <div class="ic-detail" style="display:none">
          ${it.symptom ? `<div><b>现象：</b>${escHtml(it.symptom)}</div>` : ''}
          ${it.cause ? `<div><b>原因：</b>${escHtml(it.cause)}</div>` : ''}
          ${steps.length ? `<div class="ic-steps"><b>排查步骤（${steps.length}步）：</b><ol>${steps.map(s => `<li>${escHtml(s)}</li>`).join('')}</ol></div>` : ''}
          ${it.tags && it.tags.length ? `<div class="ic-tags">触发词：${it.tags.map(escHtml).join(' · ')}</div>` : ''}
          <div class="ic-actions"><button class="btn-ghost ic-edit">编辑</button><button class="btn-ghost ic-del">删除</button></div>
        </div>
      </div>`;
    }).join('');
    box.querySelectorAll('.issue-card').forEach(card => {
      const head = card.querySelector('.ic-head');
      const detail = card.querySelector('.ic-detail');
      const toggle = card.querySelector('.ic-toggle');
      head.onclick = () => {
        const open = detail.style.display !== 'none';
        detail.style.display = open ? 'none' : '';
        toggle.textContent = open ? '▾' : '▴';
      };
      card.querySelector('.ic-edit').onclick = (e) => { e.stopPropagation(); openIssueForm(card.dataset.id); };
      card.querySelector('.ic-del').onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('确定删除这条记录？')) return;
        await window.api.issueDelete(card.dataset.id);
        refreshIssues($('#issueQuery').value.trim());
      };
    });
  }
  async function refreshIssues(q) {
    try {
      const cat = $('#issueCategory').value.trim();
      const r = q ? await window.api.issueSearch(q, cat) : await window.api.issueList();
      let list = r.issues || [];
      if (!q && cat && cat !== '全部') list = list.filter(x => x.category === cat);
      renderIssueCards(list);
    } catch (e) { $('#issueList').innerHTML = '<div class="issue-empty">读取失败：' + escHtml(e.message) + '</div>'; }
  }
  function openIssueForm(id) {
    editingIssueId = id || null;
    const form = $('#issueForm');
    form.classList.add('show');
    if (id) {
      window.api.issueList().then(res => {
        const it = (res.issues || []).find(x => x.id === id);
        if (!it) return;
        $('#ifTitle').value = it.title || '';
        $('#ifSymptom').value = it.symptom || '';
        $('#ifCause').value = it.cause || '';
        $('#ifSteps').value = (it.steps || []).join('\n');
        $('#ifTags').value = (it.tags || []).join(', ');
      });
    } else {
      $('#ifTitle').value = '';
      $('#ifSymptom').value = ''; $('#ifCause').value = ''; $('#ifSteps').value = ''; $('#ifTags').value = '';
    }
    $('#ifTitle').focus();
  }
  function closeIssueForm() { editingIssueId = null; $('#issueForm').classList.remove('show'); }
  $('#btnIssues').onclick = () => {
    $('#issuesPanel').classList.add('show');
    $('#issueQuery').value = '';
    $('#issueCategory').value = '';
    closeIssueForm();
    loadIssueCategories();
    refreshIssues();
  };
  $('#btnIssueClose').onclick = () => $('#issuesPanel').classList.remove('show');
  $('#btnIssueSearch').onclick = () => refreshIssues($('#issueQuery').value.trim());
  $('#issueQuery').onkeydown = (e) => { if (e.key === 'Enter') refreshIssues($('#issueQuery').value.trim()); };
  $('#issueCategory').onchange = () => refreshIssues($('#issueQuery').value.trim());
  $('#btnIssueNew').onclick = () => openIssueForm(null);
  $('#btnIssueCancel').onclick = closeIssueForm;
  $('#btnIssueSave').onclick = async () => {
    const data = {
      title: $('#ifTitle').value.trim(),
      symptom: $('#ifSymptom').value.trim(),
      cause: $('#ifCause').value.trim(),
      steps: $('#ifSteps').value.trim(),
      tags: $('#ifTags').value.trim()
    };
    if (!data.title) { alert('请填标题'); return; }
    if (!data.steps) { alert('请填排查步骤（这是最重要的）'); return; }
    try {
      const r = editingIssueId
        ? await window.api.issueUpdate(editingIssueId, data)
        : await window.api.issueAdd(data);
      if (!r.ok) { alert(r.msg || '保存失败'); return; }
      closeIssueForm();
      loadIssueCategories();
      refreshIssues();
    } catch (e) { alert('保存失败：' + e.message); }
  };

  // ===== 知识笔记（自动分类 + 快速检索）=====
  let editingNoteId = null;
  async function loadNoteCategories() {
    try {
      const r = await window.api.noteCategories();
      const sel = $('#noteCategory');
      const cur = sel.value;
      sel.innerHTML = '<option value="">全部分类</option>' +
        (r.categories || []).map(c => `<option value="${escHtml(c)}">${escHtml(c)}${r.counts[c] ? ' (' + r.counts[c] + ')' : ''}</option>`).join('');
      sel.value = cur;
    } catch (e) {}
  }
  function renderNoteCards(list) {
    const box = $('#noteList');
    if (!list || !list.length) { box.innerHTML = '<div class="issue-empty">没有笔记。点「＋ 新增」或跟助手说「记一下/保存这个知识」，它会自动分类保存。</div>'; return; }
    box.innerHTML = list.map(it => `
      <div class="issue-card" data-id="${escHtml(it.id)}">
        <div class="ic-head">
          <span class="ic-cat">${escHtml(it.category || '其他')}</span>
          <span class="ic-title">${escHtml(it.title)}</span>
          <span class="ic-hits">${escHtml(it.source || '')}${it.hits ? ' · ' + it.hits + '次' : ''}</span>
          <span class="ic-toggle">▾</span>
        </div>
        <div class="ic-detail" style="display:none">
          <div style="white-space:pre-wrap">${escHtml(it.content || '')}</div>
          ${it.tags && it.tags.length ? `<div class="ic-tags">标签：${it.tags.map(escHtml).join(' · ')}</div>` : ''}
          <div class="ic-actions">
            <button class="btn-ghost ic-use">引用到对话</button>
            <button class="btn-ghost ic-edit">编辑</button>
            <button class="btn-ghost ic-del">删除</button>
          </div>
        </div>
      </div>`).join('');
    box.querySelectorAll('.issue-card').forEach(card => {
      const head = card.querySelector('.ic-head'), detail = card.querySelector('.ic-detail'), toggle = card.querySelector('.ic-toggle');
      head.onclick = () => {
        const open = detail.style.display !== 'none';
        detail.style.display = open ? 'none' : '';
        toggle.textContent = open ? '▾' : '▴';
      };
      card.querySelector('.ic-use').onclick = (e) => {
        e.stopPropagation();
        const it = (currentNoteCache || []).find(x => x.id === card.dataset.id);
        if (!it) return;
        const txt = '【' + it.title + '】\n' + (it.content || '');
        const inp = $('#input');
        inp.value = inp.value ? inp.value + '\n\n' + txt : txt;
        $('#notesPanel').classList.remove('show');
        inp.focus();
        if (refreshCtxStat) refreshCtxStat();
      };
      card.querySelector('.ic-edit').onclick = (e) => { e.stopPropagation(); openNoteForm(card.dataset.id); };
      card.querySelector('.ic-del').onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('确定删除这条笔记？')) return;
        await window.api.noteDelete(card.dataset.id);
        loadNoteCategories();
        refreshNotes($('#noteQuery').value.trim());
      };
    });
  }
  let currentNoteCache = [];
  async function refreshNotes(q) {
    try {
      const cat = $('#noteCategory').value.trim();
      const r = await window.api.noteSearch(q, cat);
      let list = r.notes || [];
      if (!q && cat && cat !== '全部') list = list.filter(x => x.category === cat);
      currentNoteCache = list;
      renderNoteCards(list);
    } catch (e) { $('#noteList').innerHTML = '<div class="issue-empty">读取失败：' + escHtml(e.message) + '</div>'; }
  }
  function openNoteForm(id) {
    editingNoteId = id || null;
    const form = $('#noteForm');
    form.classList.add('show');
    if (id) {
      const it = (currentNoteCache || []).find(x => x.id === id);
      if (it) {
        $('#nfTitle').value = it.title || '';
        $('#nfContent').value = it.content || '';
        $('#nfTags').value = (it.tags || []).join(', ');
      }
    } else {
      $('#nfTitle').value = ''; $('#nfContent').value = ''; $('#nfTags').value = '';
    }
    $('#nfTitle').focus();
  }
  function closeNoteForm() { editingNoteId = null; $('#noteForm').classList.remove('show'); }
  $('#btnNotes').onclick = () => {
    $('#notesPanel').classList.add('show');
    $('#noteQuery').value = ''; $('#noteCategory').value = '';
    closeNoteForm(); loadNoteCategories(); refreshNotes();
  };
  $('#btnNoteClose').onclick = () => $('#notesPanel').classList.remove('show');
  $('#btnNoteSearch').onclick = () => refreshNotes($('#noteQuery').value.trim());
  $('#noteQuery').onkeydown = (e) => { if (e.key === 'Enter') refreshNotes($('#noteQuery').value.trim()); };
  $('#noteCategory').onchange = () => refreshNotes($('#noteQuery').value.trim());
  $('#btnNoteNew').onclick = () => openNoteForm(null);
  $('#btnNoteCancel').onclick = closeNoteForm;
  $('#btnNoteSave').onclick = async () => {
    const data = { title: $('#nfTitle').value.trim(), content: $('#nfContent').value.trim(), tags: $('#nfTags').value.trim() };
    if (!data.title && !data.content) { alert('请填标题或内容'); return; }
    try {
      const r = editingNoteId ? await window.api.noteUpdate(editingNoteId, data) : await window.api.noteAdd(data);
      if (r && r.ok === false) { alert(r.error || '保存失败'); return; }
      closeNoteForm(); loadNoteCategories(); refreshNotes($('#noteQuery').value.trim());
    } catch (e) { alert('保存失败：' + e.message); }
  };

  // ===== “更多”下拉菜单 =====
  if ($('#btnMore') && $('#moreMenu')) {
    $('#btnMore').onclick = (e) => { e.stopPropagation(); $('#moreMenu').classList.toggle('open'); };
    document.addEventListener('click', (e) => {
      if (!$('#moreMenu').contains(e.target) && e.target !== $('#btnMore')) $('#moreMenu').classList.remove('open');
    });
  }

  // ===== 皮肤切换 =====
  const SKINS = { 'light-blue': '浅色浅蓝', 'deep-blue': '深海蓝', 'purple': '紫渐变', 'warm': '暖米色' };
  function applySkin(name) {
    const s = SKINS[name] ? name : 'light-blue';
    document.body.dataset.skin = s;
    const btn = $('#btnSkin');
    if (btn) btn.title = '界面皮肤：' + SKINS[s] + '（点击切换）';
  }
  if ($('#btnSkin')) $('#btnSkin').onclick = async () => {
    const keys = Object.keys(SKINS);
    const cur = document.body.dataset.skin || 'light-blue';
    const next = keys[(keys.indexOf(cur) + 1) % keys.length];
    applySkin(next);
    try {
      const cfg = await window.api.aiConfig() || {};
      await window.api.aiConfigSet(Object.assign(cfg, { skin: next }));
    } catch (e) {}
  };

  // ===== 上下文用量与压缩 =====
  async function refreshCtxStat() {
    const el = $('#ctxStat'); if (!el) return;
    try {
      const s = await window.api.aiContextStats();
      if (!s.ok) { el.textContent = '上下文 —'; return; }
      const k = Math.round(s.tokens / 1000);
      el.textContent = `上下文 ${k}k · ${s.messages}条`;
      el.title = `当前约 ${s.tokens} tokens / ${s.messages} 条消息（上限 ${s.limit} 条）\n点击查看详情并压缩`;
      el.classList.toggle('hot', s.maxTokens > 0 && s.tokens > s.maxTokens * 0.7);
    } catch (e) { el.textContent = '上下文 —'; }
  }
  // 页面内对话框：避免原生 confirm/alert 抢焦点导致输入框卡住
  function uiDialog(title, body, showCancel) {
    return new Promise(resolve => {
      const mask = $('#dlgMask');
      $('#dlgTitle').textContent = title;
      $('#dlgBody').textContent = body;
      $('#dlgChoices').style.display = 'none'; $('#dlgChoices').innerHTML = '';
      $('#dlgBtns').style.display = '';
      $('#dlgInput').style.display = 'none';
      $('#dlgCancel').style.display = showCancel ? '' : 'none';
      mask.classList.add('show');
      const close = (val) => {
        mask.classList.remove('show');
        $('#dlgInput').style.display = 'none';
        $('#dlgOk').onclick = null; $('#dlgCancel').onclick = null;
        mask.onclick = null;
        resolve(val);
        // 焦点还给输入框
        if (input) { try { input.focus(); } catch (e) {} }
      };
      $('#dlgOk').onclick = () => close(true);
      $('#dlgCancel').onclick = () => close(false);
      mask.onclick = (e) => { if (e.target === mask) close(false); };
    });
  }
  function uiConfirm(title, body) { return uiDialog(title, body, true); }
  function uiAlert(title, body) { return uiDialog(title, body, false); }
  // 选择菜单：返回点击的序号，-1 为取消
  function uiChoose(title, options) {
    return new Promise(resolve => {
      const mask = $('#dlgMask'), box = $('#dlgChoices');
      $('#dlgTitle').textContent = title;
      $('#dlgBody').textContent = '';
      $('#dlgBtns').style.display = 'none';
      $('#dlgInput').style.display = 'none';
      box.innerHTML = ''; box.style.display = '';
      let done = false;
      const close = (val) => {
        if (done) return; done = true;
        mask.classList.remove('show');
        box.style.display = 'none'; box.innerHTML = '';
        $('#dlgBtns').style.display = '';
        resolve(val);
        if (input) { try { input.focus(); } catch (e) {} }
      };
      options.forEach((label, i) => {
        const b = document.createElement('button'); b.textContent = label;
        b.onclick = () => close(i);
        box.appendChild(b);
      });
      const cancel = document.createElement('button'); cancel.textContent = '取消';
      cancel.onclick = () => close(-1);
      box.appendChild(cancel);
      mask.onclick = (e) => { if (e.target === mask) close(-1); };
      mask.classList.add('show');
    });
  }
  function uiPrompt(title, body, defaultValue) {
    return new Promise(resolve => {
      const mask = $('#dlgMask'), inp = $('#dlgInput');
      $('#dlgTitle').textContent = title;
      $('#dlgBody').textContent = body;
      $('#dlgChoices').style.display = 'none'; $('#dlgChoices').innerHTML = '';
      $('#dlgBtns').style.display = '';
      $('#dlgCancel').style.display = '';
      inp.style.display = ''; inp.value = defaultValue || '';
      mask.classList.add('show');
      inp.focus(); inp.select();
      const done = (val) => {
        mask.classList.remove('show');
        inp.style.display = 'none';
        $('#dlgOk').onclick = null; $('#dlgCancel').onclick = null; mask.onclick = null;
        if (input) { try { input.focus(); } catch (e) {} }
        resolve(val);
      };
      $('#dlgOk').onclick = () => done(inp.value.trim());
      $('#dlgCancel').onclick = () => done('');
      mask.onclick = (e) => { if (e.target === mask) done(''); };
    });
  }

  if ($('#ctxStat')) $('#ctxStat').onclick = async () => {
    try {
      const s = await window.api.aiContextStats();
      const k = Math.round(s.tokens / 1000), mk = Math.round(s.maxTokens / 1000);
      const pct = s.maxTokens ? Math.round(s.tokens / s.maxTokens * 100) : 0;
      const body = `消息：${s.messages} 条（上限 ${s.limit} 条）\n估算：约 ${k}k tokens（模型窗口约 ${mk}k，已用 ${pct}%）\n${s.hasSummary ? '已包含历史摘要（压缩过）' : '尚未压缩过'}\n\n压缩会把较早的对话交给 AI 总结成一份摘要保留，最近 20 条原文不动——不会忘记你之前说过的事。`;
      if (!await uiConfirm('上下文用量 · 压缩', body)) return;
      const r = await window.api.aiContextCompress(20);
      if (r.ok) {
        await uiAlert('压缩完成 ✅', `${r.before} 条 → ${r.after} 条\n约 ${Math.round(r.beforeTokens/1000)}k → ${Math.round(r.afterTokens/1000)}k tokens\n\n摘要已保留，最近的 ${r.keptRecent} 条对话原样保留。`);
        refreshCtxStat();
      } else await uiAlert('压缩未完成', r.msg || '未知原因');
    } catch (e) { await uiAlert('操作失败', e.message); }
  };

  // ===== 初始化 =====
  (async () => {
    try { const cfg = await window.api.aiConfig() || {}; applySkin(cfg.skin || 'light-blue'); } catch (e) { applySkin('light-blue'); }
  })();
  refreshCtxStat();
  updateStatus();
  renderQuick();
  (async () => {
    let hist = [];
    try { hist = (await window.api.aiHistory()) || []; } catch (e) {}
    let curId = null;
    try { const r = await window.api.aiSessionCurrent(); curId = r && r.id; } catch (e) {}
    currentSessionId = curId;
    if (hist.length) {
      // 恢复历史对话（含图片消息）
      hist.forEach(h => addMsg(h.role === 'user' ? 'user' : 'assistant', h.content));
    } else {
      addMsg('assistant', '嗨！我是你的桌面助手 🤖\n我能陪你聊天、查电脑状态、打开工具、记住你说的话。\n\n现在我还能：调音量、锁屏、设提醒、记待办、读写剪贴板、查磁盘/网络、打开网址/文件夹、搜索网页、生成密码、单位换算、随机决策、生成二维码、文本处理、屏幕取色、番茄钟、汇率换算…… 点 ⚡ 展开快捷指令试试～\n\n遇到问题可以「记一个问题」存进📖速查本，下次问「之前那个XX问题」我直接帮你查出来。\n\n第一次使用点右上角「设置」填一下 AI 接口。');
    }
    renderSessions();
  })();
})();

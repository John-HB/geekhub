(function () {
  const $ = (s) => document.querySelector(s);
  let groups = {}, itemMap = {}, cur = '', dragging = false, lx = 0, ly = 0;
  const TYPE_ICON = { folder: '📁', shortcut: '🔗', file: '📄' };

  let style = { opacity:0.86, color:'#dbeafe', collapsed:false };
  function applyStyle() {
    const box = document.querySelector('.box');
    const h=(style.color||'').replace('#','');
    const r=parseInt(h.slice(0,2),16)||0, g=parseInt(h.slice(2,4),16)||0, b=parseInt(h.slice(4,6),16)||0;
    const light = (r*299+g*587+b*114)/1000 > 150;
    // 渐变：主色 → 同色系稍深/稍亮
    const c1 = hexToRgba(style.color, style.opacity);
    const k = light ? 0.88 : 1.18;
    const c2 = `rgba(${Math.min(255,Math.round(r*k))},${Math.min(255,Math.round(g*k))},${Math.min(255,Math.round(b*k))},${style.opacity})`;
    box.style.background = `linear-gradient(155deg, ${c1}, ${c2})`;
    box.style.setProperty('--text', light ? '#1b2b40' : '#e8eaed');
    box.style.setProperty('--muted', light ? '#4a6484' : '#a8b0bd');
    box.style.setProperty('--panel', light ? 'rgba(255,255,255,.55)' : 'rgba(52,58,70,.85)');
    box.style.setProperty('--border', light ? 'rgba(70,110,160,.22)' : 'rgba(255,255,255,.14)');
    box.style.setProperty('--accent', light ? '#2f6fbf' : '#5b9dff');
    // 文件格子极淡的同色系底色，几乎融入窗口，悬停才显现
    document.documentElement.style.setProperty('--item-bg', light
      ? `rgba(${Math.min(255,r+8)},${Math.min(255,g+6)},${Math.min(255,b+5)},0.30)`
      : 'rgba(255,255,255,.07)');
    document.documentElement.style.setProperty('--item-text', light ? '#25364d' : '#e8eaed');
    document.documentElement.style.setProperty('--item-rm', light ? '#5a6b80' : '#a8b0bd');
    document.documentElement.style.setProperty('--hint-text', light ? '#3c5878' : '#a8b0bd');
    document.documentElement.style.setProperty('--hint-bg', light ? 'rgba(255,255,255,.5)' : 'rgba(255,255,255,.06)');
    document.body.classList.toggle('collapsed', !!style.collapsed);
    $('#btn-fold').textContent = style.collapsed ? '▸' : '▾';
    $('#set-opacity').value = Math.round(style.opacity * 100);
    $('#op-val').textContent = Math.round(style.opacity * 100) + '%';
    $('#set-color').value = style.color;
  }
  function hexToRgba(hex, a) {
    const h = (hex || '#dbeafe').replace('#','');
    const r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
    return `rgba(${r},${g},${b},${a})`;
  }
  async function init() {
    [groups, itemMap] = await Promise.all([window.drawerApi.groups(), window.drawerApi.itemMap()]);
    try { style = await window.drawerApi.style(); applyStyle(); } catch (e) {}
    const names = Object.keys(groups).sort();
    cur = names[0] || '';
    renderTabs(); renderContent();
  }
  function renderTabs() {
    const box = $('#tabs'); box.innerHTML = '';
    Object.keys(groups).sort().forEach(g => {
      const el = document.createElement('div');
      el.className = 'tab' + (cur === g ? ' active' : '');
      el.innerHTML = `${g}<span class="x" title="删除">×</span>`;
      el.onclick = () => { cur = g; renderTabs(); renderContent(); };
      el.querySelector('.x').onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('删除抽屉「' + g + '」？里面的图标只是引用，不会删除原文件。')) return;
        await window.drawerApi.groupDelete(g);
        await init();
      };
      box.appendChild(el);
    });
    const add = document.createElement('div');
    add.className = 'tab new'; add.textContent = '＋ 新抽屉';
    add.onclick = () => { $('#newbox').classList.remove('hidden'); $('#newname').focus(); };
    box.appendChild(add);
  }
  function itemInfo(id) {
    if (itemMap[id]) return itemMap[id];
    // 兼容旧数据：id 形如 d:c:\path
    const p = id.startsWith('d:') ? id.slice(2) : id;
    return { path: p, name: p.split(/[\\/]/).pop().replace(/\.[^.]+$/, ''), type: 'file' };
  }
  async function renderContent() {
    const box = $('#content'); box.innerHTML = '';
    const ids = cur ? (groups[cur] || []) : [];
    if (!cur) {
      box.innerHTML = '<div class="drop-hint">先新建一个抽屉<br>然后把桌面图标拖进来</div>';
      return;
    }
    if (!ids.length) {
      box.innerHTML = '<div class="drop-hint">把桌面上的图标<br>直接拖到这个抽屉里</div>';
    }
    for (const id of ids) {
      const info = itemInfo(id);
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = `<span class="ic">${TYPE_ICON[info.type] || '📄'}</span><div class="nm">${info.name}</div><span class="rm" title="移出">×</span>`;
      window.drawerApi.icon(info.path).then(d => { if (d) { el.dataset.icon = d; const ic = el.querySelector('.ic'); ic.outerHTML = `<img src="${d}" draggable="false">`; } }).catch(() => {});
      el.onclick = async () => { const r = await window.drawerApi.open(info.path); if (!r.ok) alert('打开失败：' + r.error); };
      el.querySelector('.rm').onclick = async (e) => { e.stopPropagation(); await window.drawerApi.groupRemove(cur, [id]); await init(); };
      bindDragOut(el, id, info);
      box.appendChild(el);
    }
  }
  // 把抽屉里的项目拖到桌面/文件夹 → 系统原生文件拖拽（拖出去的是真实文件，不是 png）
  // 主进程在拖放结束后回传结算结果：已"移动"则把该条从抽屉里移除
  function bindDragOut(el, id, info) {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => {
      e.preventDefault();                       // 取消浏览器原生图片拖拽，改走系统文件拖拽
      el.classList.add('dragging');
      try { window.drawerApi.dragStart(info.path, el.dataset.icon || '', id); } catch (err) {}
    });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  }
  window.drawerApi.onDragEnded(async (r) => {
    // 无论成功与否，都要清掉置灰状态
    document.querySelectorAll('#content .item.dragging').forEach(x => x.classList.remove('dragging'));
    if (!r) return;
    if (r.moved) { await init(); return; }      // 已移动 → 列表里这一条消失
    if (r.mode === 'copied') alert('没能在桌面/文件夹里找到刚拖出的文件副本（可能拖到了不接受文件的窗口，或这次拖放被取消了）。\n抽屉里仍保留着原件，点右上角 × 可把它还原回原来的桌面位置。');
  });
  // 拖入文件（从桌面 Explorer 拖过来的 .lnk / 文件 / 文件夹）
  // 关键：整个窗口都接收文件拖入（而不是只有中间的格子区），避免落在可拖动元素上被浏览器拒绝
  function dragHasFiles(e) {
    try {
      const t = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
      return t.indexOf('Files') >= 0;
    } catch (err) { return false; }
  }
  document.addEventListener('dragenter', (e) => { if (dragHasFiles(e)) { e.preventDefault(); } }, true);
  document.addEventListener('dragover', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
    const c = $('#content'); if (c) c.classList.add('dragover');
  }, true);
  document.addEventListener('dragleave', (e) => {
    const c = $('#content');
    if (c && !c.contains(e.relatedTarget)) c.classList.remove('dragover');
  }, true);
  document.addEventListener('drop', async (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault(); e.stopPropagation();
    const c = $('#content'); if (c) c.classList.remove('dragover');
    if (!cur) { alert('请先新建一个抽屉'); return; }
    // Electron 40 起 File.path 已废弃，必须用 webUtils.getPathForFile
    let files = [];
    try { files = Array.from(e.dataTransfer.files || []); } catch (err) {}
    if (!files.length && e.dataTransfer.items) {
      try { files = Array.from(e.dataTransfer.items).map(i => i.getAsFile()).filter(Boolean); } catch (err) {}
    }
    if (!files.length) { alert('没收到文件，请从桌面拖动图标试试'); return; }
    const paths = files.map(f => {
      try { return window.drawerApi.pathForFile(f); } catch (err) { return f.path; }
    }).filter(Boolean);
    if (!paths.length) { alert('无法获取文件路径'); return; }
    const r = await window.drawerApi.addPaths(cur, paths);
    if (!r.ok) alert(r.error || '加入失败');
    await init();
  }, true);
  // 新建抽屉
  async function create() {
    const n = $('#newname').value.trim();
    if (!n) return;
    const r = await window.drawerApi.groupCreate(n);
    if (!r.ok) { alert(r.error || '创建失败'); return; }
    $('#newname').value = ''; $('#newbox').classList.add('hidden');
    cur = n; await init();
  }
  $('#newok').onclick = create;
  $('#newname').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') create();
    if (e.key === 'Escape') $('#newbox').classList.add('hidden');
  });
  // 窗口拖动交给系统原生处理（-webkit-app-region:drag），比 IPC setPosition 顺滑得多
  // 折叠小图标：拖圆盘移动位置，点右下角 ▸ 展开
  $('#mini-exp').onclick = async () => {
    style.collapsed = false; applyStyle();
    await window.drawerApi.styleSet({ collapsed: false });
  };
  $('#btn-close').onclick = () => window.drawerApi.close();
  $('#btn-main').onclick = () => window.drawerApi.openMain();
  // 折叠
  $('#btn-fold').onclick = async () => {
    style.collapsed = !style.collapsed;
    applyStyle();
    await window.drawerApi.styleSet({ collapsed: style.collapsed });
  };
  // 外观设置
  $('#btn-setting').onclick = () => { $('#settings').classList.toggle('hidden'); };
  $('#set-opacity').oninput = async (e) => {
    style.opacity = Number(e.target.value) / 100;
    applyStyle();
    await window.drawerApi.styleSet({ opacity: style.opacity });
  };
  $('#set-color').onchange = async (e) => {
    style.color = e.target.value;
    applyStyle();
    await window.drawerApi.styleSet({ color: style.color });
  };
  // 配色预设
  document.querySelectorAll('.preset').forEach(b => b.onclick = async () => {
    style.color = b.dataset.c;
    style.opacity = Number(b.dataset.o);
    applyStyle();
    await window.drawerApi.styleSet({ color: style.color, opacity: style.opacity });
  });
  $('#btn-restore').onclick = async () => {
    if (!confirm('把所有抽屉里的图标移回桌面原位置？')) return;
    const r = await window.drawerApi.restoreAll();
    alert(`已还原 ${r.restored} 个图标` + (r.failed.length ? '，失败：' + r.failed.join('；') : ''));
    await init();
  };
  window.drawerApi.onStyle((s) => { style = s; applyStyle(); });
  init();
})();

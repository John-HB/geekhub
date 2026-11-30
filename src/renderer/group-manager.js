(function () {
  const $ = (s) => document.querySelector(s);
  let allModels = [];
  let groups = {};
  let current = '';           // '' = 喜欢的
  let selected = new Set();
  let favorites = [];

  async function init() {
    allModels = await window.groupApi.models();
    favorites = await window.groupApi.favList();
    const src = await window.groupApi.sources();
    groups = {};
    for (const g of src.groups) groups[g] = await window.groupApi.groupModels(g);
    current = src.current || '';
    renderGroups();
    renderModels();
  }

  function pool() { return current ? (groups[current] || []) : favorites; }

  function renderGroups() {
    const box = $('#groups');
    box.innerHTML = '';
    const fav = document.createElement('div');
    fav.className = 'grp' + (!current ? ' active' : '');
    fav.innerHTML = `<span>♥ 喜欢的 (${favorites.length})</span>`;
    fav.onclick = () => { current = ''; renderModels._inited = false; renderGroups(); renderModels(); };
    box.appendChild(fav);
    Object.keys(groups).sort().forEach(g => {
      const el = document.createElement('div');
      el.className = 'grp' + (current === g ? ' active' : '');
      el.innerHTML = `<span>${g} (${groups[g].length})</span><span><span class="rn" title="改名">✎</span><span class="del" title="删除">×</span></span>`;
      el.onclick = () => { current = g; renderModels._inited = false; renderGroups(); renderModels(); };
      el.ondblclick = () => startRename(g);
      el.querySelector('.rn').onclick = (e) => { e.stopPropagation(); startRename(g); };
      el.querySelector('.del').onclick = (e) => {
        e.stopPropagation();
        if (!confirm('删除分组「' + g + '」？')) return;
        window.groupApi.del(g).then(() => { if (current === g) current = ''; init(); });
      };
      box.appendChild(el);
    });
    $('#title').textContent = current || '♥ 喜欢的';
  }

  let lastClicked = -1;
  let visible = [];   // 当前搜索过滤后可见的模型

  function filteredModels() {
    const kw = $('#search').value.trim().toLowerCase();
    return kw ? allModels.filter(m => m.display.toLowerCase().includes(kw) || m.name.toLowerCase().includes(kw)) : allModels;
  }
  function renderModels() {
    const box = $('#models');
    box.innerHTML = '';
    // 只在首次进入分组时同步已有数据，批量操作期间保持 selected
    if (!renderModels._inited || renderModels._group !== current) {
      selected = new Set(pool());
      renderModels._inited = true; renderModels._group = current;
      lastClicked = -1;
    }
    visible = filteredModels();
    $('#count').textContent = `已选 ${selected.size} / ${allModels.length} 个角色` + (visible.length !== allModels.length ? ` · 显示 ${visible.length}` : '');
    visible.forEach((m, idx) => {
      const el = document.createElement('div');
      el.className = 'm' + (selected.has(m.name) ? ' on' : '');
      el.innerHTML = `<span class="nm" title="${m.display}">${m.display}</span><span class="ck">${selected.has(m.name) ? '✓' : ''}</span>`;
      el.onclick = (e) => {
        const realIdx = allModels.indexOf(m);
        if (e.shiftKey && lastClicked >= 0) {
          // shift 范围选择：按全表索引连续选
          const a = Math.min(lastClicked, realIdx), b = Math.max(lastClicked, realIdx);
          const on = !selected.has(m.name);
          for (let i = a; i <= b; i++) {
            if (on) selected.add(allModels[i].name); else selected.delete(allModels[i].name);
          }
        } else {
          if (selected.has(m.name)) selected.delete(m.name); else selected.add(m.name);
        }
        lastClicked = realIdx;
        renderModels();
      };
      box.appendChild(el);
    });
  }
  // 批量操作
  $('#btn-all').onclick = () => { visible.forEach(m => selected.add(m.name)); renderModels(); };
  $('#btn-none').onclick = () => { visible.forEach(m => selected.delete(m.name)); renderModels(); };
  $('#btn-invert').onclick = () => { visible.forEach(m => selected.has(m.name) ? selected.delete(m.name) : selected.add(m.name)); renderModels(); };
  $('#btn-searchadd').onclick = () => { visible.forEach(m => selected.add(m.name)); renderModels(); };
  $('#btn-searchdel').onclick = () => { visible.forEach(m => selected.delete(m.name)); renderModels(); };
  $('#search').addEventListener('input', () => { lastClicked = -1; renderModels(); });

  // 内联新建分组（不用 prompt 弹窗）
  function openNewBox() {
    $('#newbox').classList.remove('hidden');
    $('#newname').value = '';
    $('#newname').focus();
  }
  function closeNewBox() { $('#newbox').classList.add('hidden'); }
  async function createGroup() {
    const n = $('#newname').value.trim();
    if (!n) { $('#newname').focus(); return; }
    if (groups[n]) { alert('分组「' + n + '」已存在'); $('#newname').focus(); return; }
    const r = await window.groupApi.save(n, []);
    if (!r.ok) { alert(r.error || '创建失败'); return; }
    groups[n] = [];
    current = n;
    closeNewBox();
    renderModels._inited = false;
    renderGroups(); renderModels();
    $('#search').focus();
    $('#search').value = '';
  }
  $('#btn-new').onclick = openNewBox;
  $('#btn-newok').onclick = createGroup;
  $('#btn-newcancel').onclick = closeNewBox;
  $('#newname').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); createGroup(); }
    if (e.key === 'Escape') { e.preventDefault(); closeNewBox(); }
  });
  // 重命名分组
  function startRename(oldName) {
    const row = Array.from(document.querySelectorAll('#groups .grp')).find(el => el.querySelector('span')?.textContent.startsWith(oldName + ' '));
    if (!row) return;
    const label = row.querySelector('span');
    const input = document.createElement('input');
    input.value = oldName;
    label.replaceWith(input);
    input.focus(); input.select();
    const done = async (ok) => {
      if (ok) {
        const nn = input.value.trim();
        if (nn && nn !== oldName) {
          const r = await window.groupApi.rename(oldName, nn);
          if (!r.ok) { alert(r.error || '改名失败'); renderGroups(); return; }
          if (groups[oldName]) { groups[nn] = groups[oldName]; delete groups[oldName]; }
          if (current === oldName) current = nn;
          renderModels._group = current;
        }
      }
      renderGroups(); renderModels();
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
    };
    input.onblur = () => { if (input.parentNode) done(true); };
  }
  $('#btn-save').onclick = async () => {
    const list = Array.from(selected);
    if (current) {
      const r = await window.groupApi.save(current, list);
      if (!r.ok) { alert(r.error || '保存失败'); return; }
      groups[current] = list;
      await window.groupApi.setSource(current);
    } else {
      // 喜欢的：用 fav-toggle 同步差异
      const old = await window.groupApi.favList();
      for (const n of old) if (!selected.has(n)) await window.groupApi.favToggle(n);
      for (const n of selected) if (!old.includes(n)) await window.groupApi.favToggle(n);
      favorites = Array.from(selected);
      await window.groupApi.setSource('');
    }
    renderGroups(); renderModels();
    alert('已保存');
  };
  $('#btn-close').onclick = () => window.groupApi.close();

  init();
})();

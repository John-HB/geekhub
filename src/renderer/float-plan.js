(function () {
  const $ = id => document.getElementById(id);
  const list = $('list'), inp = $('inp'), prog = $('prog'), pop = $('pop'), shell = $('shell');
  let items = [], locked = false, editId = null;
  const api = window.planApi;

  function render() {
    const done = items.filter(x => x.done).length;
    prog.textContent = done + '/' + items.length;
    if (!items.length) {
      list.innerHTML = '<div class="empty">还没有计划<br>在下面写一条，或让 AI 助手帮你列</div>';
      return;
    }
    list.innerHTML = '';
    items.forEach(it => {
      const row = document.createElement('div');
      row.className = 'row' + (it.done ? ' done' : '');
      const chk = document.createElement('div');
      chk.className = 'chk' + (it.done ? ' on' : '');
      const txt = document.createElement('div');
      txt.className = 'txt'; txt.textContent = it.text;
      const del = document.createElement('button');
      del.className = 'del'; del.textContent = '✕'; del.title = '删除';
      chk.onclick = () => api.toggle(it.id).then(refresh);
      txt.onclick = () => api.toggle(it.id).then(refresh);
      txt.ondblclick = () => openEdit(it);
      del.onclick = () => api.remove(it.id).then(refresh);
      row.appendChild(chk); row.appendChild(txt); row.appendChild(del);
      list.appendChild(row);
    });
  }

  async function refresh() {
    if (!api) return;
    const s = await api.get();
    items = s.items || [];
    applyOpacity(s.opacity);
    render();
  }

  function applyOpacity(v) {
    // 透明度由主进程 setOpacity 统一控制，这里不叠加，避免双重变淡
    // 背景本身是半透明毛玻璃，窗口级 30%~100% 调起来自然
  }

  function add() {
    const v = inp.value.trim();
    if (!v) return;
    inp.value = '';
    api.add(v).then(refresh);
  }
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  $('btnClear').onclick = () => api.clearDone().then(refresh);

  // 透明度菜单
  const pcts = [100, 90, 80, 70, 60, 50, 40, 30];
  function buildPop(cur) {
    const box = $('opts'); box.innerHTML = '';
    pcts.forEach(p => {
      const d = document.createElement('div');
      d.className = 'opt' + (Math.abs((cur || 0.86) * 100 - p) < 3 ? ' cur' : '');
      d.innerHTML = '<span>' + p + '%</span><span>' + (Math.abs((cur || 0.86) * 100 - p) < 3 ? '✓' : '') + '</span>';
      d.onclick = () => { api.setView({ opacity: p / 100 }).then(refresh); pop.classList.remove('show'); };
      box.appendChild(d);
    });
  }
  function togglePop() {
    if (pop.classList.contains('show')) { pop.classList.remove('show'); return; }
    api.get().then(s => { buildPop(s.opacity); pop.classList.add('show'); });
  }
  $('btnOpacity').onclick = togglePop;
  $('btnOpacity2').onclick = togglePop;
  $('btnHide').onclick = () => api.hide();
  $('btnLock').onclick = () => { locked = !locked; api.setLock(locked); $('btnLock').textContent = locked ? '🔓 解锁位置' : '🔒 锁定位置'; };
  $('btnExit').onclick = () => api.close();
  document.addEventListener('mousedown', e => {
    if (pop.classList.contains('show') && !pop.contains(e.target) && e.target.id !== 'btnOpacity' && e.target.id !== 'btnOpacity2')
      pop.classList.remove('show');
  });

  // 双击编辑
  function openEdit(it) {
    editId = it.id;
    $('editTa').value = it.text;
    $('editmask').classList.add('show');
    $('editTa').focus();
  }
  $('editNo').onclick = () => $('editmask').classList.remove('show');
  $('editOk').onclick = () => {
    const v = $('editTa').value.trim();
    if (v && editId) api.edit(editId, v).then(refresh);
    $('editmask').classList.remove('show');
  };

  // 历史记录面板
  async function showHistory() {
    const h = await api.history();
    const box = $('histlist');
    const list = h.history || [];
    if (!list.length) {
      box.innerHTML = '<div class="hist-empty">还没有历史归档<br>清理已完成条目或跨天后会自动存到这里</div>';
    } else {
      box.innerHTML = '';
      list.forEach((rec, idx) => {
        const card = document.createElement('div'); card.className = 'hcard';
        const head = document.createElement('div'); head.className = 'ht';
        const tag = rec.reason ? '<span class="htag">' + rec.reason + '</span>' : '';
        head.innerHTML = '<span class="hdate">' + (rec.date || '') + tag + '</span><span class="hcnt">' + (rec.items || []).length + ' 条</span>';
        card.appendChild(head);
        (rec.items || []).forEach(it => {
          const d = document.createElement('div');
          d.className = 'hitem' + (it.done ? ' done' : '');
          d.textContent = it.text;
          card.appendChild(d);
        });
        const btnBox = document.createElement('div'); btnBox.className = 'hbtn';
        const btn = document.createElement('button'); btn.textContent = '恢复到当前清单';
        btn.onclick = () => { api.restore(idx).then(() => { $('histmask').classList.remove('show'); refresh(); }); };
        btnBox.appendChild(btn); card.appendChild(btnBox);
        box.appendChild(card);
      });
    }
    $('histmask').classList.add('show');
  }
  $('btnHistory').onclick = showHistory;
  $('histClose').onclick = () => $('histmask').classList.remove('show');
  $('histmask').onclick = e => { if (e.target === $('histmask')) $('histmask').classList.remove('show'); };

  // 主进程数据变化时同步
  if (api && api.onChanged) api.onChanged(() => refresh());
  refresh();
})();

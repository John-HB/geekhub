(function () {
  const q = document.getElementById('q');
  const results = document.getElementById('results');
  let tools = [];
  let sel = 0;
  let timer = null;

  function render() {
    results.innerHTML = '';
    if (!tools.length) {
      results.innerHTML = '<div class="empty">没有找到匹配的工具</div>';
      return;
    }
    tools.forEach((t, i) => {
      const el = document.createElement('div');
      el.className = 'item' + (i === sel ? ' sel' : '');
      el.innerHTML = `<div class="ico">${t.icon || '🔧'}</div>
        <div class="info"><div class="nm">${t.name}</div><div class="ds">${t.description || ''}</div></div>
        <span class="cat">${t.category || ''}</span><span class="run">启动 →</span>`;
      el.onclick = () => launch(i);
      el.onmousemove = () => { if (sel !== i) { sel = i; render(); } };
      results.appendChild(el);
    });
    const cur = results.children[sel];
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  async function search() {
    tools = await window.searchApi.search(q.value);
    sel = 0;
    render();
  }
  async function launch(i) {
    const t = tools[i];
    if (!t) return;
    const r = await window.searchApi.launch(t.id);
    window.searchApi.hide();
    if (r && r.error) console.warn('[search] 启动失败:', r.error);
  }

  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 100); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { window.searchApi.hide(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); if (tools.length) { sel = (sel + 1) % tools.length; render(); } return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (tools.length) { sel = (sel - 1 + tools.length) % tools.length; render(); } return; }
    if (e.key === 'Enter') { e.preventDefault(); launch(sel); return; }
  });
  window.searchApi.onFocus(() => { q.value = ''; sel = 0; q.focus(); search(); });
  q.focus();
  search();
})();

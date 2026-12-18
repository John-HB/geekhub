const $ = (s) => document.querySelector(s);
let catalog = { categories: [], warnings: [] };
let activeCategory = null;
let searchTerm = '';
let selectedTool = null;

function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.className = 'toast', 2600);
}

// 轻量 Markdown 渲染（转义 + 标题/列表/加粗/代码/表格/引用）
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function renderMarkdown(src) {
  if (!src) return '<p style="color:var(--muted)">（暂无使用说明）</p>';
  // 剥离 YAML frontmatter（--- 包裹的元数据头），不展示给用户
  let text = String(src).replace(/^\s*---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/, '');
  // 优先用 marked.js 渲染（工具说明是完整 Markdown：标题/列表/表格/代码块）
  if (window.marked && typeof window.marked.parse === 'function') {
    try {
      window.marked.setOptions({ gfm: true, breaks: true });
      return window.marked.parse(text);
    } catch (e) { /* 回退到下面的简易解析器 */ }
  }
  const lines = escapeHtml(text).split(/\r?\n/);
  let out = '', inCode = false, inUl = false, inOl = false, inTable = false;
  const closeLists = () => {
    if (inUl) { out += '</ul>'; inUl = false; }
    if (inOl) { out += '</ol>'; inOl = false; }
  };
  const inline = (t) => t
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" style="color:var(--accent)">$1</a>');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      closeLists();
      if (inTable) { out += '</table>'; inTable = false; }
      out += inCode ? '</code></pre>' : '<pre><code>';
      inCode = !inCode; continue;
    }
    if (inCode) { out += line + '\n'; continue; }
    if (line.trim() === '') { closeLists(); if (inTable) { out += '</table>'; inTable = false; } continue; }
    let m;
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
      closeLists();
      const n = Math.min(m[1].length + 1, 4);
      out += `<h${n}>${inline(m[2])}</h${n}>`; continue;
    }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      if (inOl) { out += '</ol>'; inOl = false; }
      if (!inUl) { out += '<ul>'; inUl = true; }
      out += `<li>${inline(m[1])}</li>`; continue;
    }
    if ((m = line.match(/^\s*\d+[\.、]\s*(.*)$/))) {
      if (inUl) { out += '</ul>'; inUl = false; }
      if (!inOl) { out += '<ol>'; inOl = true; }
      out += `<li>${inline(m[1])}</li>`; continue;
    }
    if (line.trim().startsWith('> ')) {
      closeLists();
      out += `<blockquote>${inline(line.trim().slice(2))}</blockquote>`; continue;
    }
    if (line.includes('|') && line.trim().startsWith('|')) {
      closeLists();
      if (!inTable) { out += '<table>'; inTable = true; }
      const cells = line.trim().slice(1, -1).split('|').map(x => inline(x.trim()));
      if (cells.every(c => /^[-:]+$/.test(c.replace(/<[^>]+>/g, '')))) continue;
      out += '<tr>' + cells.map(c => `<td>${c}</td>`).join('') + '</tr>'; continue;
    }
    closeLists();
    out += `<p>${inline(line)}</p>`;
  }
  closeLists();
  if (inCode) out += '</code></pre>';
  if (inTable) out += '</table>';
  return out;
}

function matches(tool) {
  if (!searchTerm) return true;
  const hay = [tool.name, tool.description, tool.category, tool.folder,
    ...(tool.tags || []), tool.body].join(' ').toLowerCase();
  return hay.includes(searchTerm);
}

function renderNav() {
  const nav = $('#category-nav');
  nav.innerHTML = '';
  if (!activeCategory && catalog.categories.length) activeCategory = catalog.categories[0].id;
  catalog.categories.forEach(cat => {
    const count = cat.tools.filter(matches).length;
    if (searchTerm && count === 0) return;
    const el = document.createElement('div');
    el.className = 'cat-item' + (cat.id === activeCategory ? ' active' : '');
    el.innerHTML = `<span class="cat-icon">${cat.icon}</span>
      <span class="cat-name">${cat.name}</span>
      <span class="cat-count">${count}</span>`;
    el.onclick = () => { activeCategory = cat.id; selectedTool = null; $('#detail').classList.add('hidden'); renderNav(); renderGrid(); };
    nav.appendChild(el);
  });
}

function renderGrid() {
  const grid = $('#tool-grid');
  grid.innerHTML = '';
  let cat = catalog.categories.find(c => c.id === activeCategory);
  let tools = cat ? cat.tools.filter(matches) : [];
  if (searchTerm) {
    // 搜索时跨分类展示
    tools = catalog.categories.flatMap(c => c.tools.filter(matches));
  }
  $('#tool-count').textContent = `${tools.length} 个工具` + (searchTerm ? `（跨全部分类）` : cat ? ` · ${cat.name}` : '');

  if (!tools.length) {
    grid.innerHTML = `<div class="empty"><div class="empty-icon">🔍</div>
      <div>${searchTerm ? '没有匹配的工具' : '这里还没有工具'}</div>
      <div style="margin-top:8px;font-size:12px">按《工具开发规范》把工具文件夹放进 tools 目录即可</div></div>`;
    return;
  }
  tools.forEach(tool => {
    const card = document.createElement('div');
    const bad = !tool.hasMd || !tool.exe;
    card.className = 'tool-card' + (bad ? ' error' : '') + (selectedTool && selectedTool.id === tool.id ? ' selected' : '');
    const badge = tool.updateAvailable ? `<span class="card-badge update">● 有更新 v${tool.remoteVersion || '?'}</span>`
      : tool.exeMismatch ? '<span class="card-badge warn">exe 名不符</span>'
      : !tool.exe ? '<span class="card-badge warn">缺 exe</span>'
      : !tool.hasMd ? '<span class="card-badge warn">缺说明</span>' : '';
    card.innerHTML = `${badge}
      <div class="card-icon">${tool.icon}</div>
      <div class="card-name">${tool.name}</div>
      <div class="card-desc">${tool.description}</div>
      <div class="card-tags">${(tool.tags || []).slice(0, 4).map(t => `<span class="tag">${t}</span>`).join('')}
        ${tool.version ? `<span class="tag">v${tool.version}</span>` : ''}</div>`;
    card.onclick = () => showDetail(tool);
    grid.appendChild(card);
  });
}

function showDetail(tool) {
  selectedTool = tool;
  $('#detail').classList.remove('hidden');
  $('#detail-icon').textContent = tool.icon;
  $('#detail-name').textContent = tool.name;
  const parts = [tool.category, tool.version ? 'v' + tool.version : '', tool.author].filter(Boolean);
  $('#detail-meta').textContent = parts.join(' · ') + (tool.exe ? ' · ' + tool.exe.split(/[\\/]/).pop() : '');
  $('#detail-body').innerHTML = renderMarkdown(tool.body);
  const btn = $('#btn-launch');
  btn.disabled = !tool.exe;
  btn.textContent = tool.exe ? '▶ 启动工具' : '无可启动的 exe';
  const updBtn = $('#btn-update-tool');
  if (updBtn) {
    updBtn.classList.toggle('hidden', !tool.updateAvailable);
    if (tool.updateAvailable) updBtn.textContent = `⬆ 有更新 v${tool.remoteVersion || '?'}，点此升级`;
  }
  document.querySelectorAll('.tool-card').forEach(c => c.classList.remove('selected'));
  renderGrid();
}

async function launch() {
  if (!selectedTool) return;
  const r = await window.api.launch(selectedTool);
  if (r.ok) toast(`已启动 ${selectedTool.name}（PID ${r.pid}）`);
  else toast(r.error, true);
}

async function refresh() {
  const data = await window.api.scan();
  catalog = data;
  renderNav();
  renderGrid();
  $('#detail').classList.add('hidden');
  selectedTool = null;
  if (data.warnings && data.warnings.length) console.warn('[GeekHub] 扫描提示:', data.warnings);
  toast(`已加载 ${data.categories.length} 个分类、${data.categories.reduce((n, c) => n + c.tools.length, 0)} 个工具`);
}

// 主题切换（深色 / 浅色）
if (window.api && window.api.onUiTheme) {
  window.api.onUiTheme((t) => {
    document.documentElement.setAttribute('data-theme', t);
  });
}

// 事件绑定
$('#search').addEventListener('input', e => {
  searchTerm = e.target.value.trim().toLowerCase();
  $('#search-clear').style.display = searchTerm ? 'block' : 'none';
  renderNav(); renderGrid();
});
$('#search-clear').onclick = () => {
  $('#search').value = ''; searchTerm = '';
  $('#search-clear').style.display = 'none';
  renderNav(); renderGrid();
};
$('#btn-refresh').onclick = refresh;
$('#detail-close').onclick = () => { $('#detail').classList.add('hidden'); selectedTool = null; renderGrid(); };
$('#btn-launch').onclick = launch;
// 升级已安装工具：走工具市场安装通道（force=清缓存拉最新），保留用户数据目录
const _upb = $('#btn-update-tool');
if (_upb) _upb.onclick = async () => {
  if (!selectedTool) return;
  const t = selectedTool;
  if (_upb.dataset.installing === '1') {
    await window.api.toolmarketCancel({ category: t.category, dir: t.folder });
    return;
  }
  _upb.dataset.installing = '1'; _upb.textContent = '⏹ 取消升级'; _upb.style.background = '#e5645f';
  const r = await window.api.toolmarketInstall({ category: t.category, dir: t.folder, exe: '', force: true });
  delete _upb.dataset.installing; _upb.style.background = '';

  if (r.cancelled) { _upb.textContent = `⬆ 有更新 v${t.remoteVersion || '?'}，点此升级`; return toast('已取消升级：' + t.name); }
  if (r.error) { _upb.textContent = '升级失败，重试'; return toast('升级失败：' + r.error, true); }
  toast(`已升级 ${t.name} 到 v${t.remoteVersion || '最新'}`);
  await refresh();
};
$('#btn-open-dir').onclick = () => { if (selectedTool) window.api.openFolder(selectedTool.dir); };
// 卸载本地工具：两步确认防误触，删除 tools/<分类>/<工具>/ 整个目录
const _ub = $('#btn-uninstall-tool');
_ub.onclick = async () => {
  if (!selectedTool) return;
  if (_ub.dataset.confirm !== '1') {
    _ub.dataset.confirm = '1';
    _ub.textContent = '确认卸载？';
    setTimeout(() => { if (_ub.isConnected) { _ub.dataset.confirm = ''; _ub.textContent = '🗑 卸载'; } }, 4000);
    return;
  }
  _ub.dataset.confirm = '';
  _ub.disabled = true; _ub.textContent = '卸载中…';
  const r = await window.api.toolUninstall(selectedTool.id);
  _ub.disabled = false; _ub.textContent = '🗑 卸载';
  if (!r.ok) return toast('卸载失败：' + r.error, true);
  toast(`已卸载 ${selectedTool.name}`);
  _toolData = null;   // 清工具市场缓存：下次进入重新拉线上安装状态，避免仍显示"已安装"
  $('#detail').classList.add('hidden');
  selectedTool = null;
  refresh();
};
$('#btn-min').onclick = () => window.api.min();
$('#btn-max').onclick = () => window.api.max();
$('#btn-hide').onclick = () => window.api.hideToBall();
$('#btn-close').onclick = () => window.api.close();

refresh();

/* ===== 一级菜单 / 助手系统 / 设置 ===== */
const REALM_COLORS = ['#9e9e9e','#4caf50','#03a9f4','#2196f3','#3f51b5','#9c27b0','#673ab7','#ff9800','#ff5722','#ffd700'];

function switchPage(page) {
  document.querySelectorAll('.topnav-item').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  ['tools','pet','monitor','efficiency','market','toolmarket','desktop','settings'].forEach(p => {
    const el = document.getElementById('page-' + p);
    if (el) el.classList.toggle('page-hidden', p !== page);
  });
  if (page === 'pet') { refreshGrowth(); refreshPetModels(); refreshBond(); refreshDaily(); }
  if (page === 'monitor') { refreshMonitor(); startMonitorLoop(); }
  if (page === 'efficiency') refreshClipboard();
  if (page === 'desktop') refreshDesktop();
  if (page === 'tools') refresh();
  if (page === 'market') initMarket();
  if (page === 'toolmarket') initToolMarket();
  if (page === 'settings') refreshSettings();
}
document.querySelectorAll('.topnav-item').forEach(b => b.onclick = () => switchPage(b.dataset.page));
// 主进程让渲染层跳到指定页面（AI 助手打开工具 / 右键助手设置）
// 格式：'page' 或 'page:sub'（如 pet:shop 表示助手页→金币商店）
if (window.api.onGotoPage) window.api.onGotoPage((target) => {
  const [page, sub] = String(target || '').split(':');
  switchPage(page);
  if (page === 'pet' && sub) {
    const nav = document.querySelector('[data-pet="' + sub + '"]');
    if (nav) nav.click();
  }
});

async function refreshGrowth() {
  try {
    const g = await window.api.growth();
    const rm = await window.api.runMode();
    const src = await window.api.switchSources();
    const color = g.color || REALM_COLORS[g.realmIndex] || '#7c5cff';
    // 境界名 / 星级 / 阶数
    $('#grow-realm').textContent = g.realm || '斗者';
    $('#grow-realm').style.color = color;
    $('#grow-star').textContent = g.starLabel || '一星';
    $('#grow-star').style.color = color;
    $('#grow-stage').textContent = `第 ${g.stage || 1} 阶 / ${g.maxStage || 90}`;
    $('#grow-avatar').textContent = ['🐾','🌱','⚔️','💫','👑','🔥','🌌','⭐','☄️','💎'][g.realmIndex] || '🐾';
    $('#grow-avatar').style.background = color;
    // 进度条（本星 → 下一星）
    const bar = $('#grow-progress');
    bar.style.width = Math.round((g.progress || 0) * 100) + '%';
    bar.style.background = `linear-gradient(90deg, ${color}, #4fc3f7)`;
    const mins = Math.floor((g.onlineMs || 0) / 60000);
    $('#grow-exp').textContent = `经验 ${g.exp || 0}${g.nextExp ? ' / ' + g.nextExp : '（已至巅峰）'} · 在线 ${mins} 分钟`;
    $('#grow-next').textContent = g.nextName ? `下一小境：${g.nextName}` : '🎊 已修炼至最高境界';
    // 修炼规则区：当前体系境界链与结构说明
    const rlist = $('#grow-realm-list');
    if (rlist) rlist.textContent = (g.realms || []).join(' → ');
    const gd = $('#grow-desc');
    if (gd) gd.textContent = `${g.systemName || '斗破苍穹'} · ${g.desc || '10 大境界 × 9 星'}`;
    const gt = $('#grow-total');
    if (gt) gt.textContent = `${g.maxStage || 90} 阶`;
    // 体系切换按钮
    $('#sys-current').textContent = g.systemName || '斗破苍穹';
    const sg = $('#system-grid');
    if (sg && (!sg._built || sg._built !== (g.systems || []).map(s => s.key).join(','))) {
      sg.innerHTML = '';
      (g.systems || []).forEach(s => {
        const b = document.createElement('button');
        b.className = 'sys-btn' + (s.key === g.system ? ' active' : '');
        b.dataset.key = s.key;
        b.innerHTML = `${s.name}<span class="sys-unit">${s.desc || ''}</span>`;
        b.onclick = async () => {
          if (s.key === g.system) return;
          const r = await window.api.setLevelSystem(s.key);
          if (r && r.ok) { sg._built = null; await refreshGrowth(); }
        };
        sg.appendChild(b);
      });
      sg._built = (g.systems || []).map(s => s.key).join(',');
    }
    if (sg) [...sg.querySelectorAll('.sys-btn')].forEach(b => b.classList.toggle('active', b.dataset.key === g.system));
    // 十重境界阶梯（切换体系时按 system 重建）
    const ladder = $('#realm-ladder');
    const ladderKey = (g.system || '') + ':' + g.realmIndex;
    if (ladder && ladder._built !== ladderKey) {
      ladder.innerHTML = '';
      (g.realms || []).forEach((r, i) => {
        const el = document.createElement('div');
        const passed = i < g.realmIndex, current = i === g.realmIndex;
        el.className = 'realm-step' + (passed ? ' passed' : '') + (current ? ' current' : '');
        el.style.setProperty('--rc', (g.realmColors || REALM_COLORS)[i]);
        el.innerHTML = `<div class="realm-dot">${passed ? '✓' : current ? '◆' : '·'}</div><div class="realm-nm">${r}</div>`;
        ladder.appendChild(el);
      });
      ladder._built = ladderKey;
    }
    $('#grow-model').textContent = (await window.api.currentModel()).display;
    $('#grow-mode').textContent = rm.mode === 'timer' ? `定时切换（每 ${rm.interval} 秒）` : '固定模式';
    $('#grow-source').textContent = src.current || '♥ 喜欢的';
  } catch (e) { console.warn('[GeekHub] growth:', e); }
}

async function refreshEconomyBar() {
  try {
    const e = await window.api.economy();
    const c = $('#shop-coins'); if (c) c.textContent = e.coins;
  } catch (err) {}
}
async function refreshShop() {
  try {
    const [e, items] = await Promise.all([window.api.economy(), window.api.shopItems()]);
    $('#shop-coins').textContent = e.coins;
    const box = $('#shop-list'); box.innerHTML = '';
    const cat = document.querySelector('#shop-tabs .bag-tab.active')?.dataset.shop || 'all';
    const kw = $('#shop-search').value.trim().toLowerCase();
    const shown = items.filter(it => (cat === 'all' || it.type === cat) && (!kw || it.name.toLowerCase().includes(kw) || (it.desc||'').toLowerCase().includes(kw)));
    box.innerHTML = `<div class="tip" style="grid-column:1/-1">显示 ${shown.length} / ${items.length} 件商品</div>`;
    shown.forEach(it => {
      const el = document.createElement('div'); el.className = 'shop-item';
      el.innerHTML = `<div class="si-top"><span class="si-icon">${it.icon}</span><span class="si-name">${it.name}</span><span class="si-price">🪙 ${it.price}</span></div>
        <div class="si-desc">${it.desc || ''}</div>`;
      const b = document.createElement('button'); b.className = 'ghost-btn si-btn'; b.textContent = '购买';
      b.onclick = async () => {
        const r = await window.api.shopBuy(it.key, 1);
        toast(r.msg, !r.ok);
        if (r.ok) { refreshShop(); refreshBond(); }
      };
      el.appendChild(b); box.appendChild(el);
    });
  } catch (e) { console.warn('[GeekHub] shop:', e); }
}
let _bagFilter = 'all';
let _bagDrag = null;   // { from, key, sx, sy, moved }
function startBagDrag(ev, from, key) {
  if (ev.button !== 0) return;
  ev.preventDefault();
  _bagDrag = { from, key, sx: ev.clientX, sy: ev.clientY, moved: false };
  document.querySelectorAll('.bag-slot').forEach(s => s.classList.remove('dragover'));
}
document.addEventListener('mousemove', (ev) => {
  if (!_bagDrag) return;
  if (!_bagDrag.moved && Math.hypot(ev.clientX - _bagDrag.sx, ev.clientY - _bagDrag.sy) > 6) _bagDrag.moved = true;
  if (!_bagDrag.moved) return;
  const target = document.elementFromPoint(ev.clientX, ev.clientY);
  const slot = target && target.closest ? target.closest('.bag-slot') : null;
  document.querySelectorAll('.bag-slot').forEach(s => s.classList.remove('dragover'));
  if (slot) slot.classList.add('dragover');
});
document.addEventListener('mouseup', async (ev) => {
  if (!_bagDrag) return;
  const d = _bagDrag; _bagDrag = null;
  document.querySelectorAll('.bag-slot').forEach(s => s.classList.remove('dragover'));
  if (!d.moved) { useBagItem(d.key); return; }   // 没拖动 = 点击使用
  const target = document.elementFromPoint(ev.clientX, ev.clientY);
  const slot = target && target.closest ? target.closest('.bag-slot') : null;
  if (slot && Number(slot.dataset.slot) !== d.from) {
    await window.api.bagMove(d.from, Number(slot.dataset.slot));
    refreshBag();
  }
});
async function refreshBag() {
  try {
    const [e, items, layout] = await Promise.all([window.api.economy(), window.api.shopItems(), window.api.bagLayout()]);
    const grid = $('#bag-grid');
    if (!grid) return;
    grid.innerHTML = '';
    _bagFilter = document.querySelector('#bag-tabs .bag-tab.active')?.dataset.bag || 'all';
    const keys = Object.keys(layout).sort((a,b)=>Number(a)-Number(b));
    const totalItems = Object.values(e.inventory).reduce((n,v)=>n+v,0);
    $('#bag-count').textContent = totalItems + ' 件';
    // 30 格布局（6x5）
    for (let i = 0; i < 30; i++) {
      const key = layout[i];
      const it = key ? items.find(x => x.key === key) : null;
      const show = key && (_bagFilter === 'all' || (it && it.type === _bagFilter));
      const el = document.createElement('div');
      el.className = 'bag-slot' + (!show ? ' empty-item' : '');
      el.dataset.slot = i;
      if (key) {
        el.className += ' has-item';
        el.innerHTML = `<span class="bi">${it?.icon || '📦'}</span><span class="bn">${it?.name || key}</span>
          ${e.inventory[key] > 1 ? `<span class="bq">×${e.inventory[key]}</span>` : ''}
          ${it?.rarity && it.rarity !== '普通' ? `<span class="br">${it.rarity}</span>` : ''}`;
        el.title = `${it?.name || key} · ${it?.desc || ''}（拖动换格，点击使用）`;
        el.onmousedown = (ev) => startBagDrag(ev, i, key);
      }
      grid.appendChild(el);
    }
  } catch (e) { console.warn('[GeekHub] bag:', e); }
}
async function useBagItem(key) {
  const items = await window.api.shopItems();
  const it = items.find(x => x.key === key);
  let r;
  if (it && it.type === 'outfit') r = await window.api.outfitEquip(key);
  else r = await window.api.bagUse(key);
  toast(r.msg, !r.ok);
  refreshBag(); refreshBond(); refreshEconomyBar();
}
// HSL → CSS 颜色（预览用）
function hslCss(h, s, v) {
  // v 是 HSV 明度，近似转 HSL 亮度
  const l = v * (1 - s/2);
  const sl = (v - l) / Math.min(l, 1 - l) || 0;
  return `hsl(${Math.round(h*360)}, ${Math.round(sl*100)}%, ${Math.round(l*100)}%)`;
}
function updateDyePreview() {
  const h = Number($('#dye-hue').value)/100, s = Number($('#dye-sat').value)/100, v = Number($('#dye-val').value)/100;
  $('#dye-preview').style.background = hslCss(h, s, v);
}
$('#dye-hue').addEventListener('input', updateDyePreview);
$('#dye-sat').addEventListener('input', updateDyePreview);
$('#dye-val').addEventListener('input', updateDyePreview);

async function refreshOutfits() {
  try {
    const list = await window.api.outfitList();
    const box = $('#outfit-list');
    if (!box) return;
    box.innerHTML = '';
    list.forEach(o => {
      const el = document.createElement('div');
      el.className = 'outfit-card' + (o.current ? ' current' : '');
      el.innerHTML = `${o.thumb ? `<img src="file:///${o.thumb.replace(/\\/g,'/')}">` : '<div style="height:160px;display:flex;align-items:center;justify-content:center;font-size:40px">👗</div>'}
        <div class="oc-nm">${o.display}</div>
        <div class="oc-tag">${o.current ? '✓ 穿着中' : '点击换上'}</div>`;
      el.onclick = async () => {
        if (o.current) return;
        const r = await window.api.outfitSwitch(o.name);
        toast(r.msg, !r.ok);
        refreshOutfits(); refreshGrowth();
      };
      box.appendChild(el);
    });
  } catch (e) { console.warn('[GeekHub] outfits:', e); }
}

// 一键生成 4 套配色
$('#btn-dye-auto').onclick = async () => {
  const b = $('#btn-dye-auto'); b.disabled = true; b.textContent = '生成中…';
  const r = await window.api.dyeVariants({});
  b.disabled = false; b.textContent = '✨ 一键生成4套配色';
  toast(r.ok ? `已生成 ${r.variants.length} 套配色！` : ('生成失败：' + r.error), !r.ok);
  if (r.ok) { refreshOutfits(); refreshGrowth(); }
};
// 自定义上色面板
$('#btn-dye-custom').onclick = () => { $('#dye-panel').classList.toggle('hidden'); updateDyePreview(); };
$('#btn-dye-apply').onclick = async () => {
  const b = $('#btn-dye-apply'); b.disabled = true; b.textContent = '生成中…';
  const r = await window.api.dyeCustom({
    hue: Number($('#dye-hue').value)/100,
    sat: Number($('#dye-sat').value)/100,
    val: Number($('#dye-val').value)/100,
    name: $('#dye-name').value.trim() || '我的配色'
  });
  b.disabled = false; b.textContent = '生成并穿上';
  toast(r.ok ? '配色已生成！' : ('失败：' + r.error), !r.ok);
  if (r.ok) { refreshOutfits(); refreshGrowth(); }
};

async function refreshDress() {
  try {
    const [score, slots] = await Promise.all([window.api.outfitScore(), window.api.equipSlots()]);
    $('#dress-score').textContent = score.total;
    $('#dress-rank').textContent = score.rank + (score.pieces.length === score.maxPieces ? ' · 完整套装！' : '');
    $('#dress-sub').textContent = `已装备 ${score.pieces.length}/${score.maxPieces} 个部位`;
    const box = $('#dress-slots'); box.innerHTML = '';
    slots.forEach(sl => {
      const piece = score.pieces.find(p => p.slot === sl.key);
      const el = document.createElement('div');
      el.className = 'dress-slot' + (piece ? ' filled' : '');
      el.innerHTML = `<div class="ds-icon">${piece ? piece.icon : sl.icon}</div>
        <div class="ds-name">${piece ? piece.name : '未装备'}</div>
        <div class="ds-slot">${sl.name}${piece ? ' · ' + (piece.rarity||'普通') + ' · ' + (piece.score||0) + '分' : ''}</div>`;
      if (piece) {
        const b = document.createElement('button'); b.className = 'ghost-btn'; b.textContent = '脱下';
        b.onclick = async () => { const r = await window.api.outfitUnequip(sl.key); toast(r.msg, !r.ok); refreshDress(); refreshBag(); };
        el.appendChild(b);
      }
      box.appendChild(el);
    });
  } catch (e) { console.warn('[GeekHub] dress:', e); }
}

let _workTimer = null;
async function refreshWork() {
  try {
    const [jobs, st] = await Promise.all([window.api.workJobs(), window.api.workStatus()]);
    const box = $('#work-list'); box.innerHTML = '';
    const prog = $('#work-progress');
    if (st.active) {
      prog.classList.remove('hidden');
      const job = jobs.find(j => j.key === st.job);
      const pct = job ? Math.max(0, Math.min(100, (1 - st.remaining / job.duration) * 100)) : 0;
      $('#work-progress-bar').style.width = pct + '%';
      $('#work-progress-text').textContent = `${job ? job.name : '打工中'} · 还剩 ${st.remaining} 秒`;
      $('#work-status').textContent = '打工中…';
    } else {
      prog.classList.add('hidden'); $('#work-status').textContent = '空闲中';
    }
    jobs.forEach(j => {
      const el = document.createElement('div'); el.className = 'work-item';
      el.innerHTML = `<div class="si-top"><span class="si-icon">${j.icon}</span><span class="si-name">${j.name}</span></div>
        <div class="si-desc">${j.desc} · 经验 +${j.exp} · 体力 -${j.energy}</div>`;
      const b = document.createElement('button'); b.className = 'ghost-btn si-btn';
      b.textContent = st.active ? '忙碌中' : '去打工'; b.disabled = st.active;
      b.onclick = async () => { const r = await window.api.workStart(j.key); toast(r.msg, !r.ok); refreshWork(); refreshBond(); };
      el.appendChild(b); box.appendChild(el);
    });
    if (st.active && !_workTimer) {
      _workTimer = setInterval(() => {
        if (document.getElementById('pet-work').classList.contains('hidden')) { clearInterval(_workTimer); _workTimer = null; return; }
        refreshWork();
      }, 1000);
    }
  } catch (e) { console.warn('[GeekHub] work:', e); }
}

async function refreshDaily() {
  try {
    const d = await window.api.dailyState();
    const giftTxt = d.todayGift ? ` · 今日奖励 ${d.todayGift.icon}${d.todayGift.name}` : '';
    const coinTxt = d.nextCoinIn ? ` · 再签 ${d.nextCoinIn} 天得金币` : '';
    $('#daily-streak').textContent = `连续签到 ${d.streak} 天` + giftTxt + coinTxt + (d.checked ? ' · 今日已签到' : '');
    $('#btn-checkin').disabled = d.checked;
    $('#btn-checkin').textContent = d.checked ? '已签到' : '签到';
    const box = $('#daily-tasks');
    if (!box) return;
    box.innerHTML = '';
    d.tasks.forEach(t => {
      const el = document.createElement('div');
      el.className = 'daily-task';
      const pg = Math.round(t.progress * 100);
      el.innerHTML = `<span class="nm">${t.name}</span><span class="pg">${pg}% · +${t.reward}经验</span>`;
      const b = document.createElement('button');
      b.className = 'ghost-btn';
      if (t.done) { b.textContent = '已领取'; b.disabled = true; }
      else if (t.progress >= 1) { b.textContent = '领取'; }
      else { b.textContent = '进行中'; b.disabled = true; }
      b.onclick = async () => { const r = await window.api.dailyClaim(t.key); toast(r.msg, !r.ok); refreshDaily(); refreshGrowth(); };
      el.appendChild(b);
      box.appendChild(el);
    });
  } catch (e) { console.warn('[GeekHub] daily:', e); }
}
$('#btn-checkin').onclick = async () => {
  const r = await window.api.dailyCheckin();
  toast(r.msg, !r.ok);
  refreshDaily(); refreshGrowth(); refreshEconomyBar();
};

async function refreshBond() {
  try {
    const st = await window.api.petState();
    $('#bond-aff').textContent = st.affection || 0;
    $('#bond-title').textContent = st.title || '初识';
    $('#bond-affbar').style.width = Math.min(100, (st.affection || 0)) + '%';
    $('#bond-mood').textContent = st.mood || 0;
    $('#bond-moodlabel').textContent = st.moodLabel || '平静';
    $('#bond-moodbar').style.width = (st.mood || 0) + '%';
    // 食物按钮：显示背包剩余数（每次刷新更新，没有的置灰）
    const foodsBox = $('#bond-foods');
    if (foodsBox) {
      const foods = await window.api.petFoods();
      const eco = await window.api.economy();
      const counts = eco.inventory || {};
      foodsBox.innerHTML = '';
      foods.forEach(f => {
        const n = counts[f.key] || 0;
        const b = document.createElement('button');
        b.className = 'ghost-btn';
        b.style.cssText = 'padding:6px 12px;font-size:12px' + (n ? '' : ';opacity:.45');
        b.textContent = `${f.icon} ${f.name} ×${n}`;
        b.disabled = !n;
        b.title = n ? `背包剩余 ${n} 个` : '背包里没有，请到商店购买';
        b.onclick = () => doInteract('feed', f.key);
        foodsBox.appendChild(b);
      });
    }
    // 装扮按钮
    const ob = $('#bond-outfits');
    if (ob) {
      const outfits = await window.api.petOutfits();
      ob.innerHTML = '';
      outfits.forEach(o => {
        const b = document.createElement('button');
        b.className = 'outfit-btn' + (st.outfit === o.key ? ' on' : '');
        b.textContent = o.icon + ' ' + o.name;
        b.onclick = () => doInteract('outfit', o.key);
        ob.appendChild(b);
      });
    }
  } catch (e) { console.warn('[GeekHub] bond:', e); }
}
async function doInteract(kind, arg) {
  const r = await window.api.petInteract(kind, arg);
  if (r && r.ok === false) { toast(r.msg || '操作失败', true); return; }
  if (r && r.msg) toast(r.msg);
  refreshBond();
}
document.querySelectorAll('[data-petact]').forEach(b => b.onclick = () => doInteract(b.dataset.petact));

// 模型市场 tab
let _localModels = [];
let _marketInited = false;
document.querySelectorAll('.market-tab').forEach(b => b.onclick = () => {
  document.querySelectorAll('.market-tab').forEach(x => x.classList.toggle('active', x === b));
  const isLocal = b.dataset.mtab === 'local';
  $('#mtab-online').classList.toggle('hidden', isLocal);
  $('#mtab-local').classList.toggle('hidden', !isLocal);
  if (isLocal) loadLocalModels(); else loadMarketList($('#market-source').value);
});
document.querySelectorAll('#bag-tabs .bag-tab').forEach(b => b.onclick = () => { document.querySelectorAll('#bag-tabs .bag-tab').forEach(x => x.classList.toggle('active', x === b)); refreshBag(); });
document.querySelectorAll('#shop-tabs .bag-tab').forEach(b => b.onclick = () => { document.querySelectorAll('#shop-tabs .bag-tab').forEach(x => x.classList.toggle('active', x === b)); refreshShop(); });
$('#shop-search').addEventListener('input', () => refreshShop());
$('#local-search').addEventListener('input', () => renderLocalModels());
$('#local-filter').addEventListener('change', () => renderLocalModels());

async function loadLocalModels() {
  _localModels = await window.api.localModels();
  const sel = $('#local-filter');
  const sources = [...new Set(_localModels.map(m => m.source))].sort();
  sel.innerHTML = '<option value="">全部分类</option>' + sources.map(s => `<option value="${s}">${s}</option>`).join('');
  $('#local-count').textContent = _localModels.length;
  const totalMB = _localModels.reduce((n,m) => n + (m.sizeMB||0), 0);
  $('#local-summary').textContent = `共 ${_localModels.length} 个已下载模型 · 占用 ${totalMB} MB`;
  renderLocalModels();
}
function renderLocalModels() {
  const kw = $('#local-search').value.trim().toLowerCase();
  const src = $('#local-filter').value;
  const list = _localModels.filter(m => (!src || m.source === src) && (!kw || m.display.toLowerCase().includes(kw) || m.name.toLowerCase().includes(kw)));
  const box = $('#local-list'); box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="tip" style="grid-column:1/-1">没有匹配的模型</div>'; return; }
  list.forEach(m => {
    const el = document.createElement('div');
    el.className = 'local-card' + (m.current ? ' current' : '');
    const badges = (m.current ? '<span class="local-badge">使用中</span>' : '') + (m.favorite ? '<span class="local-badge fav">♥</span>' : '');
    el.innerHTML = `<div class="local-badges">${badges}</div>
      ${m.thumb ? `<img class="local-thumb" src="file:///${m.thumb.replace(/\\/g,'/')}">` : '<div class="local-thumb missing">🐾</div>'}
      <div class="local-info"><div class="local-nm" title="${m.display}">${m.display}</div>
      <div class="local-meta"><span>${m.source}</span><span>${m.sizeMB}MB</span></div></div>
      <div class="local-actions"><button class="ghost-btn use">使用</button><button class="ghost-btn fav">${m.favorite?'♥取消':'♡喜欢'}</button></div>`;
    el.querySelector('.use').onclick = async () => { await window.api.marketSetCurrent(m.name); toast('已切换为 ' + m.display); loadLocalModels(); };
    el.querySelector('.fav').onclick = async () => { await window.api.favToggle(m.name); toast(m.favorite?'已取消喜欢':'已加入喜欢'); loadLocalModels(); };
    box.appendChild(el);
  });
}
async function initMarket() {
  const sel = $('#market-source');
  if (!sel) return;
  if (!_marketInited) {
    const sources = await window.api.marketSources();
    sources.forEach(s => { const o = document.createElement('option'); o.value = s.key; o.textContent = s.name; sel.appendChild(o); });
    sel.onchange = () => loadMarketList(sel.value);
    _marketInited = true;
  }
  loadMarketList(sel.value);
}
async function loadMarketList(src) {
  const box = $('#market-list');
  if (!box) return;
  box.innerHTML = '<div class="tip">正在加载角色列表…</div>';
  const [r, owned] = await Promise.all([window.api.marketList(src), window.api.marketOwned()]);
  if (r && r.error) { box.innerHTML = `<div class="tip">加载失败：${r.error}（可能是网络或 API 限流，稍后再试）</div>`; return; }
  box.innerHTML = '';
  // 按 cat 分组渲染（hub 源带分类；其他源无 cat 时保持平铺）
  const groups = [];
  if (r.some(it => it.cat)) {
    for (const it of r) {
      let g = groups.find(x => x.cat === it.cat);
      if (!g) { g = { cat: it.cat, items: [] }; groups.push(g); }
      g.items.push(it);
    }
  } else groups.push({ cat: '', items: r });
  for (const g of groups) {
    if (g.cat) {
      const hd = document.createElement('div');
      hd.className = 'market-group-hd';
      hd.textContent = `${g.cat}（${g.items.length}）`;
      box.appendChild(hd);
    }
    g.items.forEach(item => {
      const has = owned.includes(item.alias);
      const el = document.createElement('div');
      el.className = 'market-item' + (has ? ' owned' : '');
      // hub 源带预览缩略图：jsDelivr 主通道，失败切 raw，再失败隐藏
      if (item.key === 'hub') {
        const enc = encodeURIComponent(item.alias);
        el.innerHTML = `<img class="mk-thumb" loading="lazy"
          src="https://cdn.jsdelivr.net/gh/John-HB/geekhub@main/thumbs/${enc}.png"
          onerror="if(!this.dataset.f){this.dataset.f=1;this.src='https://raw.githubusercontent.com/John-HB/geekhub/main/thumbs/${enc}.png';}else{this.style.display='none';}">`;
      }
      el.innerHTML += `<span class="nm" title="${item.name}">${item.name}${item.sizeMB ? ` <span class="mk-size">${item.sizeMB}MB</span>` : ''}${has ? '<span class="owned-tag">✓ 已下载</span>' : ''}</span>`;
      const b = document.createElement('button');
      b.className = 'ghost-btn';
      if (has) { b.textContent = '已下载'; b.disabled = true; }
      else {
        b.textContent = '下载';
        b.onclick = async () => {
          b.disabled = true; b.textContent = '下载中…';
          const res = await window.api.marketDownload({ source: item.key, name: item.name, alias: item.alias });
          if (res.error) { b.textContent = '失败'; b.disabled = false; toast('下载失败：' + res.error, true); }
          else { b.textContent = '✓ 已下载'; el.classList.add('owned'); toast(`已下载 ${item.name}`); }
        };
      }
      el.appendChild(b); box.appendChild(el);
    });
  }
}

// ===== 桌面整理 =====
let _deskItems = [], _deskGroups = {}, _deskCur = '', _deskDrag = null, _deskSelected = null;
const TYPE_ICON = { folder:'📁', shortcut:'🔗', file:'📄' };
const TYPE_LABEL = { folder:'文件夹', shortcut:'快捷方式', file:'文件' };

async function refreshDesktop() {
  try {
    initDrawerRoot();   // 首次打开该页时引导配置抽屉存放目录
    [_deskItems, _deskGroups] = await Promise.all([window.api.desktopItems(), window.api.desktopGroups()]);
    $('#desk-all-count').textContent = `（${_deskItems.length} 项）`;
    renderDeskGroups(); renderDeskItems(); renderDeskGroupItems();
    try { $('#desk-native').checked = await window.api.desktopIconsVisible(); } catch (e) {}
  } catch (e) { console.warn('[GeekHub] desktop:', e); }
}
// 抽屉存放目录：显示当前路径 + 首次配置弹窗
async function initDrawerRoot() {
  try {
    const r = await window.api.drawerRootGet();
    const el = document.querySelector('#desk-root-path');
    if (el) el.textContent = r.store;
    const d = document.querySelector('#desk-root-default');
    if (d) d.textContent = r.defaultBase;
    if (!r.configured) document.querySelector('#desk-root-modal').classList.remove('hidden');
  } catch (e) {}
}
$('#desk-root-use-default').onclick = async () => {
  const r = await window.api.drawerRootSet('');
  if (r.ok) { document.querySelector('#desk-root-modal').classList.add('hidden'); initDrawerRoot(); toast('已使用默认目录：' + r.store); }
  else toast(r.error || '设置失败', true);
};
$('#desk-root-browse').onclick = async () => {
  const p = await window.api.drawerRootPick();
  if (!p.ok) return;
  const r = await window.api.drawerRootSet(p.dir);
  if (r.ok) { document.querySelector('#desk-root-modal').classList.add('hidden'); initDrawerRoot(); toast('抽屉目录已保存：' + r.store); }
  else toast(r.error || '设置失败', true);
};
$('#desk-root-change').onclick = async () => {
  const p = await window.api.drawerRootPick();
  if (!p.ok) return;
  const r = await window.api.drawerRootSet(p.dir);
  if (r.ok) { initDrawerRoot(); toast('抽屉目录已保存：' + r.store); }
  else toast(r.error || '设置失败', true);
};
function renderDeskGroups() {  const box = $('#desk-groups'); if (!box) return;
  box.innerHTML = '';
  const all = document.createElement('div');
  all.className = 'cat-item' + (!_deskCur ? ' active' : '');
  all.innerHTML = `<span class="cat-icon">🖥</span><span class="cat-name">全部桌面图标</span><span class="cat-count">${_deskItems.length}</span>`;
  all.onclick = () => { _deskCur = ''; renderDeskGroups(); renderDeskItems(); renderDeskGroupItems(); };
  box.appendChild(all);
  Object.keys(_deskGroups).sort().forEach(g => {
    const el = document.createElement('div');
    el.className = 'cat-item' + (_deskCur === g ? ' active' : '');
    el.innerHTML = `<span class="cat-icon">📂</span><span class="cat-name">${g}</span><span class="cat-count">${_deskGroups[g].length}</span><span class="dgrp-del" title="删除组" style="opacity:.5">×</span>`;
    el.onclick = async () => {
      if (_deskSelected) {
        const r = await window.api.desktopGroupAdd(g, [_deskSelected]);
        if (!r.ok) { toast(r.error || '加入失败', true); return; }
        toast('已加入「' + g + '」');
        _deskSelected = null;
        renderDeskItems(); renderDeskGroupItems(); renderDeskGroups();
        return;
      }
      _deskCur = g; renderDeskGroups(); renderDeskItems(); renderDeskGroupItems();
    };
    // 拖到左侧组名上即可加入该组
    el.ondragover = (e) => { e.preventDefault(); el.classList.add('drop-target'); };
    el.ondragleave = () => el.classList.remove('drop-target');
    el.ondrop = async (e) => {
      e.preventDefault(); el.classList.remove('drop-target');
      if (!_deskDrag) return;
      const id = typeof _deskDrag === 'string' ? _deskDrag : _deskDrag.id;
      const r = await window.api.desktopGroupAdd(g, [id]);
      if (!r.ok) toast(r.error || '加入失败', true);
      else { if (_deskCur === g) { renderDeskItems(); renderDeskGroupItems(); } renderDeskGroups(); }
    };
    el.querySelector('.dgrp-del').onclick = async (e) => {
      e.stopPropagation();
      if (!confirm('删除文件组「' + g + '」（不会删除桌面文件）？')) return;
      await window.api.desktopGroupDelete(g);
      if (_deskCur === g) _deskCur = '';
      refreshDesktop();
    };
    box.appendChild(el);
  });
  $('#desk-title').textContent = _deskCur ? '📂 ' + _deskCur : '🖥 桌面图标';
  $('#desk-group-title').textContent = _deskCur ? `「${_deskCur}」里的项目` : '先新建一个文件组，再把图标拖进去';
}
function makeDeskItem(item, inGroup) {
  const el = document.createElement('div');
  el.className = 'desk-item'; el.dataset.id = item.id;
  el.innerHTML = `<span class="dico">${TYPE_ICON[item.type] || '📄'}</span>
    <div class="dn" title="${item.fullName}">${item.name}</div>
    <div class="dt">${TYPE_LABEL[item.type] || '文件'}</div>
    ${inGroup ? '<div class="dopen">点击打开 ↗</div>' : ''}`;
  // 异步加载图标
  window.api.desktopIcon(item.path).then(data => {
    if (data) { const ic = el.querySelector('.dico'); ic.outerHTML = `<img src="${data}" alt="">`; }
  }).catch(() => {});
  if (inGroup) {
    el.onclick = async () => {
      const r = await window.api.desktopOpen(item.target);
      if (!r.ok) toast('打开失败：' + (r.error || '未知错误'), true);
    };
  } else {
    el.draggable = true;
    if (_deskSelected === item.id) el.classList.add('selected');
    el.onclick = () => {
      _deskSelected = _deskSelected === item.id ? null : item.id;
      document.querySelectorAll('#desk-items .desk-item').forEach(x => x.classList.toggle('selected', x.dataset.id === _deskSelected));
    };
    el.ondblclick = async () => { const r = await window.api.desktopOpen(item.target); if (!r.ok) toast('打开失败', true); };
    el.ondragstart = (e) => { _deskDrag = item.id; _deskSelected = item.id; el.classList.add('dragging'); e.dataTransfer.setData('text/plain', item.id); };
    el.ondragend = () => { _deskDrag = null; el.classList.remove('dragging'); document.querySelectorAll('.desk-dropzone').forEach(z => z.classList.remove('over'));
    document.querySelectorAll('#desk-groups .cat-item').forEach(z => z.classList.remove('drop-target')); };
  }
  return el;
}
function renderDeskItems() {
  const box = $('#desk-items'); if (!box) return;
  box.innerHTML = '';
  const grouped = new Set(Object.values(_deskGroups).flat());
  const list = _deskCur ? _deskItems.filter(i => !grouped.has(i.id)) : _deskItems;
  list.forEach(item => box.appendChild(makeDeskItem(item, false)));
  if (!list.length) box.innerHTML = '<div class="desk-empty">没有可显示的桌面图标</div>';
}
function renderDeskGroupItems() {
  const box = $('#desk-group-items'); if (!box) return;
  const ids = _deskCur ? (_deskGroups[_deskCur] || []) : [];
  box.className = 'desk-grid desk-dropzone';
  box.innerHTML = '';
  ids.forEach(id => {
    const item = _deskItems.find(i => i.id === id);
    if (!item) return;
    const el = makeDeskItem(item, true);
    el.title = '点击打开 · 拖到「桌面图标」区可移出分组';
    el.draggable = true;
    el.ondragstart = (e) => { _deskDrag = { id, fromGroup:true }; el.classList.add('dragging'); e.dataTransfer.setData('text/plain', id); };
    el.ondragend = () => { _deskDrag = null; el.classList.remove('dragging'); };
    box.appendChild(el);
  });
  if (!ids.length) box.innerHTML = `<div class="desk-empty">${_deskCur ? '把上面的桌面图标拖到这里 · 也可以把项目拖回去移出' : '← 先在左侧选择一个文件组'}</div>`;
  // 拖放接收
  box.ondragover = (e) => { e.preventDefault(); box.classList.add('over'); };
  box.ondragleave = () => box.classList.remove('over');
  box.ondrop = async (e) => {
    e.preventDefault(); box.classList.remove('over');
    if (!_deskCur || !_deskDrag) return;
    const id = typeof _deskDrag === 'string' ? _deskDrag : _deskDrag.id;
    await window.api.desktopGroupAdd(_deskCur, [id]);
    refreshDesktop();
  };
  // 桌面图标区也可接收（从组里拖回 = 移出）
  const allBox = $('#desk-items');
  allBox.ondragover = (e) => { e.preventDefault(); };
  allBox.ondrop = async (e) => {
    e.preventDefault();
    if (_deskDrag && _deskDrag.fromGroup && _deskCur) {
      await window.api.desktopGroupRemove(_deskCur, [_deskDrag.id]);
      refreshDesktop();
    }
  };
}
// 新建/删除/隐藏原生图标
$('#desk-new').onclick = () => { $('#desk-newbox').classList.remove('hidden'); $('#desk-newname').value = ''; $('#desk-newname').focus(); };
$('#desk-newcancel').onclick = () => $('#desk-newbox').classList.add('hidden');
async function createDeskGroup() {
  const n = $('#desk-newname').value.trim();
  if (!n) return;
  const r = await window.api.desktopGroupCreate(n);
  if (!r.ok) { toast(r.error || '创建失败', true); return; }
  $('#desk-newbox').classList.add('hidden');
  _deskCur = n; refreshDesktop();
}
$('#desk-newok').onclick = createDeskGroup;
$('#desk-newname').addEventListener('keydown', (e) => { if (e.key === 'Enter') createDeskGroup(); if (e.key === 'Escape') $('#desk-newbox').classList.add('hidden'); });
$('#desk-refresh').onclick = () => refreshDesktop();
$('#desk-show-drawer').onclick = () => window.api.drawerToggle();
$('#desk-native').onchange = async (e) => {
  const r = await window.api.desktopIconsSet(e.target.checked);
  toast(r.ok ? (r.note || '已设置') : ('设置失败：' + r.error), !r.ok);
};

async function refreshClipboard() {
  try {
    // 记录开关（默认关闭）
    const chk = $('#clip-watch');
    if (chk) {
      chk.checked = await window.api.clipWatchGet();
      chk.onchange = async () => {
        await window.api.clipWatchSet(chk.checked);
        toast(chk.checked ? '已开启剪贴板记录（仅存本机）' : '已关闭剪贴板记录');
        refreshClipboard();
      };
    }
    const list = await window.api.clipList();
    const box = $('#clip-list');
    if (!box) return;
    box.innerHTML = '';
    if (!list.length) { box.innerHTML = '<div class="tip">还没有记录，复制点什么试试</div>'; return; }
    list.forEach(item => {
      const el = document.createElement('div');
      el.className = 'clip-item';
      const time = new Date(item.ts).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
      const text = String(item.text).slice(0, 200).replace(/</g,'&lt;');
      el.innerHTML = `<span>${text}</span><span class="clip-time">${time}</span>`;
      el.onclick = async () => { await window.api.clipCopy(item.text); toast('已复制到剪贴板'); };
      box.appendChild(el);
    });
  } catch (e) { console.warn('[GeekHub] clipboard:', e); }
}
$('#clip-clear').onclick = async () => { await window.api.clipClear(); refreshClipboard(); toast('已清空剪贴板历史'); };
$('#note-open').onclick = () => window.api.noteOpen();
$('#mdview-open').onclick = () => window.api.mdviewOpen();

let _monitorTimer = null;
function fmtUptime(sec) {
  const d = Math.floor(sec/86400), h = Math.floor(sec%86400/3600), m = Math.floor(sec%3600/60);
  return (d ? d+'天 ' : '') + h+'小时 '+m+'分';
}
async function refreshMonitor() {
  try {
    const data = await window.api.sysSnapshot();
    const s = data.snap;
    $('#stat-cpu').textContent = (s.cpu || 0) + '%';
    $('#stat-cores').textContent = '逻辑核心 ' + (s.cores || '—');
    $('#bar-cpu').style.width = (s.cpu || 0) + '%';
    $('#stat-mem').textContent = (s.mem || 0) + '%';
    $('#stat-memsub').textContent = s.memUsedMB + ' / ' + s.memTotalMB + ' MB';
    $('#bar-mem').style.width = (s.mem || 0) + '%';
    $('#stat-up').textContent = fmtUptime(s.uptime || 0);
    $('#monitor-up').textContent = '已运行 ' + fmtUptime(s.uptime || 0);
    // 联动心情
    let mood = '愉快', tip = '系统压力会影响助手心情';
    if (s.mem >= 85 || s.cpu >= 90) { mood = '😫 疲惫'; tip = '系统压力较大，助手也累了'; }
    else if (s.mem >= 70 || s.cpu >= 70) { mood = '😥 有点累'; tip = '资源占用偏高，注意清理'; }
    $('#stat-petmood').textContent = mood;
    $('#stat-pettip').textContent = tip;
    drawCpuChart(data.history || []);
  } catch (e) { console.warn('[GeekHub] monitor:', e); }
}
function drawCpuChart(hist) {
  const cv = $('#cpu-chart'); if (!cv) return;
  const ctx = cv.getContext('2d');
  const w = cv.width, h = cv.height;
  ctx.clearRect(0,0,w,h);
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--border').trim() || '#444';
  ctx.lineWidth = 1;
  for (let i=1;i<4;i++){ ctx.beginPath(); ctx.moveTo(0,h*i/4); ctx.lineTo(w,h*i/4); ctx.stroke(); }
  if (hist.length < 2) return;
  ctx.beginPath();
  ctx.strokeStyle = '#e74c3c'; ctx.lineWidth = 2;
  hist.forEach((p,i) => {
    const x = i/(hist.length-1)*w, y = h - (p.cpu||0)/100*h;
    i ? ctx.lineTo(x,y) : ctx.moveTo(x,y);
  });
  ctx.stroke();
}
function startMonitorLoop() {
  if (_monitorTimer) return;
  _monitorTimer = setInterval(() => {
    if (document.getElementById('page-monitor').classList.contains('page-hidden')) {
      clearInterval(_monitorTimer); _monitorTimer = null; return;
    }
    refreshMonitor();
  }, 3000);
}

async function refreshPetModels() {
  try {
    const m = await window.api.currentModel();
    const fav = await window.api.favList();
    $('#pet-model-info').innerHTML = `当前角色：<b>${m.display}</b><br>收藏数量：<b>${fav.length}</b> 个<br><span class="tip">右键助手可加入喜欢、切换运行模式</span>`;
  } catch (e) {}
}

async function refreshSettings() {
  try {
    const rm = await window.api.runMode();
    document.querySelectorAll('[data-runmode]').forEach(b => b.classList.toggle('active', b.dataset.runmode === rm.mode));
    $('#set-interval').value = String(rm.interval);
  } catch (e) {}
  // 主题选中态
  try {
    const theme = document.documentElement.getAttribute('data-theme') || 'dark';
    document.querySelectorAll('[data-theme-set]').forEach(b => b.classList.toggle('active', b.dataset.themeSet === theme));
  } catch (e) {}
  refreshPetSettings();
  refreshFpsRow();
}

// 助手页子菜单
// AI 助手 / 待办事项入口（打开独立窗口）
document.querySelectorAll('[data-ai-open]').forEach(el => el.onclick = () => window.api.aiOpen());
document.querySelectorAll('[data-todo-open]').forEach(el => el.onclick = () => window.api.todoOpen());
document.querySelectorAll('[data-pet]').forEach(el => el.onclick = () => {
  document.querySelectorAll('[data-pet]').forEach(x => x.classList.toggle('active', x === el));
  const pg = el.dataset.pet;
  ['growth','models','shop','bag','dress','work','quest'].forEach(k => {
    const el = document.getElementById('pet-' + k);
    if (el) el.classList.toggle('hidden', k !== pg);
  });
  if (pg === 'growth') refreshGrowth();
  else if (pg === 'shop') refreshShop();
  else if (pg === 'bag') refreshBag();
  else if (pg === 'dress') { refreshDress(); refreshOutfits(); }
  else if (pg === 'work') refreshWork();
  else if (pg === 'quest') { /* iframe 游戏自行运行，无需刷新 */ }
  else refreshPetModels();
});

$('#btn-pet-picker').onclick = () => window.api.openPicker();
$('#btn-pet-groups').onclick = () => window.api.openGroupManager();
$('#btn-pet-fav').onclick = () => window.api.openGroupManager();

document.querySelectorAll('[data-theme-set]').forEach(b => b.onclick = async () => {
  await window.api.setTheme(b.dataset.themeSet);
  document.querySelectorAll('[data-theme-set]').forEach(x => x.classList.toggle('active', x === b));
});
document.querySelectorAll('[data-runmode]').forEach(b => b.onclick = async () => {
  const cur = await window.api.runMode();
  await window.api.runModeSet({ mode: b.dataset.runmode, interval: cur.interval });
  refreshSettings();
});
$('#set-interval').onchange = async (e) => {
  const cur = await window.api.runMode();
  await window.api.runModeSet({ mode: cur.mode, interval: Number(e.target.value) });
  refreshSettings();
};
$('#btn-set-source').onclick = () => window.api.openGroupManager();

// 助手渲染帧率设置
async function measureRefresh() {
  return new Promise((res) => {
    let c = 0; const t0 = performance.now();
    const step = () => {
      c++;
      const el = performance.now() - t0;
      if (el < 1000) requestAnimationFrame(step);
      else res(Math.round(c / (el / 1000)));
    };
    requestAnimationFrame(step);
  });
}
async function refreshFpsRow() {
  try {
    const f = await window.api.petFpsGet();
    document.querySelectorAll('#fps-row [data-fps]').forEach(b => {
      b.classList.toggle('active', String(f.mode) === String(b.dataset.fps));
    });
    const hz = await measureRefresh();
    const tip = document.querySelector('#fps-tip');
    if (tip) tip.textContent = `当前屏幕实测刷新率约 ${hz}Hz；「跟随屏幕」= 桌面按 ${Math.min(120, hz)}fps 渲染（实测已跑满），画面最跟手。`;
  } catch (e) {}
}
document.querySelectorAll('#fps-row [data-fps]').forEach(b => b.onclick = async () => {
  await window.api.petFpsSet(Number(b.dataset.fps));
  refreshFpsRow();
  toast(Number(b.dataset.fps) === 0 ? '助手帧率：跟随屏幕' : '助手帧率：' + b.dataset.fps + ' fps');
});
refreshFpsRow();

if ($('#btn-open-annotate')) $('#btn-open-annotate').onclick = () => window.api.annotateToggle();

// ===== 助手外观与行为（从右键菜单挪过来的设置） =====
async function refreshPetSettings() {
  try {
    const s = await window.api.petSettingsGet();
    document.querySelectorAll('[data-petmode]').forEach(b => b.classList.toggle('active', b.dataset.petmode === s.petMode));
    document.querySelectorAll('[data-eye]').forEach(b => b.classList.toggle('active', b.dataset.eye === s.eyeSpeed));
    document.querySelectorAll('[data-size]').forEach(b => b.classList.toggle('active', b.dataset.size === s.live2dSize));
    const follow = $('#chk-follow'); if (follow) follow.checked = !!s.follow;
    const fs = $('#set-follow-speed'); if (fs) fs.value = s.followSpeed || 'normal';
    // 头像主题
    const themeGroup = $('#theme-group'), themeRow = $('#pet-theme-row');
    if (themeGroup && themeRow) {
      themeGroup.style.display = s.petMode === 'image' ? '' : 'none';
      themeRow.innerHTML = (s.themes || []).map(t => `<button class="ghost-btn" data-theme="${t}">${t}${t === s.petTheme ? ' ✓' : ''}</button>`).join('');
      themeRow.querySelectorAll('[data-theme]').forEach(b => b.onclick = async () => {
        await window.api.petSettingsSet('petTheme', b.dataset.theme); refreshPetSettings(); toast('头像主题：' + b.dataset.theme);
      });
    }
    // Live2D 角色下拉
    const sel = $('#set-live2d-model');
    if (sel) {
      sel.innerHTML = (s.models || []).map(m => `<option value="${m.name}">${m.display}</option>`).join('');
      sel.value = s.live2dModel;
    }
  } catch (e) { console.error('refreshPetSettings', e); }
}
document.querySelectorAll('[data-petmode]').forEach(b => b.onclick = async () => {
  await window.api.petSettingsSet('petMode', b.dataset.petmode); refreshPetSettings();
});
document.querySelectorAll('[data-eye]').forEach(b => b.onclick = async () => {
  await window.api.petSettingsSet('eyeSpeed', b.dataset.eye); refreshPetSettings(); toast('眼动速度已更新');
});
document.querySelectorAll('[data-size]').forEach(b => b.onclick = async () => {
  await window.api.petSettingsSet('petSize', b.dataset.size); refreshPetSettings(); toast('助手大小已更新');
});
if ($('#chk-follow')) $('#chk-follow').onchange = async e => {
  await window.api.petSettingsSet('follow', e.target.checked); toast(e.target.checked ? '助手开始跟随鼠标' : '助手已固定');
};
if ($('#set-follow-speed')) $('#set-follow-speed').onchange = async e => {
  await window.api.petSettingsSet('followSpeed', e.target.value); toast('跟随速度已更新');
};
if ($('#set-live2d-model')) $('#set-live2d-model').onchange = async e => {
  await window.api.petSettingsSet('model', e.target.value); toast('已切换角色');
};
if ($('#btn-throw')) $('#btn-throw').onclick = async () => { await window.api.petSettingsSet('throwBall', 1); };
if ($('#btn-hide-ball')) $('#btn-hide-ball').onclick = async () => { await window.api.petSettingsSet('hideBall', 1); };
if ($('#btn-open-picker')) $('#btn-open-picker').onclick = () => window.api.openPicker();
refreshPetSettings();

// ===== 软件更新（代码热更新） =====
let _updLatest = null;
const $upd = id => document.getElementById(id);
function updButtons(state) {
  // state: idle | available | downloaded
  $upd('btn-upd-apply').style.display = state === 'available' ? '' : 'none';
  $upd('btn-upd-restart').style.display = state === 'downloaded' ? '' : 'none';
}
$upd('btn-upd-check').onclick = async () => {
  const b = $upd('btn-upd-check');
  b.textContent = '检查中…'; b.disabled = true;
  $upd('upd-tip').textContent = '正在检查本地版本…';
  const r = await window.api.updaterCheck();
  b.textContent = '检查更新'; b.disabled = false;
  if (r.checkError) { $upd('upd-tip').textContent = '网络不稳定，暂时无法连接 GitHub（稍后重试即可，不影响使用）。'; return; }
  if (r.error) { $upd('upd-tip').textContent = '检查失败：' + r.error + '（稍后重试即可，不影响使用）'; return; }
  if (r.hasUpdate) {
    _updLatest = r.latest;
    $upd('upd-tip').textContent = `发现新版本 v${r.version || '?'}（当前 v${r.currentVersion || '1.0.1'}），${r.changed}/${r.total} 个文件有变化，只需下载这几个。模型与已装工具不受影响。`;
    updButtons('available');
  } else {
    $upd('upd-tip').textContent = `已是最新版本 v${r.currentVersion || '1.0.1'}。`;
    updButtons('idle');
    showUpdateDot(false);
  }
};
$upd('btn-upd-apply').onclick = async () => {
  const b = $upd('btn-upd-apply');
  b.disabled = true; b.textContent = '更新中…';
  $upd('upd-tip').textContent = '正在从 GitHub 下载有变化的文件…';
  const r = await window.api.updaterApply();
  b.disabled = false;
  if (r.error) { b.textContent = '下载并安装更新'; $upd('upd-tip').textContent = '更新失败：' + r.error; return; }
  b.textContent = '下载并安装更新';
  if (!r.needRestart && !r.files) {
    $upd('upd-tip').textContent = '代码已与最新版一致，无需重启。';
    updButtons('idle');
    return;
  }
  $upd('upd-tip').textContent = `更新完成：${r.files} 个文件已更新${r.skipped ? `，${r.skipped} 个未变跳过` : ''}。重启软件后生效。`;
  updButtons('downloaded');
  toast('更新已下载，重启后生效');
};
$upd('btn-upd-restart').onclick = () => window.api.updaterRestart();
$upd('btn-changelog').onclick = () => window.api.changelogOpen();
// 自动检查开关
(async () => {
  try {
    const chk = $upd('chk-upd-auto');
    chk.checked = await window.api.updaterAutoGet();
    chk.onchange = async () => { await window.api.updaterAutoSet(chk.checked); toast(chk.checked ? '已开启自动检查更新' : '已关闭自动检查更新'); };
  } catch (e) {}
})();
// 后台自动检查发现新版本 → 弹窗+红点角标（不自动下载）
function showUpdateDot(on) {
  try { const dot = document.getElementById('update-dot'); if (dot) dot.classList.toggle('hidden', !on); } catch (e) {}
}
try {
  window.api.onUpdateAvailable(r => {
    showUpdateDot(true);
    toast(`发现新版本 v${r.version || '?'}：${r.changed}/${r.total} 个文件有变化，设置页可一键更新`);
    $upd('upd-tip').textContent = `发现新版本 v${r.version || '?'}（当前 v${r.currentVersion || '1.0.1'}），${r.changed}/${r.total} 个文件有变化，只需下载这几个。`;
    updButtons('available');
  });
  // 对话框点「现在更新」/ 托盘点更新 → 切到设置页并自动触发检查
  window.api.onGotoUpdate(() => {
    switchPage('settings');
    $upd('btn-upd-check').click();
  });
  // 启动时读取已有更新状态（弹窗可能在上次会话已弹过）
  window.api.updaterState().then(s => { if (s && s.hasUpdate) showUpdateDot(true); }).catch(() => {});
} catch (e) {}
// 主进程推送的提示（如退出屏幕标注）
try { if (window.api.onToast) window.api.onToast(m => toast(m)); } catch (e) {}

// 打开选择器/分组窗口后刷新
window.addEventListener('focus', () => { if (!document.getElementById('page-pet').classList.contains('page-hidden')) refreshGrowth(); });
setInterval(() => {
  const petPage = document.getElementById('page-pet');
  if (petPage && !petPage.classList.contains('page-hidden') && !$('#pet-growth').classList.contains('hidden')) refreshGrowth();
}, 10000);

// ===== 工具市场：在线浏览 / 预览 / 安装 =====
let _toolData = null;
async function initToolMarket() {
  // 每次进入市场都强制拉最新清单（避免 30 分钟缓存 / CDN 旧数据导致看不到新版本）
  const box = $('#tm-list');
  box.innerHTML = '<div class="tm-empty">正在加载工具清单…</div>';
  const r = await window.api.toolmarketList(true);
  if (r.error) { box.innerHTML = `<div class="tm-empty">加载失败：${r.error}</div>`; return; }
  _toolData = r;
  const groupCount = (r.groups && r.groups.length) || 0;
  $('#tm-summary').textContent = `共 ${r.total} 个工具 · ${groupCount} 大分类 · ${r.categories} 细分类 · 点击安装到本地`;
  // 大分类下拉
  const gsel = $('#tm-group');
  if (gsel && r.groups) {
    gsel.innerHTML = '<option value="">全部分组</option>' + r.groups.map(g => `<option value="${g.id}">${g.icon} ${g.name}（${g.toolCount}）</option>`).join('');
    gsel.onchange = () => { renderToolMarket(); };
  }
  // 分类下拉
  const sel = $('#tm-category');
  sel.innerHTML = '<option value="">全部分类</option>' + r.catalog.map(c => `<option value="${c.category}">${c.category}</option>`).join('');
  sel.onchange = renderToolMarket;
  $('#tm-search').oninput = renderToolMarket;
  renderToolMarket();
}
function renderToolMarket() {
  const box = $('#tm-list');
  const group = $('#tm-group') ? $('#tm-group').value : '';
  const cat = $('#tm-category').value;
  const q = ($('#tm-search').value || '').trim().toLowerCase();
  const installed = new Set(_toolData.installed || []);
  // 构建 group 映射
  const groupOf = {};
  if (_toolData.groups) _toolData.groups.forEach(g => g.categories.forEach(c => groupOf[c] = g));
  const list = [];
  for (const c of _toolData.catalog) {
    if (cat && c.category !== cat) continue;
    if (group && (c.group !== group)) continue;
    for (const t of c.tools) {
      if (q && !((t.name + t.description + (t.tags || []).join(' ')).toLowerCase().includes(q))) continue;
      list.push(t);
    }
  }
  if (!list.length) { box.innerHTML = '<div class="tm-empty">没有匹配的工具</div>'; return; }
  const card = t => {
    const key = t.category + '/' + t.dir;
    const has = installed.has(key);
    return `<div class="tm-card">
      <div class="tm-hd"><span class="tm-ico">${t.icon || '🧰'}</span><span class="tm-name" title="${t.name}">${t.name}</span><span class="tm-cat">${t.category}</span></div>
      <div class="tm-desc">${t.description || '暂无说明'}</div>
      <div class="tm-btns">
        <button data-act="preview" data-c="${t.category}" data-d="${t.dir}">预览</button>
        <button data-act="install" data-c="${t.category}" data-d="${t.dir}" data-e="${t.exe || ''}" class="${has ? 'installed' : ''}">${has ? '更新' : '安装'}</button>
        ${has ? `<button data-act="uninstall" data-c="${t.category}" data-d="${t.dir}" class="danger">卸载</button>` : ''}
      </div></div>`;
  };
  // 有分组且未指定具体分类/搜索时，按大分类分组展示
  if (_toolData.groups && _toolData.groups.length && !cat && !q) {
    let html = '';
    for (const g of _toolData.groups) {
      const toolsInGroup = list.filter(t => groupOf[t.category] && groupOf[t.category].id === g.id);
      if (!toolsInGroup.length) continue;
      html += `<div class="market-group-hd">${g.icon} ${g.name} <span class="mk-size">${toolsInGroup.length} 个工具 · ${g.description}</span></div>`;
      html += toolsInGroup.map(card).join('');
    }
    box.innerHTML = html;
  } else {
    box.innerHTML = list.map(card).join('');
  }
  [...box.querySelectorAll('button')].forEach(b => b.onclick = async () => {
    const act = b.dataset.act, c = b.dataset.c, d = b.dataset.d;
    if (act === 'preview') {
      b.textContent = '加载中…';
      const r = await window.api.toolmarketPreview({ category: c, dir: d });
      b.textContent = '预览';
      if (r.error) return toast('预览失败：' + r.error);
      showToolPreview(c + ' / ' + d, r.md);
    } else if (act === 'install') {
      const isUpdate = b.classList.contains('installed');
      // 安装中允许再点一次取消：用 dataset.installing 标记状态，按钮不禁用
      if (b.dataset.installing === '1') {
        await window.api.toolmarketCancel({ category: c, dir: d });
        return;  // 结果由安装流程的 cancelled 返回处理
      }
      b.dataset.installing = '1';
      b.textContent = '⏹ 取消安装';
      b.classList.add('cancelling');
      const r = await window.api.toolmarketInstall({ category: c, dir: d, exe: b.dataset.e, force: isUpdate });
      delete b.dataset.installing;
      b.classList.remove('cancelling');
      if (r.cancelled) { b.textContent = isUpdate ? '更新' : '安装'; return toast('已取消安装：' + d); }
      if (r.error) { b.textContent = isUpdate ? '更新' : '安装'; return toast((isUpdate ? '更新' : '安装') + '失败：' + r.error); }
      b.textContent = '更新'; b.classList.add('installed');
      if (!isUpdate) _toolData.installed.push(c + '/' + d);
      toast(`${isUpdate ? '已更新' : '已安装'}：${d}（${r.files} 个文件）`);
      renderToolMarket();
    } else if (act === 'uninstall') {
      // 两步确认防误触
      if (b.dataset.confirm !== '1') {
        b.dataset.confirm = '1';
        b.textContent = '确认卸载？';
        setTimeout(() => { if (b.isConnected && b.dataset.confirm === '1') { b.dataset.confirm = ''; b.textContent = '卸载'; } }, 4000);
        return;
      }
      b.textContent = '卸载中…'; b.disabled = true;
      const r = await window.api.toolmarketUninstall({ category: c, dir: d });
      b.disabled = false;
      if (r.error) { b.textContent = '卸载'; b.dataset.confirm = ''; return toast('卸载失败：' + r.error); }
      const i = _toolData.installed.indexOf(c + '/' + d);
      if (i >= 0) _toolData.installed.splice(i, 1);
      toast(`已卸载：${d}`);
      renderToolMarket();
    }
  });
}
function showToolPreview(title, md) {
  let modal = $('#tool-preview-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'tool-preview-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9999;display:flex;align-items:center;justify-content:center';
    modal.innerHTML = `<div style="background:var(--panel);border:1px solid var(--border);border-radius:14px;width:min(700px,90vw);max-height:80vh;display:flex;flex-direction:column">
      <div style="padding:14px 20px;border-bottom:1px solid var(--border);display:flex;align-items:center">
        <b id="tp-title" style="flex:1"></b><button id="tp-close" style="background:none;border:none;color:var(--text);font-size:20px;cursor:pointer">×</button>
      </div><div id="tp-body" class="markdown-body" style="padding:20px 24px 32px;overflow:auto"></div>
    </div>`;
    document.body.appendChild(modal);
    modal.querySelector('#tp-close').onclick = () => modal.style.display = 'none';
    modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };
  }
  modal.querySelector('#tp-title').textContent = title;
  modal.querySelector('#tp-body').innerHTML = renderMarkdown(md);
  modal.style.display = 'flex';
}

/* ================= 像素寻宝：游戏结算接入助手系统 ================= */
// 游戏 iframe 结束时 postMessage 上报得分，这里兑换成助手的金币+经验
window.addEventListener('message', async (e) => {
  const d = e.data;
  if (!d || d.type !== 'geekhub-game-reward') return;
  try {
    if (window.api && window.api.gameReward) {
      const r = await window.api.gameReward(d.coins, d.exp);
      if (r && r.ok) toast(`🗺️ 寻宝结算：金币 +${d.coins}，经验 +${d.exp}`);
    }
  } catch (err) { console.error('game reward', err); }
});

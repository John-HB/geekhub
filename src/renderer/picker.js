(function () {
  const grid = document.getElementById('grid');
  const countEl = document.getElementById('count');
  let thumbs = {};   // name -> 缩略图相对路径
  let cards = {};    // name -> 卡片元素
  let allModels = [];
  let catInfo = {};
  let activeCat = 'all';
  const CAT_ORDER = ['all', 'clean', 'small', 'scene'];

  const thumbPaths = {};
  const thumbStamp = {};
  function thumbUrl(name) {
    const p = thumbPaths[name];
    return p ? ('file:///' + p.replace(/\\/g, '/') + '?t=' + (thumbStamp[name] || 0)) : '';
  }
  function catBadge(cat) {
    const c = { clean: ['✨干净', '#2e7d5b'], small: ['🐾Q版', '#8e5bb5'], scene: ['🏞场景', '#a06b30'] }[cat];
    return c ? `<span class="cat" style="background:${c[1]}">${c[0]}</span>` : '';
  }

  function card(m) {
    const el = document.createElement('div');
    el.className = 'card' + (m.current ? ' current' : '');
    el.dataset.name = m.name;
    const hasThumb = !!(m.thumb && thumbs[m.name]);
    el.innerHTML = `
      <div class="thumb">${hasThumb
        ? `<img src="${thumbUrl(m.name)}">`
        : `<div class="ph">🎌</div><div class="gen">缩略图生成中…</div>`}</div>
      <div class="meta"><div class="name">${m.display}</div>
      <div class="dir">${m.name}</div></div>${catBadge(m.category)}`;
    el.onclick = () => window.pickerApi.pick(m.name);
    // 图片真正加载成功后，清掉"生成中"提示
    const img0 = el.querySelector('.thumb img');
    if (img0) img0.onload = () => clearGen(el);
    // 没有缩略图的卡片：滚动到附近时优先请求生成，避免"选的和显示的不一致"
    if (!hasThumb) requestThumb(m.name);
    cards[m.name] = el;
    return el;
  }
  function clearGen(el) {
    const g = el.querySelector('.thumb .gen');
    if (g) g.remove();
  }

  // 只请求滚动到视野内的卡片，避免一次请求 60 个
  const reqQueue = [];
  let pumping = false;
  function requestThumb(name) {
    if (reqQueue.includes(name)) return;
    reqQueue.push(name);
    if (!pumping) { pumping = true; pump(); }
  }
  async function pump() {
    while (reqQueue.length) {
      const n = reqQueue.shift();
      try { window.pickerApi.requestThumb(n); } catch (e) {}
      await new Promise(r => setTimeout(r, 150));
    }
    pumping = false;
  }

  // 视口内优先
  const io = new IntersectionObserver((entries) => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        const nm = e.target.dataset && e.target.dataset.name;
        if (nm) requestThumb(nm);
      }
    });
  }, { root: null, rootMargin: '300px' });

  async function load() {
    try {
    const data = await window.pickerApi.list();
    allModels = data.models;
    catInfo = data.categoryInfo || {};
    await Promise.all(allModels.map(async (m) => {
      try {
        const p = await window.pickerApi.thumbPath(m.name);
        if (p) thumbPaths[m.name] = p;
      } catch (e) {}
    }));
    renderFilters();
    renderGrid();
    if (!allModels.length) {
      grid.innerHTML = '<div style="padding:40px;color:#9d9d9d;line-height:2">' +
        '<h3 style="color:#e8e8e8">没有找到已安装的桌宠模型</h3>' +
        '请到「模型市场 → GeekHub 精选库」下载角色，下载后会自动出现在这里。</div>';
    }
    } catch (err) {
      grid.innerHTML = '<div style="padding:40px;color:#ff8d88;line-height:2"><h3>加载失败</h3>' +
        String(err && err.message || err) + '</div>';
      countEl.textContent = '加载失败';
    }
  }
  function renderFilters() {
    const bar = document.getElementById('filters');
    bar.innerHTML = '';
    const counts = { all: allModels.length };
    allModels.forEach(m => { counts[m.category] = (counts[m.category] || 0) + 1; });
    const labels = {
      all: ['全部', '所有角色'],
      clean: [catInfo.clean ? catInfo.clean.name : '✨ 干净立绘', catInfo.clean ? catInfo.clean.desc : ''],
      small: [catInfo.small ? catInfo.small.name : '🐾 小动物 / Q版', catInfo.small ? catInfo.small.desc : ''],
      scene: [catInfo.scene ? catInfo.scene.name : '🏞 场景丰富', catInfo.scene ? catInfo.scene.desc : '']
    };
    CAT_ORDER.forEach(k => {
      if (k !== 'all' && !counts[k]) return;
      const b = document.createElement('button');
      b.className = activeCat === k ? 'active' : '';
      b.title = labels[k][1];
      b.innerHTML = `${labels[k][0]}<span class="n">${counts[k] || 0}</span>`;
      b.onclick = () => { activeCat = k; renderFilters(); renderGrid(); };
      bar.appendChild(b);
    });
  }
  function renderGrid() {
    const list = activeCat === 'all' ? allModels : allModels.filter(m => m.category === activeCat);
    countEl.textContent = `共 ${list.length} 个角色${activeCat === 'all' ? '' : '（已筛选）'} · 点击卡片切换`;
    grid.innerHTML = '';
    cards = {};
    const models = list.slice().sort((a, b) => (b.thumb - a.thumb) || a.name.localeCompare(b.name));
    for (const m of models) {
      if (m.thumb) thumbs[m.name] = true;
      const el = card(m);
      grid.appendChild(el);
      io.observe(el);
    }
  }

  // 缩略图生成完毕 → 就地更新对应卡片（不再整页重载，避免闪烁）
  window.pickerApi.onThumb(async (name) => {
    thumbs[name] = true;
    const p = await window.pickerApi.thumbPath(name);
    if (p) { thumbPaths[name] = p; thumbStamp[name] = Date.now(); }
    const el = cards[name];
    if (el) {
      const t = el.querySelector('.thumb');
      if (t) {
        clearGen(el);
        t.innerHTML = `<img src="${thumbUrl(name)}">`;
        const im = t.querySelector('img');
        if (im) im.onload = () => clearGen(el);
      }
    } else {
      load();
    }
  });
  window.pickerApi.onTheme((t) => document.documentElement.setAttribute('data-theme', t));
  document.documentElement.setAttribute('data-theme', 'dark');
  load();
})();

(function () {
  const $ = (id) => document.getElementById(id);
  const resultEl = $('result');
  const cards = {};

  async function refresh() {
    const [e, c] = await Promise.all([window.gachaApi.economy(), window.gachaApi.collection()]);
    $('coins').textContent = '金币：' + (e.coins != null ? e.coins : 0);
    $('collection').textContent = '图鉴：' + c.totalOwned + '/' + c.totalModels;
    $('shards').textContent = '碎片：' + c.shards;
    const parts = ['累计抽取 ' + c.pulls + ' 次'];
    ['ssr','sr','r','n'].forEach(k => {
      const r = c.rarity[k];
      if (r) parts.push(k.toUpperCase() + ' ' + r.owned + '/' + r.total);
    });
    $('stats').innerHTML = parts.map(s => '<span class="pill">' + s + '</span>').join('');
    return c;
  }

  function renderResult(results) {
    resultEl.innerHTML = '';
    results.forEach((r, i) => {
      const el = document.createElement('div');
      el.className = 'card';
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'opacity .25s, transform .25s';
      el.innerHTML =
        '<div class="rarity" style="background:' + r.color + '">' + r.rarityName + '</div>' +
        (r.first ? '<div class="new">NEW</div>' : '') +
        '<div class="ph">🎌</div>' +
        '<div class="meta"><div class="n">' + r.display + '</div>' +
        '<div class="d">' + (r.first ? '经验 +' + r.exp : '碎片 +' + r.shards) + '</div></div>';
      el.onclick = () => window.gachaApi.setModel(r.name);
      el.title = '点击设为桌宠';
      resultEl.appendChild(el);
      setTimeout(() => { el.style.opacity = '1'; el.style.transform = 'none'; }, i * 55);
      window.gachaApi.thumbPath(r.name).then(p => {
        if (!p) return;
        const ph = el.querySelector('.ph');
        if (!ph) return;
        const img = document.createElement('img');
        img.src = 'file:///' + p.replace(/\\/g, '/') + '?t=' + Date.now();
        img.onerror = () => {};
        ph.replaceWith(img);
      });
    });
  }

  async function pull(n) {
    const btn = n === 1 ? $('pull1') : $('pull10');
    btn.disabled = true;
    try {
      const r = await window.gachaApi.pull(n);
      if (!r.ok) { alert(r.msg || '抽取失败'); return; }
      renderResult(r.results);
      await refresh();
    } finally { btn.disabled = false; }
  }

  $('pull1').onclick = () => pull(1);
  $('pull10').onclick = () => pull(10);
  $('close').onclick = () => window.gachaApi.close();
  window.gachaApi.onTheme((t) => document.documentElement.setAttribute('data-theme', t));
  refresh();
})();

(function () {
  const img = document.getElementById('pet');
  let dragging = false, moved = false, lx = 0, ly = 0;
  let pool = [], idleSrc = '', lastRandom = -1;
  // 拖拽速度采样（用于扔出去）
  let velSamples = [];
  let fxEl = null;              // 当前一次性特效 class
  let sleepTimer = null;
  let asleep = false;

  function fileUrl(p) { return 'file:///' + String(p).replace(/\\/g, '/'); }
  function setFx(cls) {
    if (fxEl) img.classList.remove(fxEl);
    fxEl = cls || null;
    if (cls) img.classList.add(cls);
  }
  function clearFx() { setFx(null); }
  function wake() {
    if (asleep) { asleep = false; }
    clearTimeout(sleepTimer);
    sleepTimer = setTimeout(() => {
      asleep = true; clearFx(); setFx('fx-sleep');
    }, 60000);
  }

  function randomPet() {
    if (!pool.length) return;
    let i = Math.floor(Math.random() * pool.length);
    let tries = 0;
    while (i === lastRandom && pool.length > 1 && tries++ < 8) {
      i = Math.floor(Math.random() * pool.length);
    }
    lastRandom = i;
    img.src = fileUrl(pool[i]);
  }

  // 粒子特效
  function particles(chars) {
    chars = chars || ['❤', '✦'];
    for (let i = 0; i < 3; i++) {
      const el = document.createElement('div');
      el.className = 'particle';
      el.textContent = chars[i % chars.length];
      el.style.left = (40 + Math.random() * 20) + 'px';
      el.style.top = '30px';
      el.style.setProperty('--px', (Math.random() * 70 - 35) + 'px');
      el.style.setProperty('--py', (-40 - Math.random() * 30) + 'px');
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 850);
    }
  }

  window.ballApi.onPet((p) => { img.src = fileUrl(p); });
  window.ballApi.onTheme((t) => {
    window.ballApi.loadTheme(t).then((data) => {
      pool = data.pool || [];
      idleSrc = data.idle || (pool[0] || '');
      lastRandom = -1;
      if (idleSrc) img.src = fileUrl(idleSrc);
    });
  });

  // 主进程发来的运动状态 → 动画
  window.ballApi.onMotion((motion) => {
    if (asleep) return;
    clearFx();
    if (motion === 'idle') { setFx('fx-breathe'); return; }
    if (motion === 'fly') { setFx('fx-fly'); return; }
    const [kind, dir] = motion.split(':');
    if (kind === 'walk' || kind === 'run') {
      setFx(dir === 'left' ? 'fx-' + kind + ' flip' : 'fx-' + kind);
    }
  });
  window.ballApi.onFx((fx) => {
    if (fx === 'squash') { setFx('fx-squash'); setTimeout(() => setFx('fx-breathe'), 330); }
    else if (fx === 'happy') { setFx('fx-happy'); particles(['❤']); setTimeout(clearFx, 720); }
    else clearFx();
  });
  window.ballApi.onBreakthrough((d) => {
    particles(d.big ? ['✦','★','⚡'] : ['✦','⭐']);
  });

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    wake();
    dragging = true; moved = false;
    lx = e.screenX; ly = e.screenY;
    document.body.classList.add('dragging');
    window.ballApi.dragStart(e.clientX, e.clientY);   // 抓取偏移交给主进程
    randomPet();
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    // 窗口位置由主进程按全局光标驱动，这里只标记「已拖动」
    if (Math.abs(e.screenX - lx) + Math.abs(e.screenY - ly) > 2) moved = true;
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0) return;
    dragging = false;
    document.body.classList.remove('dragging');
    // 计算释放速度（px/s）
    window.ballApi.release();          // 速度由主进程采样判定
    if (!moved) {
      randomPet();
      particles(['❤', '✦']);
      window.ballApi.click();
      setTimeout(() => { if (idleSrc && !asleep) img.src = fileUrl(idleSrc); }, 300);
    }
    wake();
  });
  document.addEventListener('mouseenter', () => { if (!dragging) { wake(); randomPet(); } });
  document.addEventListener('mouseleave', () => {
    if (!dragging && idleSrc && !asleep) img.src = fileUrl(idleSrc);
  });
  document.addEventListener('contextmenu', (e) => { e.preventDefault(); wake(); window.ballApi.menu(); });

  // 初始加载
  wake();
  setFx('fx-breathe');
  window.ballApi.getTheme().then((t) => {
    window.ballApi.loadTheme(t).then((data) => {
      pool = data.pool || [];
      idleSrc = data.idle || (pool[0] || '');
      if (idleSrc) img.src = fileUrl(idleSrc);
    });
  });
})();

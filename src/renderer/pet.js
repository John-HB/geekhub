(function () {
  const $ = (id) => document.getElementById(id);
  const root = $('root'), headG = $('head-g');
  const eyeL = $('eye-l'), eyeR = $('eye-r');
  const happyL = $('eye-happy-l'), happyR = $('eye-happy-r');
  const browL = $('brow-l'), browR = $('brow-r');
  const blushL = $('blush-l'), blushR = $('blush-r');
  const mouths = ['m-smile','m-open','m-grin','m-o','m-cat','m-flat','m-wavy','m-sad','m-angry'];
  const fxLayer = $('fx'), bubble = $('bubble');
  const wrap = document.getElementById('wrap');

  /* ============ 表情系统 ============ */
  // eyes: open|happy|half|wide   brows: normal|angry|sad
  // mouth: m-*   blush: 0~1     fx: 符号数组
  const EX = {
    normal:    { eyes:'open',  brows:'normal', mouth:'m-smile', blush:.55 },
    happy:     { eyes:'happy', brows:'normal', mouth:'m-grin',  blush:.85, fx:['♪','♥'] },
    surprised: { eyes:'wide',  brows:'sad',    mouth:'m-o',     blush:.3,  fx:['!'] },
    angry:     { eyes:'half',  brows:'angry',  mouth:'m-angry', blush:.7,  fx:['#'], fxColor:'#e5484d' },
    shy:       { eyes:'happy', brows:'normal', mouth:'m-wavy',  blush:1,   fx:['♥','♥'] },
    sad:       { eyes:'half',  brows:'sad',    mouth:'m-sad',   blush:.3,  fx:['💧'] },
    dizzy:     { eyes:'half',  brows:'sad',    mouth:'m-wavy',  blush:.4,  fx:['✨','✨'] },
    sleepy:    { eyes:'half',  brows:'normal', mouth:'m-flat',  blush:.4,  fx:['Z','Z'] },
    bored:     { eyes:'half',  brows:'normal', mouth:'m-flat',  blush:.3,  fx:['…'], fxStay:true },
    sleep:     { eyes:'closed',brows:'normal', mouth:'m-flat',  blush:.35, fx:['Z z','z'], fxStay:true },
    curious:   { eyes:'open',  brows:'normal', mouth:'m-o',     blush:.3,  fx:['?'] },
    cat:       { eyes:'happy', brows:'normal', mouth:'m-cat',   blush:.8,  fx:['♪'] }
  };
  const BROWS = {
    normal: { l:'M59 75 q8 -4 16 -1', r:'M95 74 q8 -3 16 1' },
    angry:  { l:'M58 72 l17 5',       r:'M112 72 l-17 5' },
    sad:    { l:'M59 71 q8 1 15 6',   r:'M111 71 q-8 1 -15 6' }
  };
  let current = 'normal';

  function setExpression(name, holdMs) {
    const ex = EX[name] || EX.normal;
    current = name;
    // 眼睛
    eyeL.style.display = eyeR.style.display = (ex.eyes === 'happy') ? 'none' : '';
    happyL.style.display = happyR.style.display = (ex.eyes === 'happy') ? '' : 'none';
    document.body.classList.toggle('eyes-half', ex.eyes === 'half');
    document.body.classList.toggle('eyes-wide', ex.eyes === 'wide');
    // 眉毛
    const b = BROWS[ex.brows] || BROWS.normal;
    browL.setAttribute('d', b.l); browR.setAttribute('d', b.r);
    // 嘴
    mouths.forEach(m => { $(m).style.display = (m === ex.mouth) ? '' : 'none'; });
    // 腮红
    blushL.setAttribute('opacity', ex.blush); blushR.setAttribute('opacity', ex.blush);
    // 头顶符号
    renderFx(ex);
    if (holdMs) setTimeout(() => { if (current === name) setExpression('normal'); }, holdMs);
  }

  function renderFx(ex) {
    fxLayer.innerHTML = '';
    (ex.fx || []).forEach((sym, i) => {
      const el = document.createElement('div');
      el.textContent = sym;
      el.className = ex.fxStay ? 'fx-stay' : 'fx-item';
      el.style.left = (118 + (i % 2) * 16) + 'px';
      el.style.top = (8 + i * 14) + 'px';
      el.style.fontSize = (15 + (i % 2) * 3) + 'px';
      el.style.color = ex.fxColor || '#e88aa4';
      fxLayer.appendChild(el);
    });
  }

  function clearFxNow() { fxLayer.innerHTML = ''; }

  /* ============ 台词气泡 ============ */
  let bubbleT = null;
  function say(text, ms) {
    bubble.textContent = text;
    bubble.classList.add('show');
    clearTimeout(bubbleT);
    bubbleT = setTimeout(() => bubble.classList.remove('show'), ms || 1800);
  }

  /* ============ 粒子 ============ */
  function particles(chars) {
    (chars || ['♥', '✦', '♪']).forEach((c, i) => {
      const el = document.createElement('div');
      el.className = 'particle';
      el.textContent = c;
      el.style.left = (70 + Math.random() * 30) + 'px';
      el.style.top = (60 + Math.random() * 20) + 'px';
      el.style.color = ['#ff7a9c', '#ffd166', '#7ac1ff'][i % 3];
      el.style.setProperty('--px', (Math.random() * 80 - 40) + 'px');
      el.style.setProperty('--py', (-45 - Math.random() * 35) + 'px');
      wrap.appendChild(el);
      setTimeout(() => el.remove(), 900);
    });
  }

  /* ============ 眨眼 ============ */
  function blinkLoop() {
    setTimeout(() => {
      if (EX[current] && current !== 'sleep') {
        document.body.classList.add('blinking');
        setTimeout(() => document.body.classList.remove('blinking'), 130);
      }
      blinkLoop();
    }, 2400 + Math.random() * 3400);
  }

  /* ============ 眼睛/头部跟随鼠标 ============ */
  // 主进程节流发送：{dx, dy} = 光标相对窗口中心的向量
  window.ballApi.onCursor(({ dx, dy }) => {
    if (state === 'sleep') return;
    const len = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, len / 260);
    const ux = (dx / len) * k, uy = (dy / len) * k;
    const px = (ux * 5).toFixed(2), py = (uy * 4).toFixed(2);
    document.querySelectorAll('.pupil').forEach(g => {
      g.setAttribute('transform', `translate(${px} ${py})`);
    });
    headG.setAttribute('transform', `translate(${(ux * 2.4).toFixed(2)} ${(uy * 1.8).toFixed(2)}) rotate(${(ux * 3).toFixed(2)} 85 60)`);
  });

  /* ============ 行为状态机 ============ */
  let state = 'idle';            // idle | dragging | thrown | bored | sleep
  let lastInteract = Date.now();
  let idleTimer = null, boredTimer = null;
  let pokeTimes = [];

  function interact() {
    lastInteract = Date.now();
    if (state === 'bored' || state === 'sleep') wakeUp();
    restartBoredTimers();
    scheduleQuirk();
  }

  function restartBoredTimers() {
    clearTimeout(boredTimer);
    boredTimer = setTimeout(goBored, 42000);
  }

  function scheduleQuirk() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (state !== 'idle') return;
      const acts = [
        () => { setExpression('curious', 1500); say(pick(['嗯？','那边有什么？','咦…']), 1400); },
        () => { setExpression('cat', 1800); particles(['♪']); },
        () => { headG.setAttribute('transform','rotate(-7 85 60)'); setTimeout(()=>headG.setAttribute('transform',''),900); },
        () => { root.classList.add('happy'); setExpression('happy', 900); setTimeout(()=>root.classList.remove('happy'),760); },
        () => { say(pick(['发什么呆好呢…','今天天气怎么样？','嗯哼~']), 1600); }
      ];
      acts[Math.floor(Math.random() * acts.length)]();
      if (state === 'idle') scheduleQuirk();
    }, 6000 + Math.random() * 9000);
  }

  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  function goBored() {
    if (state !== 'idle') return;
    state = 'bored';
    setExpression('sleepy');
    say(pick(['好无聊啊…','有点困了…','陪我玩嘛…']), 2200);
    setTimeout(() => {
      if (state !== 'bored') return;
      root.classList.add('bored-sit');
      setExpression('bored');
    }, 2400);
  }
  function goSleep() {
    if (state !== 'bored' && state !== 'idle') return;
    state = 'sleep';
    root.classList.remove('bored-sit');
    root.classList.add('sleeping');
    setExpression('sleep');
    say('Zzz…', 1600);
  }
  function wakeUp() {
    state = 'idle';
    root.classList.remove('bored-sit', 'sleeping');
    setExpression('surprised', 900);
    say(pick(['唔…我醒了吗？','呼啊…','嗯？怎么了？']), 1500);
    particles(['✦']);
    restartBoredTimers();
  }

  /* ============ 主进程事件 ============ */
  window.ballApi.onMotion((motion) => {
    interact();
    root.classList.remove('walk', 'run', 'fly', 'squash');
    if (motion === 'fly') {
      state = 'thrown';
      root.classList.add('fly');
      setExpression('dizzy');
      say(pick(['哇————！','飞喽~','呀啊啊！']), 2000);
      return;
    }
    if (state === 'thrown' && motion !== 'fly') {
      state = 'idle';
      root.classList.add('squash');
      setTimeout(() => root.classList.remove('squash'), 360);
      setExpression('surprised', 800);
      say(pick(['晕…','好险好险','呜哇…']), 1400);
    }
    if (motion.startsWith('walk')) {
      state = 'idle';
      root.classList.add('walk');
      setExpression('normal');
    } else if (motion.startsWith('run')) {
      state = 'idle';
      root.classList.add('run');
      setExpression('happy');
    } else if (motion === 'idle') {
      root.classList.remove('walk', 'run');
      if (state === 'idle') setExpression('normal');
    }
  });

  window.ballApi.onFx((fx) => {
    interact();
    if (fx === 'squash') {
      root.classList.add('squash');
      setTimeout(() => root.classList.remove('squash'), 360);
      setExpression('dizzy', 900);
    } else if (fx === 'happy') {
      root.classList.add('happy');
      setExpression('happy');
      say(pick(['好耶！出发~','跟紧你哦~','走吧走吧！']), 1800);
      particles(['♥', '✦']);
      setTimeout(() => root.classList.remove('happy'), 780);
    }
  });

  /* ============ 交互 ============ */
  let dragging = false, moved = false, lx = 0, ly = 0;
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    interact();
    dragging = true; moved = false;
    lx = e.screenX; ly = e.screenY;
    document.body.classList.add('dragging');
    window.ballApi.dragStart(e.clientX, e.clientY);
    if (state === 'idle') {
      setExpression('surprised');
      say(pick(['哇啊！','要带我去哪？','轻点啦~']), 1500);
    }
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    if (Math.abs(e.screenX - lx) + Math.abs(e.screenY - ly) > 2) moved = true;
    if (moved && state === 'idle') { setExpression('surprised'); }
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0) return;
    dragging = false;
    document.body.classList.remove('dragging');
    window.ballApi.release();
    if (!moved) {
      // 单击：戳 → 计数判断生气
      const now = Date.now();
      pokeTimes = pokeTimes.filter(t => now - t < 4000);
      pokeTimes.push(now);
      if (pokeTimes.length >= 4) {
        pokeTimes = [];
        setExpression('angry');
        say(pick(['再戳要生气了！','哼！','(#`皿´) 别戳了！']), 2000);
        particles(['💢']);
        setTimeout(() => { if (current === 'angry') setExpression('normal'); }, 2200);
      } else {
        const mood = pick(['happy', 'cat', 'shy', 'surprised']);
        setExpression(mood);
        say(pick(['嘿嘿~','干嘛呀~','嗯？','哈喽！','(◍•ᴗ•◍)','今天也要加油哦~']), 1800);
        particles(['♥', '✦', '♪']);
        window.ballApi.click();
        setTimeout(() => { if (current === mood) setExpression('normal'); }, 1800);
      }
    }
    interact();
  });
  document.addEventListener('contextmenu', (e) => { e.preventDefault(); interact(); window.ballApi.menu(); });

  /* ============ 启动 ============ */
  blinkLoop();
  restartBoredTimers();
  scheduleQuirk();
  setExpression('normal');
  setTimeout(() => { say(pick(['你好呀~','我在这里哦','点我试试？']), 2200); }, 900);
})();

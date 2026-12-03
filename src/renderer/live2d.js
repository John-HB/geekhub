(function () {
  // 实测屏幕刷新率（rAF 频率），比 Electron 的 display.refreshRate 更准
  function measureRefresh(ms) {
    return new Promise((res) => {
      let c = 0; const t0 = performance.now();
      const step = () => {
        c++;
        const el = performance.now() - t0;
        if (el < (ms || 1200)) requestAnimationFrame(step);
        else res(Math.round(c / (el / 1000)));
      };
      requestAnimationFrame(step);
    });
  }

  const stageEl = document.getElementById('stage');
  const bubble = document.getElementById('bubble');
  // 跟随实际窗口尺寸（尺寸切换/自适应的关键）
  const W = window.innerWidth, H = window.innerHeight;
  let model = null, app = null;
  let isDragging = false;      // 拖动中：降低渲染分辨率，保证帧率跟手、不发糊

  const LINES = {
    tap: ['嘿嘿~','干嘛呀~','别戳我啦','嗯？','哈喽！','(◍•ᴗ•◍)','今天也要加油哦~',
          '怎么啦？','我在这里哦~','呼叫我吗？','摸摸看？','嘻嘻~','(￣▽￣)ノ','有什么事？'],
    drag: ['哇啊！','要带我去哪？','轻点啦~','救命——','咿呀！','哇哦~','我的帽子！'],
    fly: ['哇————！','飞喽~','呀啊啊！','我会飞啦！','啊————','嗷呜~'],
    land: ['晕…','好险好险','呜哇…','屁股着地…','着陆成功！','咳咳…'],
    pokeAngry: ['再戳要生气了！','哼！','(#`皿´)','别闹啦！','生气了哦！'],
    idle: ['伸个懒腰~','看我的！','无聊了，动一动','哼哼哈兮！','呀——','换个姿势~','嗯哼~',
           '活动一下筋骨','好闲呀~','来段舞蹈！','转圈圈~','休息一下下'],
    work: ['搬砖中，勿扰~','赚钱养家！','努力打工中…','叮！金币+1','今天也要努力！'],
    workdone: ['回来啦！','打工结束~','累但充实！','赚到钱啦！','给你带了礼物~'],
    item: ['好吃！','好喜欢~','谢谢你！','嘿嘿，收下了','哇！这是什么！'],
    hungry: ['肚子饿了…','想吃小鱼干~','有吃的吗？','咕噜咕噜…'],
    sleepy: ['好困呀…','打个哈欠~','想睡觉了…','zzZ...'],
    birthday: ['今天是我的节日吗？','Happy Birthday to me!','收到祝福啦~']
  };
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  let wasFlying = false;

  let bubbleT = null;
  function say(t, ms) {
    bubble.textContent = t;
    bubble.classList.add('show');
    clearTimeout(bubbleT);
    bubbleT = setTimeout(() => bubble.classList.remove('show'), ms || 1800);
  }
  function particles(chars) {
    (chars || ['♥', '✦', '♪']).forEach((c, i) => {
      const el = document.createElement('div');
      el.className = 'particle';
      el.textContent = c;
      el.style.left = (100 + Math.random() * 40) + 'px';
      el.style.top = (120 + Math.random() * 30) + 'px';
      el.style.color = ['#ff7a9c', '#ffd166', '#7ac1ff'][i % 3];
      el.style.setProperty('--px', (Math.random() * 80 - 40) + 'px');
      el.style.setProperty('--py', (-45 - Math.random() * 35) + 'px');
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 900);
    });
  }
  function squash() {
    stageEl.classList.add('squash');
    setTimeout(() => stageEl.classList.remove('squash'), 360);
  }

  async function boot() {
    app = new PIXI.Application({
      width: W, height: H, backgroundAlpha: 0, autoStart: true,
      resolution: 1, autoDensity: true
    });
    // 帧率：默认跟随屏幕真实刷新率（用 rAF 实测，Electron 报的 refreshRate 在你这类 100Hz 屏上不准）
    // 实测 100Hz → 渲染上限 100fps；设置页可手动指定 60/100/120/省电30
    let fpsCap = 120;
    try {
      const f = await window.ballApi.getFps();
      if (f && typeof f.mode === 'number' && f.mode > 0) fpsCap = f.mode;
      else {
        const hz = await measureRefresh();
        fpsCap = Math.min(120, Math.max(30, hz));
      }
    } catch (e) {}
    app.ticker.maxFPS = fpsCap;
    try { window.ballApi.onFps((v) => { if (v) app.ticker.maxFPS = v; }); } catch (e) {}
    // 自适应渲染倍率：帧时间超标时自动降低内部分辨率（画面轻微降采样），
    // 目标是「帧率不掉」，同时把 GPU 压力压下来；有余量时自动恢复 1.0
    let qScale = 1, qAcc = 0, qCnt = 0;
    const setQ = (q) => { try { app.renderer.resolution = q; app.renderer.resize(W, H); } catch (e) {} };
    app.ticker.add(() => {
      qAcc += app.ticker.deltaMS; qCnt++;
      if (qCnt >= 25) {
        const avg = qAcc / qCnt; qAcc = 0; qCnt = 0;
        if (isDragging) return;                       // 拖动中不自动调节，由拖动逻辑接管
        if (avg > 13.5 && qScale > 0.62) { qScale = Math.max(0.62, qScale - 0.12); setQ(qScale); }
        else if (avg < 10.5 && qScale < 1) { qScale = Math.min(1, qScale + 0.08); setQ(qScale); }
      }
    });
    stageEl.appendChild(app.view);
    window.__pixiApp = app;   // 便于诊断当前帧率/渲染倍率

    // 缩略图生成时通过 ?model=名字 指定模型；正常运行时用当前设置
    const hm = (location.search || location.hash).match(/model=([^&]+)/);
    let info;
    if (hm) {
      const name = decodeURIComponent(hm[1]);
      info = await window.ballApi.getLive2dModel(name);
    } else {
      info = await window.ballApi.getLive2dModel();
    }
    const modelPath = `assets/live2d/${info.name}/${info.file}`;
    model = await PIXI.live2d.Live2DModel.from(modelPath, {
      autoInteract: false,
      autoUpdate: true
    });
    app.stage.addChild(model);
    // 适配窗口（两阶段，C2/C4 通用）：
    // 阶段1 粗缩放——按模型声明尺寸压进窗口，保证内容完整渲染不被窗口裁剪
    model.anchor.set(0, 0);
    model.scale.set(Math.min(W / model.width, H / model.height) * 0.98);
    model.x = 0; model.y = 0;

    // 真实内容包围盒：extract 出来的画布尺寸 = 模型当前显示尺寸（可能远小于窗口），
    // 内容像素坐标必须按画布实际尺寸换算，不能直接拿窗口 W/H 当画布尺寸——
    // 否则大模型的透明边距会让缩放系数被算得过大，模型被放大到超出窗口"显示不全"。
    const contentBounds = () => {
      const cv = app.renderer.plugins.extract.canvas(app.stage);
      const cw = cv.width, ch = cv.height;            // 画布实际尺寸 = 模型显示尺寸
      if (!cw || !ch) return null;
      const ctx = cv.getContext('2d');
      const data = ctx.getImageData(0, 0, cw, ch).data;
      let minX = cw, maxX = -1, minY = ch, maxY = -1;
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
        if (data[(y * cw + x) * 4 + 3] > 8) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
      if (maxX <= minX || maxY <= minY) return null;
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, cw, ch };
    };
    const raf = async (n) => { for (let i = 0; i < n; i++) await new Promise(r => requestAnimationFrame(r)); };
    // 多帧扫描取「并集」：Live2D 有呼吸/肢体动画，单帧边界偏小，
    // 取几帧里最左/最右/最上/最下的并集，保证动画摆动时脚/手也不会伸出窗口被裁。
    async function stableBounds() {
      let union = null, got = 0;
      for (let k = 0; k < 10; k++) {
        const r = contentBounds();
        if (r) {
          got++;
          if (!union) union = { ...r };
          else {
            union.x = Math.min(union.x, r.x);
            union.y = Math.min(union.y, r.y);
            union.w = Math.max(union.x + union.w, r.x + r.w) - union.x;
            union.h = Math.max(union.y + union.h, r.y + r.h) - union.y;
            union.cw = r.cw; union.ch = r.ch;
          }
          if (got >= 6) break;
        }
        await raf(2);
      }
      return union;
    }
    // 阶段2 精调：让真实内容（不含透明边距）适配窗口，且留出动画余量不裁剪手脚
    // 关键：模型刚加载时要等 PIXI 真正渲染出内容再扫描，否则 extract 全透明 → null
    let b = null;
    for (let wait = 0; wait < 40 && !b; wait++) {
      b = await stableBounds();
      if (!b) await raf(3);
    }
    if (b) {
      // 内容占「模型显示尺寸」的比例 → 内容当前实际显示像素 = 模型显示尺寸 × 比例
      const contW = model.width * (b.w / b.cw);
      const contH = model.height * (b.h / b.ch);
      // 只占窗口 80%：给呼吸/摆手/迈腿动画留足余量，避免脚被窗口边缘裁掉
      const rs = Math.min(W * 0.84 / contW, H * 0.80 / contH);
      if (rs > 0 && isFinite(rs)) {
        model.scale.set(model.scale.x * rs);
        await raf(4);
        // 缩放后重新扫描内容位置：extract canvas 尺寸 == model.getBounds() 尺寸（实测 1:1），
        // 内容中心在 canvas 里的像素坐标直接加到 getBounds 原点，就是屏幕坐标
        const b2 = await stableBounds();
        if (b2) {
          const gb = model.getBounds();
          const contentCX = gb.x + (b2.x + b2.w / 2) * (gb.width / b2.cw);
          const contentCY = gb.y + (b2.y + b2.h / 2) * (gb.height / b2.ch);
          model.x += W / 2 - contentCX;             // 内容中心对准窗口水平中心
          model.y += H * 0.5 - contentCY;           // 内容中心对准窗口正中（不再偏下）
        }
      }
    }

    document.getElementById('loading').remove();

    // 眼睛/视线跟随：主进程发来光标相对窗口中心向量，
    // 每帧用可调速度的插值逼近目标（instant=true + 小步长 = 丝滑可控）
    const view = { x: W / 2, y: H / 2 };
    let cursorTarget = { x: W / 2, y: H / 2 };
    let eyeSpeed = await window.ballApi.getEyeSpeed();
    window.ballApi.onCursor(({ dx, dy }) => {
      cursorTarget.x = W / 2 + dx;
      cursorTarget.y = H / 2 + dy;
    });
    window.ballApi.onEyeSpeed((spd) => { eyeSpeed = spd; });
    app.ticker.add(() => {
      const sp = { slow: 0.06, normal: 0.16, fast: 0.4 }[eyeSpeed] || 0.16;
      view.x += (cursorTarget.x - view.x) * sp;
      view.y += (cursorTarget.y - view.y) * sp;
      model.focus(view.x, view.y, true);
    });

    /* ---------- 🎭 表情引擎：交互时真的切换脸部表情 ---------- */
    // 不同模型表情数量不一（Mao 有 8 个），按索引映射；表情文件里的参数一般为：
    // 0=默认 1=眯眼笑 2=闭眼 3=闪亮大笑 4=难过 5=害羞脸红 6=惊讶 7=生气
    const EXP = {
      neutral: 0, happy: 1, blink: 2, excited: 3,
      sad: 4, shy: 5, surprised: 6, angry: 7,
      // 自制特效表情（Mao 家族，索引 8~11）
      heart: 8, rabbit: 9, aura: 10, cry: 11,
      // 自制纯脸部表情（索引 12~17）
      star: 12, grin: 13, pout: 14, daze: 15, teary: 16, sly: 17,
      // 追加脸部表情（索引 18~21）
      wink: 18, laugh: 19, surprise: 20, sleepy: 21
    };
    let expCount = 0;
    try {
      const em = model.internalModel && model.internalModel.motionManager && model.internalModel.motionManager.expressionManager;
      expCount = em && em.definitions ? em.definitions.length : 0;
    } catch (e) {}
    // 预加载全部表情：库初始化时只懒加载了少数几个，未加载的索引会调用失败
    try {
      const em0 = model.internalModel.motionManager.expressionManager;
      if (em0 && em0.definitions) {
        expCount = em0.definitions.length;
        for (let i = 0; i < expCount; i++) em0.loadExpression(i).catch(() => {});
      }
    } catch (e) {}
    let expTimer = null;
    function playExp(kind, holdMs) {
      if (!expCount || !model) return;
      const idx = (EXP[kind] !== undefined ? EXP[kind] : 0) % expCount;
      try {
        const em = model.internalModel.motionManager.expressionManager;
        em.reserveExpressionIndex = -1;   // 清掉可能残留的锁，否则切换会失败
        model.expression(idx);
      } catch (e) {}
      clearTimeout(expTimer);
      expTimer = setTimeout(() => {
        try {
          const em = model.internalModel.motionManager.expressionManager;
          if (em && em.resetExpression) em.resetExpression();
        } catch (e) {}
      }, holdMs || 2000);
    }
    window.__petExp = playExp;   // 供调试/右键菜单调用
    // 肢体动作：用模型自带 + 已验证可加载的官方动作（共 12 个 TapBody）
    // 之前手写的 motion3.json 会被 Cubism 解析器拒绝（basePointIndex 错误），已弃用
    const ACTS = ['mtn_02', 'mtn_03', 'mtn_04', 'special_01', 'special_02', 'special_03',
      'act_stomp', 'act_jump', 'act_shake', 'act_nod', 'act_stretch', 'act_shiver'];
    let actCursor = 0;
    function playAct(name) {
      if (!model) return false;
      try {
        const mm = model.internalModel.motionManager;
        const defs = mm.definitions.TapBody || [];
        let idx = -1;
        if (name) {
          for (let i = 0; i < defs.length; i++) {
            if ((defs[i].File || '').indexOf(name) >= 0) { idx = i; break; }
          }
        }
        if (idx < 0) {
          // 轮播 + 随机，保证每次点不一样
          idx = Math.random() < 0.5 ? (actCursor++ % defs.length) : Math.floor(Math.random() * defs.length);
        }
        mm.stopAllMotions();
        mm.state.reset();
        mm.startMotion('TapBody', idx, 4).catch(() => {});
        return true;
      } catch (e) {}
      return false;
    }
    window.__petAct = playAct;
    // 右键菜单「表情演示」：依次播放每个表情，气泡标注序号
    let demoing = false;
    try {
      window.ballApi.onExpDemo(() => {
        if (!expCount || demoing) return;
        demoing = true;
        const labels = ['默认', '眯眼笑', '闭眼', '闪亮大笑', '委屈', '害羞脸红', '惊讶', '生气',
          '❤️爱心爆发', '🐰兔子伙伴', '✨神圣光环', '😢委屈大哭',
          '✨星星眼', '😁咧嘴笑', '😠鼓腮生气', '😳呆滞', '🥺委屈含泪', '😏坏笑',
          '😉眨眼', '😆大笑', '😲惊讶', '😴困倦'];
        let i = 0;
        const step = async () => {
          if (i >= expCount) {
            demoing = false;
            try { const em = model.internalModel.motionManager.expressionManager; if (em) em.resetExpression(); } catch (e) {}
            say('表情演示完啦~', 1800);
            return;
          }
          const idx = i % expCount;
          try {
            const em = model.internalModel.motionManager.expressionManager;
            em.reserveExpressionIndex = -1;
            await em.loadExpression(idx);
            model.expression(idx);
          } catch (e) {}
          say(`表情 ${i + 1}/${expCount}：${labels[idx] || '表情' + idx}`, 1500);
          i++;
          setTimeout(step, 1700);
        };
        step();
      });
    } catch (e) {}
    // 定时随机微表情：让桌宠"活"起来（每 12~25 秒换一次，停留 2.5 秒）
    function autoExp() {
      const pool = ['happy', 'blink', 'shy', 'heart', 'blink', 'surprised', 'star', 'grin',
        'teary', 'sly', 'daze', 'rabbit', 'pout', 'happy'];
      playExp(pick(pool), 2200 + Math.random() * 800);
      setTimeout(autoExp, 12000 + Math.random() * 13000);
    }
    if (expCount) setTimeout(autoExp, 8000 + Math.random() * 6000);

    // 运动状态（抛掷飞行旋转等由容器 CSS 完成）
    let suppressMotionSay = false;   // 点击触发的 tapBody 动作不覆盖情境台词
    window.ballApi.onMotion((motion) => {
      if (motion === 'fly') {
        playExp('surprised', 1800);
        say(pick(LINES.fly), 2000);
      } else if (wasFlying) {
        wasFlying = false;
        squash();
        playExp('happy', 1800);
        if (!suppressMotionSay) say(pick(LINES.land), 1400);
      }
    });
    window.__suppressMotion = (v) => { suppressMotionSay = v; };
    window.ballApi.onFx((fx) => {
      if (fx === 'squash') { squash(); playExp('surprised', 1600); say(pick(LINES.land), 1200); }
      else if (fx === 'happy') { playExp('excited', 2200); say(pick(['好耶！出发~', '跟紧你哦~']), 1800); particles(['♥', '✦']); }
    });
    // 互动：喂食 / 摸头 / 换装扮
    window.ballApi.onInteract((d) => {
      let msg = d.msg;
      if (!msg && d.kind && LINES[d.kind]) msg = pick(LINES[d.kind]);
      if (msg) say(msg, 2200);
      if (d.kind === 'pet') { playExp(Math.random() < 0.5 ? 'heart' : 'shy', 2600); particles(['♥', '✦']); }
      else if (d.kind === 'feed') { playExp('excited', 2600); particles(['♥', '✦']); }
      else if (d.kind === 'outfit') { playExp('aura', 2600); applyOutfit(d.outfit); }
      else if (d.kind === 'work') playExp('happy', 2000);
      else if (d.kind === 'sleep') playExp('blink', 3000);
    });
    // 不再在模型头顶叠加 emoji 装扮（不好看且会挡住模型），装扮数据仍保留在养成系统里
    function applyOutfit() {
      const el = document.getElementById('outfit');
      if (el) el.remove();
    }
    // 境界突破：大字横幅 + 升阶粒子
    window.ballApi.onBreakthrough((d) => {
      playExp('excited', 3000);
      const banner = document.createElement('div');
      banner.className = 'breakthrough-banner';
      banner.style.setProperty('--bc', d.color || '#ffd700');
      banner.textContent = (d.big ? '✦ 突破！✦ ' : '↑ 升阶 ') + d.name;
      document.body.appendChild(banner);
      setTimeout(() => banner.remove(), 3100);
      particles(d.big ? ['✦','★','⚡','💫'] : ['✦','⭐','↑']);
      say(d.big ? '突破成功！' : '又变强了一点~', 2600);
    });

      say('你好呀~ 我在这里哦', 2400);
    window.__live2dReady = true;
    startIdleShow();
    try { const st = await window.ballApi.petState(); if (st && st.outfit) applyOutfit(st.outfit); } catch (e) {}
  }

  /* ---------- 空闲动作：长时间不动会伸懒腰/跳舞等 ---------- */
  let idleShowTimer = null;
  function idleGroups() {
    try {
      const ms = model.settings && model.settings.motions || {};
      return Object.keys(ms);
    } catch (e) { return []; }
  }
  function startIdleShow() {
    clearTimeout(idleShowTimer);
    idleShowTimer = setTimeout(async () => {
      if (!model) { startIdleShow(); return; }
      const groups = idleGroups();
      const others = groups.filter(g => !/^idle$/i.test(g));
      if (others.length) {
        const g = others[Math.floor(Math.random() * others.length)];
        model.motion(g, undefined, 3).catch(() => {});
        say(pick(LINES.idle), 2200);
      } else {
        // 没有 idle 以外的组：重播 idle 随机动作
        const idle = groups[0];
        if (idle) model.motion(idle, undefined, 3).catch(() => {});
        say(pick(LINES.idle), 1600);
      }
      startIdleShow();   // 继续安排下一次
    }, 45000 + Math.random() * 45000);
  }
  function pokeIdleShow() {
    // 用户交互会重置空闲计时
    clearTimeout(idleShowTimer);
    startIdleShow();
  }

  /* ---------- 点击穿透：透明区域不挡桌面 ---------- */
  let lastHit = null;
  function updateHit(clientX, clientY) {
    if (!model || !app) return;
    const b = model.getBounds();
    const MARGIN = 8;
    const hit = clientX >= b.x - MARGIN && clientX <= b.x + b.width + MARGIN &&
                clientY >= b.y - MARGIN && clientY <= b.y + b.height + MARGIN;
    if (hit !== lastHit) {
      lastHit = hit;
      window.ballApi.hit(hit);
      // 鼠标进入桌宠模型区域 → 显示带情绪的悬浮台词（节流：15 秒内最多一次）
      if (hit && !dragging && Date.now() - (updateHit._lastHover || 0) > 15000) {
        updateHit._lastHover = Date.now();
        playExp('happy', 1600);
        window.ballApi.getLine('hover').then(t => { if (t) say(t, 2200); }).catch(() => {});
      }
    }
  }
  window.addEventListener('mousemove', (e) => updateHit(e.clientX, e.clientY), { passive: true });

  /* ---------- 交互 ---------- */
  let dragging = false, moved = false, lx = 0, ly = 0;
  let pokeTimes = [];

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    pokeIdleShow();
    dragging = true; moved = false;
    isDragging = false;   // 先不当作拖动：纯点击不降分辨率，避免"点一下就糊一下"
    lx = e.screenX; ly = e.screenY;
    document.body.classList.add('dragging');
    window.ballApi.dragStart(e.clientX, e.clientY);
    // 不在按下时说话：点击时这句话会盖住真正的情境台词
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    if (!moved && Math.abs(e.screenX - lx) + Math.abs(e.screenY - ly) > 12) {
      moved = true;
      // 确认是在拖（不是点击）后才切轻量渲染：拖动跟手；纯点击全程保持原生清晰度
      isDragging = true;
      try { if (app) { app.renderer.resolution = 0.6; app.renderer.resize(W, H); } } catch (err) {}
      playExp('surprised', 1500);
      // 拖拽台词也走主进程情境库，不再用那 4 条固定台词
      window.ballApi.getLine('drag').then(t => say(t || pick(LINES.idle), 1500)).catch(() => {});
    }
    // 眼球跟随由主进程光标事件 + 每帧插值完成，这里不再每次 mousemove 强制刷新参数（省 CPU）
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0) return;
    const wasDragging = isDragging;
    dragging = false;
    isDragging = false;
    // 只有真的降过分辨率（拖动过）才需要恢复；纯点击不重绘，完全不闪
    if (wasDragging) {
      try { if (app) { app.renderer.resolution = 1; app.renderer.resize(W, H); app.render(); } } catch (err) {}
    }
    document.body.classList.remove('dragging');
    window.ballApi.release();
    if (!moved) {
      const now = Date.now();
      pokeTimes = pokeTimes.filter(t => now - t < 4000);
      pokeTimes.push(now);
      if (pokeTimes.length >= 4) {
        pokeTimes = [];
        say(pick(LINES.pokeAngry), 2000);
        particles(['💢']);
      } else if (model) {
        // 触发模型的点触动作（TapBody motion）
        const rect = app.view.getBoundingClientRect();
        window.__suppressMotion && window.__suppressMotion(true);
        model.tapBody(e.clientX - rect.left, e.clientY - rect.top);
        setTimeout(() => window.__suppressMotion && window.__suppressMotion(false), 500);
        // 连击越多表情越"生气"，单次点击随机出一种脸部表情 + 肢体动作（跺脚/跳一跳等）
        const tapFaces = ['happy', 'star', 'grin', 'daze', 'sly', 'wink', 'laugh', 'surprise'];
        playExp(pokeTimes.length >= 3 ? 'pout' : pick(tapFaces), 1800);
        // 点击时 80% 概率触发肢体动作：轮播/随机播放 12 个官方动作（挥手/转身/魔法等）
        if (Math.random() < 0.8) playAct();
        window.ballApi.getLine('tap').then(t => say(t || pick(LINES.tap), 1800))
          .catch(() => say(pick(LINES.tap), 1800));
        particles(['♥', '✦', '♪']);
        window.ballApi.click();
      }
    }
  });
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    window.ballApi.menu();
  });

  boot().catch(err => {
    window.__live2dFailed = String(err && err.message || err);
    document.getElementById('loading').textContent = '模型加载失败：' + window.__live2dFailed;
  });
})();

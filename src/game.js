/* 助手小游戏模块：钓鱼乐园 + 闯关冒险
 * 由 main.js require，通过传入的 ctx 访问 coins/petGrowth/petBond/inventory/saveSettings。
 * 所有状态存在 gameState（由 main.js 读写 settings.json）。
 */
'use strict';

// 鱼类图鉴（rarity: 1普通 2稀有 3史诗 4传说）
const FISH = [
  { key: 'crucian', name: '小鲫鱼',   rarity: 1, value: 6,  exp: 2,  icon: '🐟', w: 40 },
  { key: 'carp',     name: '鲤鱼',     rarity: 1, value: 12, exp: 4,  icon: '🐠', w: 26 },
  { key: 'shrimp',   name: '小虾',     rarity: 1, value: 8,  exp: 3,  icon: '🦐', w: 12 },
  { key: 'crab',     name: '螃蟹',     rarity: 2, value: 25, exp: 8,  icon: '🦀', w: 9  },
  { key: 'squid',    name: '乌贼',     rarity: 2, value: 32, exp: 10, icon: '🦑', w: 6  },
  { key: 'lobster',  name: '龙虾',     rarity: 3, value: 70, exp: 20, icon: '🦞', w: 4  },
  { key: 'turtle',   name: '海龟',     rarity: 3, value: 90, exp: 26, icon: '🐢', w: 2  },
  { key: 'whale',    name: '小鲸鱼',   rarity: 4, value: 240,exp: 60, icon: '🐳', w: 0.8 },
  { key: 'goldfish', name: '金鱼',     rarity: 4, value: 300,exp: 80, icon: '🐡', w: 0.2 },
];
const RARITY = { 1: '普通', 2: '稀有', 3: '史诗', 4: '传说' };
const RARITY_COLOR = { 1: '#9ca3af', 2: '#3b82f6', 3: '#a855f7', 4: '#eab308' };

// 关卡（10关，递进）
const LEVELS = [
  { n:1,  name:'小溪边',   hp:30,  atk:6,  def:1, coin:15, exp:12, icon:'🌿' },
  { n:2,  name:'竹林',     hp:48,  atk:9,  def:2, coin:22, exp:18, icon:'🎋' },
  { n:3,  name:'山洞口',   hp:70,  atk:12, def:3, coin:32, exp:26, icon:'⛰️' },
  { n:4,  name:'浅滩',     hp:95,  atk:15, def:4, coin:45, exp:36, icon:'🏖️' },
  { n:5,  name:'迷雾森林', hp:125, atk:19, def:6, coin:60, exp:50, icon:'🌲' },
  { n:6,  name:'悬崖',     hp:160, atk:23, def:8, coin:80, exp:66, icon:'🧗' },
  { n:7,  name:'火山口',   hp:200, atk:28, def:10,coin:105,exp:86, icon:'🌋' },
  { n:8,  name:'冰原',     hp:250, atk:33, def:12,coin:135,exp:110,icon:'❄️' },
  { n:9,  name:'天空之城', hp:310, atk:39, def:15,coin:175,exp:140,icon:'☁️' },
  { n:10, name:'深渊',     hp:390, atk:46, def:18,coin:230,exp:180,icon:'🕳️' },
];

function defaultState() {
  return {
    fish: { casts: 0, catches: {}, totalCoins: 0, collection: {} },  // collection: key -> 首次钓到时间
    adventure: { unlocked: 1, cleared: [], wins: 0, losses: 0 },
  };
}

function createGame(ctx) {
  const { getState, saveState, addCoins, addExp, addAffection, getPetName, rand } = ctx;
  const S = () => { const s = getState(); return s && typeof s === 'object' ? s : defaultState(); };
  const persist = () => saveState(S());

  function pickFish() {
    const total = FISH.reduce((a,f)=>a+f.w,0);
    let r = Math.random()*total;
    for (const f of FISH) { r -= f.w; if (r <= 0) return f; }
    return FISH[0];
  }

  // 抛竿：消耗体力2点，随机等待后返回结果（等待时间由渲染层定时，主进程只结算）
  function cast() {
    const st = S();
    st.fish.casts = (st.fish.casts||0)+1;
    const f = pickFish();
    const coinsGain = f.value;
    const expGain = f.exp;
    const isNew = !st.fish.collection[f.key];
    if (isNew) st.fish.collection[f.key] = Date.now();
    st.fish.catches[f.key] = (st.fish.catches[f.key]||0)+1;
    st.fish.totalCoins = (st.fish.totalCoins||0)+coinsGain;
    addCoins(coinsGain);
    addExp(expGain);
    persist();
    return { ok:true, fish:{...f}, rarity:RARITY[f.rarity], color:RARITY_COLOR[f.rarity],
             coinsGain, expGain, isNew, casts:st.fish.casts };
  }

  function fishState() {
    const st=S(),f=st.fish;
    return { casts:f.casts||0, totalCoins:f.totalCoins||0,
      catches:f.catches||{}, collection:f.collection||{},
      species:FISH.length, discovered:Object.keys(f.collection||{}).length,
      catalog:FISH.map(x=>({...x,rarityName:RARITY[x.rarity],color:RARITY_COLOR[x.rarity]})) };
  }

  // 闯关：自动战斗（按战力计算回合结果），消耗体力5点
  function battle(n) {
    const st=S(),lv=LEVELS.find(x=>x.n===n);
    if(!lv) return { ok:false,msg:'关卡不存在' };
    if(n>st.adventure.unlocked) return { ok:false,msg:'该关卡尚未解锁' };
    // 玩家战力：基于等级/境界
    const power = ctx.getPlayerPower();
    const need = lv.hp + lv.def*20;
    const win = power >= need*0.75 && Math.random() < Math.min(0.98, 0.35 + power/need*0.55);
    if(win){
      const coin=lv.coin, exp=lv.exp;
      addCoins(coin); addExp(exp); addAffection(2);
      if(!st.adventure.cleared.includes(n)) st.adventure.cleared.push(n);
      if(n>=st.adventure.unlocked && n<LEVELS.length) st.adventure.unlocked=n+1;
      st.adventure.wins=(st.adventure.wins||0)+1;
      persist();
      return { ok:true, win:true, level:lv, coin, exp, affection:2,
        rounds:Math.max(2,Math.ceil(lv.hp/Math.max(8,power*0.35))), unlocked:st.adventure.unlocked };
    } else {
      st.adventure.losses=(st.adventure.losses||0)+1;
      persist();
      return { ok:true, win:false, level:lv, msg:'战斗失败，再练练级吧～' };
    }
  }

  function adventureState() {
    const st=S(),a=st.adventure;
    return { unlocked:a.unlocked||1, cleared:a.cleared||[], wins:a.wins||0, losses:a.losses||0,
      power:ctx.getPlayerPower(),
      levels:LEVELS.map(l=>({...l, cleared:(a.cleared||[]).includes(l.n), unlocked:l.n<=a.unlocked })) };
  }

  // 喂鱼给助手：消耗背包里的一条鱼，加好感
  function feedFish(key) {
    const st=S();
    if(!(st.fish.catches[key]>0)) return { ok:false,msg:'没有这种鱼' };
    const f=FISH.find(x=>x.key===key); if(!f) return { ok:false,msg:'未知的鱼' };
    st.fish.catches[key]--;
    const aff=Math.min(12,2+f.rarity*3);
    addAffection(aff);
    persist();
    return { ok:true, fish:f.name, affection:aff, pet:getPetName() };
  }

  return { cast, fishState, battle, adventureState, feedFish, FISH, LEVELS, defaultState };
}

module.exports = { createGame, FISH, LEVELS, RARITY, RARITY_COLOR, defaultState };

'use strict';
// 悬浮计划清单：数据持久化（位置/透明度/条目/历史存档），由助手右键菜单唤起、本地存档可回看
const fs = require('fs');
const path = require('path');

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function createPlanStore(filePath) {
  // state.items 当前清单；state.history 归档 [{date, items:[{text,done}], savedAt, reason}]
  let state = { items: [], history: [], opacity: 0.86, x: null, y: null, lastDate: today(), migrated: false };
  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      state.items = Array.isArray(d.items) ? d.items : [];
      state.history = Array.isArray(d.history) ? d.history : [];
      if (typeof d.opacity === 'number') state.opacity = Math.max(0.25, Math.min(1, d.opacity));
      state.x = typeof d.x === 'number' ? d.x : null;
      state.y = typeof d.y === 'number' ? d.y : null;
      state.lastDate = d.lastDate || today();
      state.migrated = !!d.migrated;
    } catch (e) {}
  }
  function save() {
    try { fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8'); }
    catch (e) { console.error('[悬浮清单]保存失败', e.message); }
  }
  load();

  function sigOf(list) {
    return JSON.stringify((list || []).map(it => it.text + (it.done ? '1' : '0')));
  }
  function pushArchive(date, list, reason) {
    if (!list.length) return false;
    const items = list.map(it => ({ text: it.text, done: !!it.done }));
    const sig = sigOf(items);
    // 同一天、同一内容不重复归档
    if (state.history.length && state.history[0].date === date && sigOf(state.history[0].items) === sig) return false;
    state.history.unshift({ date, items, reason: reason || '归档', savedAt: new Date().toISOString() });
    if (state.history.length > 60) state.history.length = 60;
    return true;
  }
  // 一次性修复旧版本「跨天归档未清空当前清单」造成的重复历史：
  // 同一批内容只保留最早归档的那一条（按 savedAt 判定归属日期）
  function dedupeHistory() {
    const seen = new Set();
    const keep = new Set();
    state.history.slice()
      .sort((a, b) => String(a.savedAt || '').localeCompare(String(b.savedAt || '')))
      .forEach(h => {
        const sig = sigOf(h.items);
        if (!sig || sig === '[]' || seen.has(sig)) return;
        seen.add(sig);
        keep.add(h);
      });
    state.history = state.history.filter(h => keep.has(h));
  }

  // 跨天时把上一天的清单快照归档，并清空当前清单（新的一天从空清单开始）
  function rollover() {
    const t = today();
    if (state.lastDate === t) return;
    if (state.items.length) {
      pushArchive(state.lastDate, state.items, '跨天归档');
      state.items = [];
    }
    state.lastDate = t;
    save();
  }
  rollover();
  if (!state.migrated) {
    dedupeHistory();
    state.migrated = true;
    save();
  }

  function get() { return { items: state.items.slice(), opacity: state.opacity, x: state.x, y: state.y, history: state.history.slice(0, 30) }; }
  function setView(view) {
    if (typeof view.opacity === 'number') state.opacity = Math.max(0.25, Math.min(1, view.opacity));
    if (typeof view.x === 'number') state.x = view.x;
    if (typeof view.y === 'number') state.y = view.y;
    save();
  }
  function archive(list) {
    pushArchive(today(), list, '清理归档');
  }
  function add(text) {
    rollover();
    text = String(text || '').trim();
    if (!text) return { ok: false, error: '内容为空' };
    state.items.push({ id: 'p' + Date.now() + Math.floor(Math.random() * 1000), text, done: false });
    save();
    return { ok: true, items: state.items.slice() };
  }
  function toggle(id) {
    const it = state.items.find(x => x.id === id);
    if (it) { it.done = !it.done; save(); }
    return { ok: !!it, items: state.items.slice() };
  }
  function remove(id) {
    const before = state.items.length;
    state.items = state.items.filter(x => x.id !== id);
    save();
    return { ok: state.items.length < before, items: state.items.slice() };
  }
  function edit(id, text) {
    const it = state.items.find(x => x.id === id);
    text = String(text || '').trim();
    if (!it || !text) return { ok: false, items: state.items.slice() };
    it.text = text; save();
    return { ok: true, items: state.items.slice() };
  }
  function clearDone() {
    const done = state.items.filter(x => x.done);
    archive(done);                       // 清理前先归档到本地历史
    state.items = state.items.filter(x => !x.done);
    save();
    return { ok: true, items: state.items.slice(), history: state.history.slice(0, 30) };
  }
  function clearAll() {
    if (state.items.length) archive(state.items);
    state.items = [];
    save();
    return { ok: true, items: [], history: state.history.slice(0, 30) };
  }
  function restore(index) {
    const h = state.history[index];
    if (!h) return { ok: false };
    (h.items || []).forEach(it => {
      state.items.push({ id: 'p' + Date.now() + Math.floor(Math.random() * 1000), text: it.text, done: !!it.done });
    });
    save();
    return { ok: true, items: state.items.slice() };
  }
  function getHistory() { return { ok: true, history: state.history.slice(0, 30) }; }
  return { get, setView, add, toggle, remove, edit, clearDone, clearAll, getHistory, restore };
}

module.exports = { createPlanStore };

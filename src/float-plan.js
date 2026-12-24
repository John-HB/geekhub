'use strict';
// 悬浮计划清单：数据持久化（位置/透明度/条目），由 AI 助手与悬浮窗共享
const fs = require('fs');
const path = require('path');

function createPlanStore(filePath) {
  let state = { items: [], opacity: 0.86, x: null, y: null };
  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      state.items = Array.isArray(d.items) ? d.items : [];
      if (typeof d.opacity === 'number') state.opacity = Math.max(0.25, Math.min(1, d.opacity));
      state.x = typeof d.x === 'number' ? d.x : null;
      state.y = typeof d.y === 'number' ? d.y : null;
    } catch (e) {}
  }
  function save() {
    try { fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8'); }
    catch (e) { console.error('[悬浮清单]保存失败', e.message); }
  }
  load();

  function get() { return { items: state.items.slice(), opacity: state.opacity, x: state.x, y: state.y }; }
  function setView(view) {
    if (typeof view.opacity === 'number') state.opacity = Math.max(0.25, Math.min(1, view.opacity));
    if (typeof view.x === 'number') state.x = view.x;
    if (typeof view.y === 'number') state.y = view.y;
    save();
  }
  function add(text) {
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
    state.items = state.items.filter(x => !x.done);
    save();
    return { ok: true, items: state.items.slice() };
  }
  function clearAll() {
    state.items = [];
    save();
    return { ok: true, items: [] };
  }
  return { get, setView, add, toggle, remove, edit, clearDone, clearAll };
}

module.exports = { createPlanStore };

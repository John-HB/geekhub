// 屏幕标注（教鞭）画板：单行工具栏 + 二级浮层（微信截图风格）
// 透明窗口禁用 transform（鼠标命中会错位），定位全用 left/top
const cv = document.getElementById('board');
const ctx = cv.getContext('2d');
const dpr = window.devicePixelRatio || 1;
const bar = document.getElementById('toolbar');
const popTool = document.getElementById('pop-tool');
const popColor = document.getElementById('pop-color');

const TOOL_ICON = { pen:'✏️', highlighter:'🖍️', line:'╱', arrow:'➤', rect:'▭', ellipse:'◯', text:'🅣', eraser:'🧽' };
let color = '#ff3b30', width = 6, tool = 'pen';
let drawing = false, sx = 0, sy = 0;
let undoStack = [];
let passMode = false, exiting = false;

function resize() {
  cv.width = Math.round(innerWidth * dpr);
  cv.height = Math.round(innerHeight * dpr);
  cv.style.width = innerWidth + 'px';
  cv.style.height = innerHeight + 'px';
  ctx.scale(dpr, dpr);
}
resize();
function toast(msg, ms = 2200) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---- 工具栏定位 & 浮层 ----
function centerBar() {
  bar.style.left = Math.max(8, Math.round((innerWidth - bar.offsetWidth) / 2)) + 'px';
}
window.addEventListener('load', centerBar);
setTimeout(centerBar, 0);
function closePops() {
  popTool.classList.add('hidden');
  popColor.classList.add('hidden');
  document.getElementById('btn-tool').classList.remove('open');
  document.getElementById('btn-color').classList.remove('open');
}
function placePop(pop, anchor) {
  const br = bar.getBoundingClientRect();
  const ar = anchor.getBoundingClientRect();
  pop.classList.remove('hidden');
  const left = Math.max(4, Math.min(innerWidth - pop.offsetWidth - 4, ar.left));
  const below = br.bottom + 5;
  pop.style.left = left + 'px';
  pop.style.top = (below + pop.offsetHeight < innerHeight - 10 ? below : Math.max(4, br.top - pop.offsetHeight - 5)) + 'px';
}
function togglePop(which, anchor) {
  const pop = which === 'tool' ? popTool : popColor;
  const btn = document.getElementById(which === 'tool' ? 'btn-tool' : 'btn-color');
  const wasOpen = !pop.classList.contains('hidden');
  closePops();
  if (!wasOpen) { placePop(pop, anchor); btn.classList.add('open'); }
}
document.getElementById('btn-tool').onclick = e => { e.stopPropagation(); togglePop('tool', e.currentTarget); };
document.getElementById('btn-color').onclick = e => { e.stopPropagation(); togglePop('color', e.currentTarget); };
document.addEventListener('mousedown', e => {
  if (!e.target.closest('#toolbar') && !e.target.closest('.pop')) closePops();
});

// ---- 拖动工具栏（浮层关闭）----
(function () {
  let dragging = false, dx = 0, dy = 0;
  const grip = document.getElementById('tb-drag');
  grip.addEventListener('mousedown', e => {
    dragging = true; closePops();
    const r = bar.getBoundingClientRect();
    dx = e.clientX - r.left; dy = e.clientY - r.top;
    e.preventDefault(); e.stopPropagation();
  });
  window.addEventListener('mousemove', e => {
    if (!dragging) return;
    bar.style.left = Math.max(4, Math.min(innerWidth - bar.offsetWidth - 4, e.clientX - dx)) + 'px';
    bar.style.top = Math.max(4, Math.min(innerHeight - 44, e.clientY - dy)) + 'px';
  });
  window.addEventListener('mouseup', () => { dragging = false; });
})();

// ---- 工具 / 颜色 / 粗细选择 ----
function setTool(t) {
  tool = t;
  document.querySelectorAll('.pt').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  document.getElementById('btn-tool').firstChild.textContent = TOOL_ICON[t] + ' ';
}
function setColor(c) {
  color = c;
  document.querySelectorAll('.pc').forEach(b => b.classList.toggle('active', b.dataset.color === c));
  document.getElementById('cur-color').style.background = c;
}
function setWidth(w) {
  width = w;
  document.querySelectorAll('.pw').forEach(b => b.classList.toggle('active', +b.dataset.w === w));
}
document.querySelectorAll('.pt').forEach(b => b.onclick = e => { e.stopPropagation(); setTool(b.dataset.tool); closePops(); });
document.querySelectorAll('.pc').forEach(b => b.onclick = e => { e.stopPropagation(); setColor(b.dataset.color); closePops(); });
document.querySelectorAll('.pw').forEach(b => b.onclick = e => { e.stopPropagation(); setWidth(+b.dataset.w); closePops(); });
document.getElementById('btn-text').onclick = () => setTool('text');

// ---- 撤销栈：同步离屏 canvas 快照（Image.onload 异步会把刚画的擦掉，必须同步）----
function makeSnapshot() {
  const c = document.createElement('canvas');
  c.width = cv.width; c.height = cv.height;
  c.getContext('2d').drawImage(cv, 0, 0);
  return c;
}
function snapshot() {
  undoStack.push(makeSnapshot());
  if (undoStack.length > 40) undoStack.shift();
}
function restoreFrom(canvas) {
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
}
function undo() {
  if (!undoStack.length) return;
  restoreFrom(undoStack.pop());
}
function clearAll() {
  snapshot();
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height); ctx.restore();
}

document.getElementById('btn-undo').onclick = undo;
document.getElementById('btn-clear').onclick = clearAll;
async function saveShot() {
  const r = await window.api.save();
  if (r.error) return toast('保存失败: ' + r.error);
  toast('已保存: ' + r.file);
}
document.getElementById('btn-save').onclick = saveShot;
document.getElementById('btn-pass').onclick = async () => {
  passMode = !passMode;
  await window.api.passthrough(passMode);
  if (!passMode) hovering = false;   // 恢复交互时重置悬停状态
  document.getElementById('btn-pass').textContent = passMode ? '🖱️' : '🖐️';
  document.getElementById('btn-pass').classList.toggle('active', passMode);
  toast(passMode ? '已穿透：鼠标还给桌面；把鼠标移回工具栏即可点击恢复' : '已恢复画板交互');
};
// 穿透模式下：forward 会继续转发 mousemove；鼠标移回工具栏时临时恢复鼠标事件，
// 这样「恢复」「退出」按钮仍可点击，不会把自己锁死。
let hovering = false;
document.addEventListener('mousemove', e => {
  if (!passMode) return;
  const over = !!(e.target.closest('#toolbar') || e.target.closest('.pop'));
  if (over === hovering) return;
  hovering = over;
  try { window.api.hover(!over); } catch (err) {}
});
async function exitAnnotate() {
  if (exiting) return;
  exiting = true;
  try { await window.api.close(); } catch (e) { exiting = false; toast('退出失败，请按 Esc 重试'); }
}
const bx = document.getElementById('btn-exit');
bx.addEventListener('mousedown', e => e.stopPropagation());
bx.onclick = exitAnnotate;

// ---- 绘图 ----
function pos(e) { return [e.clientX, e.clientY]; }
let strokePts = [];   // 当前笔画的点集（用于整条重绘，避免荧光多层逐段叠加出接缝）
function strokeStyleFor() {
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.globalAlpha = 1;
}
// 真正的荧光笔：宽淡光晕 + 中层 + 细亮核心，lighter 混合让颜色发光
function drawHighlighter(pts) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'lighter';
  const layers = [
    { w: width * 6.5, a: 0.10 },   // 外围柔光晕
    { w: width * 4.2, a: 0.16 },   // 中层
    { w: width * 2.4, a: 0.26 }    // 亮芯
  ];
  for (const L of layers) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.lineWidth = L.w;
    ctx.globalAlpha = L.a;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  ctx.restore();
}
function drawPen(pts) {
  if (pts.length < 2) return;
  ctx.save(); strokeStyleFor();
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke(); ctx.restore();
}
function restorePreview() {
  const snap = undoStack[undoStack.length - 1];
  if (snap) restoreFrom(snap);
  else { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height); ctx.restore(); }
}
cv.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  closePops();
  const [x, y] = pos(e);
  if (tool === 'text') {
    if (tiActive) commitText();   // 输入中再点画板 → 先落字，再决定是否新开
    else openTextInput(x, y);
    return;
  }
  drawing = true; sx = x; sy = y; strokePts = [[x, y]];
  // 所有「拖拽预览」类工具都在按下时快照（形状工具若等 mouseup 才快照，
  // 拖拽期间 restorePreview 会恢复上一次快照 → 清空/撤销后的旧图会回来）
  snapshot();
});
cv.addEventListener('mousemove', e => {
  if (!drawing) return;
  const [x, y] = pos(e);
  if (tool === 'pen' || tool === 'highlighter') {
    strokePts.push([x, y]);
    // 整条笔画重绘：先恢复快照，再画完整笔迹（荧光多层不会在接缝处叠深）
    restorePreview();
    if (tool === 'highlighter') drawHighlighter(strokePts); else drawPen(strokePts);
  } else if (tool === 'eraser') {
    ctx.save(); ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath(); ctx.arc(x, y, width * 2.5, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  } else {
    restorePreview(); drawShape(sx, sy, x, y);
  }
});
window.addEventListener('mouseup', e => {
  if (!drawing) return;
  drawing = false;
  // 快照已在 mousedown 保存，这里直接定稿（不再重复 snapshot）
});
function drawShape(x1, y1, x2, y2) {
  ctx.save(); strokeStyleFor(); ctx.beginPath();
  if (tool === 'line') { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
  else if (tool === 'arrow') {
    ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    const ang = Math.atan2(y2 - y1, x2 - x1), h = Math.max(12, width * 2.5);
    ctx.beginPath();
    ctx.moveTo(x2, y2); ctx.lineTo(x2 - h * Math.cos(ang - Math.PI / 7), y2 - h * Math.sin(ang - Math.PI / 7));
    ctx.moveTo(x2, y2); ctx.lineTo(x2 - h * Math.cos(ang + Math.PI / 7), y2 - h * Math.sin(ang + Math.PI / 7));
    ctx.stroke();
  } else if (tool === 'rect') {
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (tool === 'ellipse') {
    ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

// ---- 文字 ----
const ti = document.getElementById('text-input');
let tiPos = null, composing = false, tiActive = false;
function openTextInput(x, y) {
  tiPos = [x, y];
  ti.style.left = Math.min(x, innerWidth - 290) + 'px';
  ti.style.top = Math.max(4, Math.min(y - 16, innerHeight - 40)) + 'px';
  ti.style.color = color;
  ti.value = '';
  ti.classList.add('editing');
  tiActive = true;
  // 透明窗口下 focus 需要延迟 + 多次尝试
  const focusIt = () => { try { ti.focus({ preventScroll: true }); } catch (e) { ti.focus(); } };
  focusIt(); setTimeout(focusIt, 20); setTimeout(focusIt, 120);
}
function closeTextInput() {
  ti.classList.remove('editing');
  tiActive = false;
  ti.value = '';
  tiPos = null;
}
ti.addEventListener('compositionstart', () => { composing = true; });
ti.addEventListener('compositionend', () => { composing = false; });
ti.addEventListener('keydown', e => {
  e.stopPropagation();
  // 中文输入法组合中的 Enter 不算提交
  if (composing || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') { e.preventDefault(); commitText(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeTextInput(); }
});
ti.addEventListener('blur', () => { if (tiActive) setTimeout(() => { if (tiActive) commitText(); }, 150); });
function commitText() {
  if (!tiActive) return;
  const v = ti.value.trim();
  const p = tiPos;
  closeTextInput();
  if (!v || !p) return;
  snapshot();
  ctx.save(); ctx.fillStyle = color;
  ctx.font = 'bold 22px "Microsoft YaHei", sans-serif'; ctx.textBaseline = 'top';
  v.split('\n').forEach((line, i) => ctx.fillText(line, p[0], p[1] + i * 28));
  ctx.restore();
}

// ---- 快捷键 ----
window.addEventListener('keydown', e => {
  if (tiActive) return;   // 文字输入中：所有快捷键让位给输入框
  if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveShot(); }
  else if (e.key === 'Escape') {
    e.preventDefault();
    if (!popTool.classList.contains('hidden') || !popColor.classList.contains('hidden')) closePops();
    else exitAnnotate();
  }
  else if (e.key === 'Delete') { e.preventDefault(); clearAll(); }
  else if (!e.ctrlKey && '12345'.includes(e.key)) {
    setColor(document.querySelectorAll('.pc')[+e.key - 1].dataset.color);
  }
  else if (!e.ctrlKey && e.key === 'P') setTool('pen');
  else if (!e.ctrlKey && e.key.toLowerCase() === 'h') setTool('highlighter');
  else if (!e.ctrlKey && e.key.toLowerCase() === 'l') setTool('line');
  else if (!e.ctrlKey && e.key.toLowerCase() === 'a') setTool('arrow');
  else if (!e.ctrlKey && e.key.toLowerCase() === 'r') setTool('rect');
  else if (!e.ctrlKey && e.key.toLowerCase() === 'o') setTool('ellipse');
  else if (!e.ctrlKey && e.key.toLowerCase() === 't') setTool('text');
  else if (!e.ctrlKey && e.key.toLowerCase() === 'e') setTool('eraser');
});
setTimeout(() => document.getElementById('tip').classList.add('fade'), 6000);

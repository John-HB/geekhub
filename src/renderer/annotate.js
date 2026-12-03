// 屏幕标注（教鞭）画板：元素模型（可选中/移动）+ 单行工具栏 + 二级浮层（微信截图风格）
// 透明窗口禁用 transform（鼠标命中会错位），定位全用 left/top
const cv = document.getElementById('board');
const ctx = cv.getContext('2d');
const cropCv = document.getElementById('crop-overlay');   // 裁剪选区专用层，与主画板分离
const cctx = cropCv.getContext('2d');
const selCv = document.getElementById('sel-overlay');     // 选中高亮层
const sctx = selCv.getContext('2d');
const dpr = window.devicePixelRatio || 1;
const bar = document.getElementById('toolbar');
const popTool = document.getElementById('pop-tool');
const popColor = document.getElementById('pop-color');

const TOOL_ICON = { pen:'✏️', highlighter:'🖍️', line:'╱', arrow:'➤', rect:'▭', ellipse:'◯', text:'🅣', eraser:'🧽', crop:'✂️', select:'↖' };
let color = '#ff3b30', width = 6, tool = 'pen';
let drawing = false, sx = 0, sy = 0;
let undoStack = [];
let passMode = false, exiting = false;
// 裁剪选区状态
let cropping = false, cropRect = null, cropFixed = false;   // cropRect: {x,y,w,h} CSS 像素
const cropBar = document.getElementById('crop-bar');
// 元素模型：每个标注是一个对象，支持选中/移动
// 笔迹 {kind:'stroke',type:'pen'|'highlighter',pts:[[x,y]...],color,width}
// 形状 {kind:'shape',type:'line'|'arrow'|'rect'|'ellipse',x1,y1,x2,y2,color,width}
// 文字 {kind:'text',x,y,text,color}
let elements = [];
let selected = -1;          // 当前选中元素索引
let moving = false, moveStartX = 0, moveStartY = 0, moveOrig = null, moveMoved = false;
let erasing = false;        // 橡皮正在擦

function resize() {
  for (const c of [cv, cropCv, selCv]) {
    c.width = Math.round(innerWidth * dpr);
    c.height = Math.round(innerHeight * dpr);
    c.style.width = innerWidth + 'px';
    c.style.height = innerHeight + 'px';
  }
  ctx.scale(dpr, dpr);
  cctx.scale(dpr, dpr);
  sctx.scale(dpr, dpr);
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
  if (tool !== t) {
    clearCrop();                 // 切走时清裁剪选区
    if (selected >= 0) { selected = -1; drawSelection(); }   // 切走时清选中
  }
  tool = t;
  document.querySelectorAll('.pt').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  document.getElementById('btn-tool').firstChild.textContent = TOOL_ICON[t] + ' ';
  cv.style.cursor = (t === 'select') ? 'default' : 'crosshair';
}
// 清掉裁剪选区：只清覆盖层，绝不动主画板
function clearCrop() {
  cropping = false; cropFixed = false; cropRect = null;
  cropBar.classList.add('hidden');
  cctx.save(); cctx.setTransform(1, 0, 0, 1, 0, 0);
  cctx.clearRect(0, 0, cropCv.width, cropCv.height); cctx.restore();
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

// ================= 元素模型：撤销 / 重绘 / 命中 =================
function snapshot() {
  undoStack.push(elements.map(e => JSON.parse(JSON.stringify(e))));
  if (undoStack.length > 50) undoStack.shift();
}
function undo() {
  if (!undoStack.length) return;
  elements = undoStack.pop();
  if (selected >= elements.length) selected = -1;
  redraw(); drawSelection();
}
function clearAll() {
  snapshot();
  elements = []; selected = -1;
  redraw(); drawSelection();
}
document.getElementById('btn-undo').onclick = undo;
document.getElementById('btn-clear').onclick = clearAll;

// 重绘整个主画板（按元素列表顺序）
function redraw() {
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.restore();
  for (const el of elements) drawElement(el);
}
// 画单个元素
function drawElement(el) {
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = el.color; ctx.fillStyle = el.color;
  ctx.lineWidth = el.width || 6; ctx.globalAlpha = 1;
  if (el.kind === 'stroke') {
    if (el.type === 'highlighter') {
      if (el.pts.length < 2) { ctx.restore(); return; }
      ctx.globalCompositeOperation = 'lighter';
      for (const L of [{ w: el.width * 6.5, a: 0.10 }, { w: el.width * 4.2, a: 0.16 }, { w: el.width * 2.4, a: 0.26 }]) {
        ctx.beginPath(); ctx.moveTo(el.pts[0][0], el.pts[0][1]);
        for (let i = 1; i < el.pts.length; i++) ctx.lineTo(el.pts[i][0], el.pts[i][1]);
        ctx.lineWidth = L.w; ctx.globalAlpha = L.a; ctx.strokeStyle = el.color; ctx.stroke();
      }
    } else {
      if (el.pts.length < 2) { ctx.restore(); return; }
      ctx.beginPath(); ctx.moveTo(el.pts[0][0], el.pts[0][1]);
      for (let i = 1; i < el.pts.length; i++) ctx.lineTo(el.pts[i][0], el.pts[i][1]);
      ctx.stroke();
    }
  } else if (el.kind === 'shape') {
    const { x1, y1, x2, y2 } = el;
    ctx.beginPath();
    if (el.type === 'line') { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
    else if (el.type === 'arrow') {
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      const ang = Math.atan2(y2 - y1, x2 - x1), h = Math.max(12, el.width * 2.5);
      ctx.beginPath();
      ctx.moveTo(x2, y2); ctx.lineTo(x2 - h * Math.cos(ang - Math.PI / 7), y2 - h * Math.sin(ang - Math.PI / 7));
      ctx.moveTo(x2, y2); ctx.lineTo(x2 - h * Math.cos(ang + Math.PI / 7), y2 - h * Math.sin(ang + Math.PI / 7));
      ctx.stroke();
    } else if (el.type === 'rect') {
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    } else if (el.type === 'ellipse') {
      ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (el.kind === 'text') {
    ctx.font = 'bold 22px "Microsoft YaHei", sans-serif'; ctx.textBaseline = 'top';
    el.text.split('\n').forEach((line, i) => ctx.fillText(line, el.x, el.y + i * 28));
  }
  ctx.restore();
}

// 命中检测：点 (x,y) 落在哪个元素上（从后往前，后画的优先）
function hitTest(x, y) {
  const tol = 10;
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
    if (el.kind === 'stroke' || (el.kind === 'shape' && (el.type === 'line' || el.type === 'arrow'))) {
      const pts = el.kind === 'stroke' ? el.pts : [[el.x1, el.y1], [el.x2, el.y2]];
      for (let j = 0; j < pts.length - 1; j++) {
        if (distToSeg(x, y, pts[j], pts[j + 1]) <= tol + el.width / 2) return i;
      }
      if (pts.length === 1 && Math.hypot(x - pts[0][0], y - pts[0][1]) <= tol + el.width / 2) return i;
    } else if (el.kind === 'shape' && (el.type === 'rect' || el.type === 'ellipse')) {
      const x0 = Math.min(el.x1, el.x2), y0 = Math.min(el.y1, el.y2);
      const x1 = Math.max(el.x1, el.x2), y1 = Math.max(el.y1, el.y2);
      // 边框附近才算命中（内部不命中，避免遮挡其他元素）
      const onEdge = (x >= x0 - tol && x <= x1 + tol && (Math.abs(y - y0) <= tol || Math.abs(y - y1) <= tol)) ||
                     (y >= y0 - tol && y <= y1 + tol && (Math.abs(x - x0) <= tol || Math.abs(x - x1) <= tol));
      if (onEdge) return i;
    } else if (el.kind === 'text') {
      const lines = el.text.split('\n');
      const w = Math.max(...lines.map(l => l.length * 14));
      const h = lines.length * 28;
      if (x >= el.x - tol && x <= el.x + w + tol && y >= el.y - tol && y <= el.y + h + tol) return i;
    }
  }
  return -1;
}
function distToSeg(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - a[0], py - a[1]);
  let t = ((px - a[0]) * dx + (py - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}
// 元素包围盒（用于画选中框）
function boundsOf(el) {
  if (el.kind === 'stroke') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of el.pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    const pad = el.width / 2;
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + el.width, h: y1 - y0 + el.width };
  }
  if (el.kind === 'shape') {
    return { x: Math.min(el.x1, el.x2), y: Math.min(el.y1, el.y2), w: Math.abs(el.x2 - el.x1), h: Math.abs(el.y2 - el.y1) };
  }
  if (el.kind === 'text') {
    const lines = el.text.split('\n');
    return { x: el.x, y: el.y, w: Math.max(...lines.map(l => l.length * 14)), h: lines.length * 28 };
  }
  return null;
}
// 在选中层画蓝色虚线框 + 四角手柄
function drawSelection() {
  sctx.save(); sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.clearRect(0, 0, selCv.width, selCv.height);
  sctx.restore();
  if (selected < 0 || !elements[selected]) return;
  const b = boundsOf(elements[selected]);
  if (!b) return;
  sctx.save();
  sctx.strokeStyle = '#0a84ff'; sctx.lineWidth = 1.5; sctx.setLineDash([5, 4]);
  sctx.strokeRect(b.x - 6, b.y - 6, b.w + 12, b.h + 12);
  sctx.setLineDash([]); sctx.fillStyle = '#0a84ff';
  for (const [hx, hy] of [[b.x - 6, b.y - 6], [b.x + b.w + 6, b.y - 6], [b.x - 6, b.y + b.h + 6], [b.x + b.w + 6, b.y + b.h + 6]]) {
    sctx.fillRect(hx - 3, hy - 3, 6, 6);
  }
  sctx.restore();
}
// 把元素整体平移 (dx,dy)
function translateEl(el, dx, dy) {
  if (el.kind === 'stroke') el.pts = el.pts.map(p => [p[0] + dx, p[1] + dy]);
  else if (el.kind === 'shape') { el.x1 += dx; el.x2 += dx; el.y1 += dy; el.y2 += dy; }
  else if (el.kind === 'text') { el.x += dx; el.y += dy; }
}

// ---- 绘图 / 选择 / 移动 ----
function pos(e) { return [e.clientX, e.clientY]; }
function strokeStyleFor() {
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = 1;
}
cv.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  closePops();
  const [x, y] = pos(e);
  if (tool === 'text') {
    e.preventDefault();
    if (tiActive) commitText(); else openTextInput(x, y);
    return;
  }
  if (tool === 'crop') {
    clearCrop(); cropping = true; sx = x; sy = y;
    return;
  }
  if (tool === 'select') {
    const hit = hitTest(x, y);
    if (hit >= 0) {
      selected = hit;
      moving = true; moveMoved = false; moveStartX = x; moveStartY = y;
      moveOrig = JSON.parse(JSON.stringify(elements[hit]));
    } else {
      selected = -1;
    }
    drawSelection();
    return;
  }
  if (tool === 'eraser') {
    snapshot(); erasing = true;
    // 橡皮：删除命中的元素（简化：点哪删哪，拖动连续删）
    const hit = hitTest(x, y);
    if (hit >= 0) { elements.splice(hit, 1); if (selected >= hit) selected = -1; redraw(); drawSelection(); }
    return;
  }
  // 绘制类：先快照，再新建元素加入列表
  snapshot();
  drawing = true; sx = x; sy = y;
  if (tool === 'pen' || tool === 'highlighter') {
    elements.push({ kind: 'stroke', type: tool, pts: [[x, y]], color, width });
  } else {
    elements.push({ kind: 'shape', type: tool, x1: x, y1: y, x2: x, y2: y, color, width });
  }
  redraw();
});
cv.addEventListener('mousemove', e => {
  const [x, y] = pos(e);
  if (cropping) {
    cropRect = { x: Math.min(sx, x), y: Math.min(sy, y), w: Math.abs(x - sx), h: Math.abs(y - sy) };
    drawCropRect(cropRect);
    return;
  }
  if (moving && selected >= 0) {
    const dx = x - moveStartX, dy = y - moveStartY;
    if (!moveMoved && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) { snapshot(); moveMoved = true; }  // 首次真正移动时快照一次
    elements[selected] = JSON.parse(JSON.stringify(moveOrig));
    translateEl(elements[selected], dx, dy);
    redraw(); drawSelection();
    return;
  }
  if (erasing) {
    const hit = hitTest(x, y);
    if (hit >= 0) { elements.splice(hit, 1); if (selected >= hit) selected = -1; redraw(); drawSelection(); }
    return;
  }
  if (!drawing) return;
  const el = elements[elements.length - 1];
  if (!el) return;
  if (el.kind === 'stroke') el.pts.push([x, y]);
  else { el.x2 = x; el.y2 = y; }
  redraw();
});
window.addEventListener('mouseup', () => {
  if (cropping) {
    cropping = false;
    if (!cropRect || cropRect.w < 8 || cropRect.h < 8) { clearCrop(); return; }
    cropFixed = true; drawCropRect(cropRect); placeCropBar(cropRect);
    return;
  }
  moving = false; erasing = false;
  if (drawing && elements.length) {
    const el = elements[elements.length - 1];
    // 零长度形状丢弃，避免 invisible 元素干扰选中
    if (el.kind === 'shape' && Math.abs(el.x2 - el.x1) < 3 && Math.abs(el.y2 - el.y1) < 3) {
      elements.pop(); undoStack.pop(); redraw();
    }
  }
  drawing = false;
});

// ---- 裁剪选区 ----
function drawCropRect(r) {
  if (!r) return;
  cctx.save(); cctx.setTransform(1, 0, 0, 1, 0, 0);
  cctx.clearRect(0, 0, cropCv.width, cropCv.height);
  cctx.restore();
  const x = Math.round(r.x), y = Math.round(r.y), w = Math.round(r.w), h = Math.round(r.h);
  cctx.save();
  cctx.fillStyle = 'rgba(0,0,0,.42)';
  cctx.fillRect(0, 0, innerWidth, y);
  cctx.fillRect(0, y + h, innerWidth, innerHeight - y - h);
  cctx.fillRect(0, y, x, h);
  cctx.fillRect(x + w, y, innerWidth - x - w, h);
  cctx.strokeStyle = '#0a84ff'; cctx.lineWidth = 1.5;
  cctx.strokeRect(x + 0.5, y + 0.5, w, h);
  cctx.strokeStyle = 'rgba(255,255,255,.85)'; cctx.lineWidth = 1; cctx.setLineDash([5, 4]);
  cctx.strokeRect(x + 0.5, y + 0.5, w, h);
  cctx.setLineDash([]); cctx.restore();
}
function placeCropBar(r) {
  document.getElementById('crop-size').textContent = Math.round(r.w) + ' × ' + Math.round(r.h);
  cropBar.classList.remove('hidden');
  let left = Math.round(r.x + r.w - cropBar.offsetWidth);
  let top = Math.round(r.y - cropBar.offsetHeight - 6);
  if (top < 4) top = Math.round(r.y + r.h + 6);
  left = Math.max(4, Math.min(innerWidth - cropBar.offsetWidth - 4, left));
  top = Math.max(4, Math.min(innerHeight - cropBar.offsetHeight - 4, top));
  cropBar.style.left = left + 'px';
  cropBar.style.top = top + 'px';
}

// ---- 截屏合成 + 裁剪 + 复制/保存 ----
async function captureCropped(rect) {
  const shot = await window.api.capture();
  if (shot.error || !shot.dataUrl) throw new Error(shot.error || '屏幕捕获失败');
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve; img.onerror = () => reject(new Error('截图解码失败'));
    img.src = shot.dataUrl;
  });
  const scaleX = img.width / innerWidth, scaleY = img.height / innerHeight;
  const sx = Math.round(rect.x * scaleX), sy = Math.round(rect.y * scaleY);
  const sw = Math.max(1, Math.round(rect.w * scaleX)), sh = Math.max(1, Math.round(rect.h * scaleY));
  const out = document.createElement('canvas');
  out.width = sw; out.height = sh;
  out.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  return out.toDataURL('image/png');
}
async function withCleanCanvas(fn) {
  const wasFixed = cropFixed;
  bar.style.visibility = 'hidden';
  cropBar.classList.add('hidden');
  cropCv.style.visibility = 'hidden';
  selCv.style.visibility = 'hidden';   // 隐藏选中框
  const tipEl = document.getElementById('tip');
  const tipVis = tipEl.style.visibility; tipEl.style.visibility = 'hidden';
  await new Promise(r => setTimeout(r, 120));
  try { return await fn(); }
  finally {
    cropCv.style.visibility = ''; selCv.style.visibility = '';
    if (wasFixed && cropRect) { drawCropRect(cropRect); cropBar.classList.remove('hidden'); }
    bar.style.visibility = ''; tipEl.style.visibility = tipVis;
  }
}
async function copyCrop() {
  if (!cropRect) return;
  const rect = { ...cropRect };
  try {
    await withCleanCanvas(async () => {
      const dataUrl = await captureCropped(rect);
      const r = await window.api.copyImage(dataUrl);
      if (r.error) throw new Error(r.error);
    });
    toast('已复制选区图片到剪贴板（可直接粘贴）');
  } catch (e) { toast('复制失败: ' + e.message); }
}
async function saveCrop() {
  if (!cropRect) return;
  const rect = { ...cropRect };
  try {
    let saved;
    await withCleanCanvas(async () => {
      const dataUrl = await captureCropped(rect);
      saved = await window.api.saveImage(dataUrl);
    });
    if (saved.error) return toast('保存失败: ' + saved.error);
    toast('选区已保存到桌面 GeekHub标注 文件夹（已为你打开）', 3500);
    try { await window.api.reveal(saved.file); } catch (e) {}
  } catch (e) { toast('保存失败: ' + e.message); }
}
async function copyFull() {
  try {
    bar.style.visibility = 'hidden';
    cropCv.style.visibility = 'hidden';
    selCv.style.visibility = 'hidden';
    cropBar.classList.add('hidden');
    const tipEl = document.getElementById('tip');
    const tipVis = tipEl.style.visibility; tipEl.style.visibility = 'hidden';
    await new Promise(r => setTimeout(r, 120));
    let r;
    try { r = await window.api.copyImage((await window.api.capture()).dataUrl); }
    finally {
      cropCv.style.visibility = ''; selCv.style.visibility = '';
      if (cropFixed && cropRect) cropBar.classList.remove('hidden');
      bar.style.visibility = ''; tipEl.style.visibility = tipVis;
    }
    if (r && r.error) throw new Error(r.error);
    toast('已复制整个屏幕到剪贴板');
  } catch (e) { toast('复制失败: ' + e.message); }
}
document.getElementById('crop-copy').onclick = e => { e.stopPropagation(); copyCrop(); };
document.getElementById('crop-save').onclick = e => { e.stopPropagation(); saveCrop(); };
document.getElementById('crop-cancel').onclick = e => { e.stopPropagation(); clearCrop(); };
document.getElementById('btn-copy').onclick = () => copyFull();
async function saveShot() {
  const r = await window.api.save();
  if (r.error) return toast('保存失败: ' + r.error);
  toast('已保存到桌面 GeekHub标注 文件夹（已为你打开）', 3500);
  try { await window.api.reveal(r.file); } catch (e) {}
}
document.getElementById('btn-save').onclick = saveShot;

// ---- 穿透 / 退出 ----
document.getElementById('btn-pass').onclick = async () => {
  passMode = !passMode;
  await window.api.passthrough(passMode);
  if (!passMode) hovering = false;
  // 穿透时隐藏画板十字光标（否则鼠标移动会频闪十字）；恢复时按当前工具还原
  cv.style.cursor = passMode ? 'none' : (tool === 'select' ? 'default' : 'crosshair');
  document.getElementById('btn-pass').textContent = passMode ? '🖱️' : '🖐️';
  document.getElementById('btn-pass').classList.toggle('active', passMode);
  toast(passMode ? '已穿透：鼠标还给桌面；把鼠标移回工具栏即可点击恢复' : '已恢复画板交互');
};
// 穿透模式：鼠标移到工具栏/浮层上才临时恢复鼠标事件（可点按钮）
// 加缓冲判定 + 时间防抖，避免边缘反复横跳频繁调用 setIgnoreMouseEvents 导致频闪
let hovering = false, _hoverLock = 0;
document.addEventListener('mousemove', e => {
  if (!passMode) return;
  // 用坐标判定（穿透时 e.target 恒为窗口/画板，靠 target 判断不可靠）
  const inBar = (() => {
    const r = bar.getBoundingClientRect();
    return e.clientX >= r.left - 6 && e.clientX <= r.right + 6 && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6;
  })();
  const inPop = !!(e.target.closest && e.target.closest('.pop:not(.hidden)'));
  const over = inBar || inPop;
  if (over === hovering) return;
  const now = Date.now();
  if (now - _hoverLock < 180) return;   // 180ms 内不重复切换，抑制边缘抖动
  _hoverLock = now;
  hovering = over;
  cv.style.cursor = (!passMode || over) ? (tool === 'select' ? 'default' : 'crosshair') : 'none';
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
  clearTimeout(ti._blurTimer);
  const focusIt = () => {
    if (!tiActive) return;
    try { ti.focus({ preventScroll: true }); } catch (e) { try { ti.focus(); } catch (e2) {} }
  };
  focusIt();
  [40, 120].forEach(ms => setTimeout(() => {
    if (tiActive && document.activeElement !== ti) focusIt();
  }, ms));
}
function closeTextInput() {
  ti.classList.remove('editing');
  tiActive = false; ti.value = ''; tiPos = null;
}
ti.addEventListener('compositionstart', () => { composing = true; });
ti.addEventListener('compositionend', () => { composing = false; });
ti.addEventListener('keydown', e => {
  e.stopPropagation();
  if (composing || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') { e.preventDefault(); commitText(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeTextInput(); }
});
ti.addEventListener('blur', () => {
  if (!tiActive) return;
  clearTimeout(ti._blurTimer);
  ti._blurTimer = setTimeout(() => {
    if (!tiActive) return;
    if (document.activeElement === ti) return;
    if (!ti.value.trim()) return;
    commitText();
  }, 600);
});
ti.addEventListener('focus', () => { clearTimeout(ti._blurTimer); });
function commitText() {
  if (!tiActive) return;
  const v = ti.value.trim();
  const p = tiPos;
  if (!v) { closeTextInput(); return; }
  closeTextInput();
  if (!p) return;
  snapshot();
  elements.push({ kind: 'text', x: p[0], y: p[1], text: v, color });
  redraw();
}

// ---- 快捷键 ----
window.addEventListener('keydown', e => {
  if (tiActive) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === 'z') { e.preventDefault(); undo(); }
  else if (e.ctrlKey && k === 's') { e.preventDefault(); saveShot(); }
  else if (e.ctrlKey && k === 'c') { e.preventDefault(); if (cropFixed && cropRect) copyCrop(); else copyFull(); }
  else if (e.key === 'Enter' && cropFixed && cropRect) { e.preventDefault(); copyCrop(); }
  else if (e.key === 'Escape') {
    e.preventDefault();
    if (cropFixed) clearCrop();
    else if (selected >= 0) { selected = -1; drawSelection(); }
    else if (!popTool.classList.contains('hidden') || !popColor.classList.contains('hidden')) closePops();
    else exitAnnotate();
  }
  else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selected >= 0 && elements[selected]) {
      e.preventDefault();
      snapshot(); elements.splice(selected, 1); selected = -1; redraw(); drawSelection();
    } else if (e.key === 'Delete') { e.preventDefault(); clearAll(); }
  }
  else if (!e.ctrlKey && '12345'.includes(e.key)) {
    setColor(document.querySelectorAll('.pc')[+e.key - 1].dataset.color);
  }
  else if (!e.ctrlKey && e.key === 'P') setTool('pen');
  else if (!e.ctrlKey && k === 'h') setTool('highlighter');
  else if (!e.ctrlKey && k === 'l') setTool('line');
  else if (!e.ctrlKey && k === 'a') setTool('arrow');
  else if (!e.ctrlKey && k === 'r') setTool('rect');
  else if (!e.ctrlKey && k === 'o') setTool('ellipse');
  else if (!e.ctrlKey && k === 't') setTool('text');
  else if (!e.ctrlKey && k === 'e') setTool('eraser');
  else if (!e.ctrlKey && k === 'c') setTool('crop');
  else if (!e.ctrlKey && k === 'v') setTool('select');
});
setTimeout(() => document.getElementById('tip').classList.add('fade'), 6000);

// 屏幕标注（教鞭）画板：画笔/荧光笔/形状/文字/橡皮 + 撤销 + 保存 + 穿透
const cv = document.getElementById('board');
const ctx = cv.getContext('2d');
const dpr = window.devicePixelRatio || 1;

let color = '#ff3b30', width = 6, tool = 'pen';
let drawing = false, sx = 0, sy = 0;
let undoStack = [];
let passMode = false;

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
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---- 撤销栈：canvas 快照 ----
function snapshot() {
  undoStack.push(cv.toDataURL());
  if (undoStack.length > 40) undoStack.shift();
}
function undo() {
  if (!undoStack.length) return;
  const url = undoStack.pop();
  const img = new Image();
  img.onload = () => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  };
  img.src = url;
}

function clearAll() {
  snapshot();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.restore();
}

// ---- 工具条 ----
function bindGroup(id, cb) {
  const g = document.getElementById(id);
  g.querySelectorAll('.tb').forEach(b => b.onclick = () => {
    g.querySelectorAll('.tb').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    cb(b);
  });
}
bindGroup('color-group', b => color = b.dataset.color);
bindGroup('width-group', b => width = +b.dataset.w);
bindGroup('tool-group', b => tool = b.dataset.tool);

document.getElementById('btn-undo').onclick = undo;
document.getElementById('btn-clear').onclick = clearAll;
document.getElementById('btn-exit').onclick = () => window.api.close();
document.getElementById('btn-save').onclick = saveShot;
document.getElementById('btn-pass').onclick = async () => {
  passMode = !passMode;
  await window.api.passthrough(passMode);
  document.getElementById('btn-pass').textContent = passMode ? '🖱️' : '🖐️';
  document.getElementById('btn-pass').classList.toggle('active', passMode);
  toast(passMode ? '已穿透：鼠标还给桌面（标注仍显示）' : '已恢复画板交互');
};

async function saveShot() {
  const r = await window.api.save();
  if (r.error) return toast('保存失败: ' + r.error);
  toast('已保存: ' + r.file);
}

// ---- 绘图 ----
function pos(e) { return [e.clientX, e.clientY]; }
function strokeStyleFor() {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = tool === 'highlighter' ? width * 3.2 : width;
  ctx.globalAlpha = tool === 'highlighter' ? 0.35 : 1;
}
function shapePreviewRestore() {
  const url = undoStack[undoStack.length - 1];
  if (url) {
    const img = new Image();
    img.onload = () => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    };
    img.src = url;
  } else {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
  }
}

cv.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  const [x, y] = pos(e);
  if (tool === 'text') { openTextInput(x, y); return; }
  drawing = true; sx = x; sy = y;
  if (tool === 'pen' || tool === 'highlighter') {
    snapshot();
    strokeStyleFor();
    ctx.beginPath(); ctx.moveTo(x, y);
  }
  // 形状工具在 mouseup 时统一定稿
});

cv.addEventListener('mousemove', e => {
  if (!drawing) return;
  const [x, y] = pos(e);
  if (tool === 'pen' || tool === 'highlighter') {
    strokeStyleFor();
    ctx.lineTo(x, y); ctx.stroke();
  } else if (tool === 'eraser') {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath(); ctx.arc(x, y, width * 2.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  } else {
    // 形状：恢复快照 → 重画预览
    shapePreviewRestore();
    drawShape(sx, sy, x, y);
  }
});

window.addEventListener('mouseup', e => {
  if (!drawing) return;
  drawing = false;
  const [x, y] = pos(e);
  if (tool === 'line' || tool === 'arrow' || tool === 'rect' || tool === 'ellipse') {
    snapshot();
    drawShape(sx, sy, x, y);
  }
});

function drawShape(x1, y1, x2, y2) {
  ctx.save();
  strokeStyleFor();
  ctx.beginPath();
  if (tool === 'line') {
    ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  } else if (tool === 'arrow') {
    ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const h = Math.max(12, width * 2.5);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - h * Math.cos(ang - Math.PI / 7), y2 - h * Math.sin(ang - Math.PI / 7));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - h * Math.cos(ang + Math.PI / 7), y2 - h * Math.sin(ang + Math.PI / 7));
    ctx.stroke();
  } else if (tool === 'rect') {
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (tool === 'ellipse') {
    ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

// ---- 文字工具 ----
const ti = document.getElementById('text-input');
let tiPos = null;
function openTextInput(x, y) {
  tiPos = [x, y];
  ti.style.left = Math.min(x, innerWidth - 260) + 'px';
  ti.style.top = Math.max(10, y - 16) + 'px';
  ti.style.color = color;
  ti.style.display = 'block';
  ti.value = '';
  setTimeout(() => ti.focus(), 30);
}
ti.addEventListener('keydown', e => {
  if (e.key === 'Enter') { commitText(); }
  else if (e.key === 'Escape') { ti.style.display = 'none'; }
});
ti.addEventListener('blur', () => { if (ti.style.display === 'block') commitText(); });
function commitText() {
  const v = ti.value.trim();
  ti.style.display = 'none';
  if (!v || !tiPos) return;
  snapshot();
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = 'bold 22px "Microsoft YaHei", sans-serif';
  ctx.textBaseline = 'top';
  v.split('\n').forEach((line, i) => ctx.fillText(line, tiPos[0], tiPos[1] + i * 28));
  ctx.restore();
}

// ---- 快捷键 ----
window.addEventListener('keydown', e => {
  if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveShot(); }
  else if (e.key === 'Escape') { if (ti.style.display !== 'block') window.api.close(); }
  else if (!e.ctrlKey && '12345'.includes(e.key)) {
    const b = document.querySelectorAll('#color-group .tb')[+e.key - 1];
    if (b) b.click();
  }
  else if (!e.ctrlKey && e.key.toLowerCase() === 'p') document.querySelector('[data-tool="pen"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 'h') document.querySelector('[data-tool="highlighter"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 'l') document.querySelector('[data-tool="line"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 'a') document.querySelector('[data-tool="arrow"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 'r') document.querySelector('[data-tool="rect"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 'o') document.querySelector('[data-tool="ellipse"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 't') document.querySelector('[data-tool="text"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 'e') document.querySelector('[data-tool="eraser"]').click();
  else if (!e.ctrlKey && e.key.toLowerCase() === 'x') document.getElementById('btn-pass').click();
});

// 顶部提示淡出
setTimeout(() => document.getElementById('tip').classList.add('fade'), 6000);

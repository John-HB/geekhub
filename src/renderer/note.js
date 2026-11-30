(function () {
  const txt = document.getElementById('txt');
  const bar = document.getElementById('bar');
  let timer = null, dragging = false, lx = 0, ly = 0;

  window.noteApi.load().then(t => { if (t) txt.value = t; });

  txt.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => window.noteApi.save(txt.value), 500);
  });
  document.getElementById('close').onclick = () => window.noteApi.close();

  bar.addEventListener('mousedown', (e) => {
    dragging = true; lx = e.screenX; ly = e.screenY; e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    window.noteApi.drag(e.screenX - lx, e.screenY - ly);
    lx = e.screenX; ly = e.screenY;
  });
  document.addEventListener('mouseup', () => { dragging = false; });
})();

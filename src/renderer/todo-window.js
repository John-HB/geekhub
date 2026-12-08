/* 独立待办窗口 */
(function(){
  'use strict';
  const $ = s => document.querySelector(s);
  const list = $('#list'), input = $('#input');
  const PRIO = { high:'🔴 高优先级', mid:'🟡 中优先级', low:'🟢 低优先级' };
  let toastTimer;
  function toast(msg){
    const t=$('#toast');t.textContent=msg;t.classList.add('show');
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),2000);
  }
  function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
  function fmt(ts){
    const d=new Date(ts||Date.now());
    return `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
  }
  async function refresh(){
    try{
      const items = await window.api.todoList();
      const undone = items.filter(t=>!t.done).length, done = items.length-undone;
      $('#count').textContent = items.length ? `${undone} 待办 · ${done} 完成` : '0 项待办';
      $('#progressBar').style.width = (items.length ? (done/items.length*100) : 0) + '%';
      if(!items.length){
        list.innerHTML='<div class="empty"><span class="ico">✨</span>还没有待办事项<br>在上面输入一件要做的事吧</div>';
        return;
      }
      // 分组：进行中 / 已完成
      const undoneItems=items.filter(t=>!t.done), doneItems=items.filter(t=>t.done);
      let html='';
      if(undoneItems.length){
        html+='<div class="group-title">进行中 · '+undoneItems.length+'</div>';
        html+=undoneItems.map(row).join('');
      }
      if(doneItems.length){
        html+='<div class="group-title">已完成 · '+doneItems.length+'</div>';
        html+=doneItems.map(row).join('');
      }
      list.innerHTML=html;
      list.querySelectorAll('[data-toggle]').forEach(el=>el.onchange=async()=>{
        const r=await window.api.todoToggle(el.dataset.toggle);
        if(r.ok){if(r.reward)toast('🎉 完成待办，金币 +'+r.reward);refresh();}
      });
      list.querySelectorAll('[data-del]').forEach(el=>el.onclick=async()=>{
        await window.api.todoDelete(el.dataset.del);refresh();
      });
    }catch(e){list.innerHTML='<div class="empty">加载失败：'+esc(e.message)+'</div>'}
  }
  function row(t){
    return `<div class="item ${t.done?'done':''}">
      <input type="checkbox" data-toggle="${t.id}" ${t.done?'checked':''} title="标记完成">
      <span class="prio ${t.priority}" title="${PRIO[t.priority]||''}"></span>
      <span class="txt">${esc(t.text)}</span>
      <span class="time">${fmt(t.createdAt)}</span>
      <button class="del" data-del="${t.id}" title="删除">×</button>
    </div>`;
  }
  async function add(){
    const text=input.value.trim();if(!text){input.focus();return}
    const r=await window.api.todoAdd(text,$('#priority').value);
    if(r.ok){input.value='';refresh();toast('已添加待办')}
    else toast(r.msg||'添加失败');
  }
  $('#addBtn').onclick=add;
  input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();add()}});
  $('#clearBtn').onclick=async()=>{
    const r=await window.api.todoClearDone();
    toast(r.count?`已清除 ${r.count} 项已完成`:'没有已完成的待办');refresh();
  };
  refresh();
})();

'use strict';
// AI 助手知识笔记：按储能/办公/编程分类自动归档、全文检索
// 独立文件存储，不影响排查本 issues.json
const fs = require('fs');
const path = require('path');

const CATEGORIES = [
  '电池/BMS', 'PCS/逆变器', 'EMS/监控', '温控/消防', '通信/规约',
  '并离网/并网', '配电/电气', '软件/平台', '办公/流程', '编程/工具', '其他'
];

// 自动分类规则（关键词命中打分，命中越多越靠前）
const RULES = {
  '电池/BMS': ['电池','bms','电芯','单体','soc','soh','压差','均衡','簇','容量','充放电','绝缘','模组','温度探头','电池柜'],
  'PCS/逆变器': ['pcs','逆变器','变流器','igbt','功率模块','母线','直流侧','交流侧','转换效率','谐波'],
  'EMS/监控': ['ems','能量管理','监控','后台','调度','遥测','遥信','报表','充放电策略','峰谷','需量','电价'],
  '温控/消防': ['温控','空调','液冷','消防','灭火','烟感','温感','过热','风道','冷板','加热','除湿'],
  '通信/规约': ['104','61850','modbus','dnp3','goose','sv','mms','规约','报文','asdu','typeid','cot','ioa','tcp','串口','can','通信','通讯','协议','ip','网关','交换机','wireshark','过滤'],
  '并离网/并网': ['并离网','并网','离网','切换','sts','同期','孤岛','防孤岛','微网','黑启动'],
  '配电/电气': ['配电','断路器','开关','熔断器','接地','漏电','短路','电缆','接线','端子','变压器','母线','功率因数'],
  '软件/平台': ['软件','系统','app','升级','版本','配置','参数','日志','死机','重启','界面','数据库','备份','部署'],
  '办公/流程': ['流程','规范','模板','日报','周报','会议','审批','文档','汇报','排班','台账','验收','调试报告'],
  '编程/工具': ['代码','python','csharp','c#','javascript','js','sql','git','函数','类','接口','bug','编译','regex','正则','脚本','工具','excel','csv']
};

function autoCategory(title, content, tags) {
  const text = [title, content, Array.isArray(tags) ? tags.join(' ') : tags].join(' ').toLowerCase();
  let best = '其他', bestScore = 0;
  for (const [cat, kws] of Object.entries(RULES)) {
    let score = 0;
    for (const kw of kws) if (text.includes(kw)) score++;
    if (score > bestScore) { bestScore = score; best = cat; }
  }
  return best;
}

function createStore(filePath) {
  let notes = [];
  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      notes = Array.isArray(d.notes) ? d.notes : [];
    } catch (e) { notes = []; }
  }
  function save() {
    try { fs.writeFileSync(filePath, JSON.stringify({ notes }, null, 2), 'utf-8'); }
    catch (e) { console.error('[知识笔记]保存失败', e.message); }
  }
  load();

  function add(data) {
    load();
    const title = String(data.title || '').trim();
    const content = String(data.content || '').trim();
    if (!title && !content) return { ok: false, error: '标题和内容不能都为空' };
    const tags = Array.isArray(data.tags) ? data.tags :
      String(data.tags || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
    const cat = (data.category && CATEGORIES.includes(data.category)) ? data.category : autoCategory(title, content, tags);
    const now = new Date().toISOString();
    const item = {
      id: 'n' + Date.now() + Math.floor(Math.random() * 1000),
      title: title || content.slice(0, 30),
      content,
      category: cat,
      tags,
      source: data.source || '手动',
      hits: 0,
      createdAt: now,
      updatedAt: now
    };
    notes.unshift(item);
    save();
    return { ok: true, note: item };
  }

  function search(query, category) {
    load();
    const q = String(query || '').trim().toLowerCase();
    const cat = String(category || '').trim();
    let pool = notes;
    if (cat && cat !== '全部' && CATEGORIES.includes(cat)) pool = pool.filter(n => n.category === cat);
    let result;
    if (!q) result = pool.slice(0, 50);
    else {
      const terms = q.split(/[\s,，、]+/).filter(Boolean);
      result = pool.map(n => {
        const hay = [n.title, n.content, n.category, (n.tags || []).join(' ')].join(' ').toLowerCase();
        let score = 0;
        for (const t of terms) {
          if (n.title.toLowerCase().includes(t)) score += 5;
          if ((n.tags || []).some(tag => tag.toLowerCase().includes(t))) score += 3;
          if (hay.includes(t)) score += 1;
        }
        return { n, score };
      }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).map(x => x.n).slice(0, 50);
    }
    // 命中计数（AI 检索时累加，方便知道哪些笔记常用）
    if (q) {
      for (const n of result) { n.hits = (n.hits || 0) + 1; }
      save();
    }
    return { ok: true, notes: result, total: pool.length };
  }

  function update(id, patch) {
    load();
    const n = notes.find(x => x.id === id);
    if (!n) return { ok: false, error: '笔记不存在' };
    for (const k of ['title', 'content', 'category', 'tags', 'source']) {
      if (patch[k] !== undefined) n[k] = patch[k];
    }
    n.updatedAt = new Date().toISOString();
    save();
    return { ok: true, note: n };
  }

  function remove(id) {
    load();
    const before = notes.length;
    notes = notes.filter(x => x.id !== id);
    save();
    return { ok: notes.length < before };
  }

  function categories() {
    load();
    const counts = {};
    notes.forEach(n => { counts[n.category] = (counts[n.category] || 0) + 1; });
    return { ok: true, categories: CATEGORIES, counts, total: notes.length };
  }

  return { add, search, update, remove, categories, load, all: () => notes.slice() };
}

module.exports = { createStore, CATEGORIES, autoCategory };

'use strict';
const fs = require('fs');
const path = require('path');

function safeRead(p) {
  try { return fs.readFileSync(p, 'utf-8'); } catch (e) { return ''; }
}

// 解析 YAML frontmatter（轻量实现，支持字符串/数组/数字，不依赖第三方库）
function parseFrontmatter(text) {
  const meta = {};
  let body = text || '';
  if (body.startsWith('\uFEFF')) body = body.slice(1);
  const m = body.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  if (m) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const idx = s.indexOf(':');
      if (idx < 0) continue;
      const key = s.slice(0, idx).trim();
      let val = s.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      } else if (val.startsWith('[') && val.endsWith(']')) {
        val = val.slice(1, -1).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      }
      meta[key] = val;
    }
    body = body.slice(m[0].length);
  }
  return { meta, body: body.trim() };
}

function findExe(dir, name) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
  // 优先同名 exe
  const exact = entries.find(e => e.isFile() && e.name.toLowerCase() === (name + '.exe').toLowerCase());
  if (exact) return { path: path.join(dir, exact.name), mismatch: false };
  // 其次任意 exe
  const anyExe = entries.find(e => e.isFile() && e.name.toLowerCase().endsWith('.exe'));
  return anyExe ? { path: path.join(dir, anyExe.name), mismatch: true } : null;
}

function scanTools(toolsDir) {
  const categories = [];
  const warnings = [];
  if (!fs.existsSync(toolsDir)) {
    return { categories, warnings: ['工具目录不存在：' + toolsDir] };
  }
  let catEntries = [];
  try { catEntries = fs.readdirSync(toolsDir, { withFileTypes: true }); } catch (e) {
    return { categories, warnings: ['无法读取工具目录：' + e.message] };
  }

  for (const catEntry of catEntries) {
    if (!catEntry.isDirectory() || catEntry.name.startsWith('_')) continue;
    const catDir = path.join(toolsDir, catEntry.name);

    // 分类配置
    let catMeta = {};
    const catMd = path.join(catDir, 'category.md');
    if (fs.existsSync(catMd)) {
      const parsed = parseFrontmatter(safeRead(catMd));
      catMeta = parsed.meta;
    }

    const tools = [];
    let toolEntries = [];
    try { toolEntries = fs.readdirSync(catDir, { withFileTypes: true }); } catch (e) { continue; }
    for (const toolEntry of toolEntries) {
      if (!toolEntry.isDirectory() || toolEntry.name.startsWith('_')) continue;
      const toolDir = path.join(catDir, toolEntry.name);
      const mdPath = path.join(toolDir, 'tool.md');
      const hasMd = fs.existsSync(mdPath);
      const parsed = hasMd ? parseFrontmatter(safeRead(mdPath)) : { meta: {}, body: '' };
      const exeInfo = findExe(toolDir, toolEntry.name);

      const tool = {
        id: catEntry.name + '/' + toolEntry.name,
        folder: toolEntry.name,
        category: catEntry.name,
        name: parsed.meta.name || toolEntry.name,
        description: parsed.meta.description || '（未提供描述）',
        version: parsed.meta.version || '',
        icon: parsed.meta.icon || '🔧',
        author: parsed.meta.author || '',
        tags: Array.isArray(parsed.meta.tags) ? parsed.meta.tags : (parsed.meta.tags ? [parsed.meta.tags] : []),
        body: parsed.body,
        exe: exeInfo && !exeInfo.mismatch ? exeInfo.path : (exeInfo ? exeInfo.path : ''),
        exeMismatch: !!(exeInfo && exeInfo.mismatch),
        hasMd,
        dir: toolDir
      };
      if (!hasMd) warnings.push(`工具 ${tool.id} 缺少 tool.md`);
      if (!tool.exe) warnings.push(`工具 ${tool.id} 未找到 exe`);
      if (tool.exeMismatch) warnings.push(`工具 ${tool.id} 的 exe 名称与文件夹不一致：${path.basename(tool.exe)}`);
      tools.push(tool);
    }

    tools.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    // 空分类不展示（比如整个分类的工具被移走/删掉后，避免界面上出现空白 tab）
    if (!tools.length) continue;
    categories.push({
      id: catEntry.name,
      name: catMeta.name || catEntry.name,
      icon: catMeta.icon || '📦',
      description: catMeta.description || '',
      order: Number(catMeta.order) || 999,
      tools
    });
  }
  categories.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'zh-CN'));
  return { categories, warnings };
}

function getToolsDir() {
  // 依次尝试：资源目录、exe 同级、开发环境。用第一个实际存在的。
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'tools'));
  candidates.push(path.join(__dirname, '..', '..', 'tools'));  // resources/app/src -> resources/tools
  candidates.push(path.join(__dirname, '..', 'tools'));        // 开发环境 src/../tools
  if (process.execPath) candidates.push(path.join(path.dirname(process.execPath), 'resources', 'tools'));
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (e) {}
  }
  return candidates[0];
}
function appIsPackaged() {
  const f = (typeof require !== 'undefined' && require.main && require.main.filename) || '';
  return f.indexOf('app.asar') >= 0 || f.indexOf('resources\\app') >= 0 || f.indexOf('resources/app') >= 0;
}

module.exports = { scanTools, getToolsDir, parseFrontmatter };

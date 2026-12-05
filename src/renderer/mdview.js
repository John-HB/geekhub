/* Markdown 预览器：marked 解析 + mermaid 流程图渲染 + 文件打开/拖拽/导出 */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const src = $('#src');
  const preview = $('#preview');
  const fileInput = $('#fileInput');
  const statusEl = $('#status');

  // mermaid 初始化（Chromium 内核，离线渲染）
  if (window.mermaid) {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'default',
      securityLevel: 'loose',
      flowchart: { useMaxWidth: true, htmlLabels: true, curve: 'basis' },
      sequence: { useMaxWidth: true },
      gantt: { useMaxWidth: true }
    });
  }

  let renderSeq = 0;   // 防止异步渲染竞态

  function toast(msg) {
    statusEl.textContent = msg;
    statusEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => statusEl.classList.remove('show'), 2200);
  }

  // 把 mermaid 代码块替换成占位 div，渲染后填充 SVG
  function prepareMermaid(html) {
    // marked 生成 <pre><code class="language-mermaid">...</code></pre>
    const re = /<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g;
    let i = 0;
    return html.replace(re, (_m, code) => {
      const id = 'mmd-' + (++i);
      const text = code.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
                       .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
      return `<div class="mermaid" id="${id}" data-code="${encodeURIComponent(text)}">${escapeHtml(text)}</div>`;
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // 渲染入口
  async function render() {
    const seq = ++renderSeq;
    const text = src.value || '';
    let html;
    try {
      html = marked.parse(text, { gfm: true, breaks: false });
    } catch (e) {
      preview.innerHTML = `<blockquote>解析失败：${escapeHtml(e.message)}</blockquote>`;
      return;
    }
    html = prepareMermaid(html);
    preview.innerHTML = html;

    // 渲染 mermaid 流程图
    const blocks = preview.querySelectorAll('.mermaid');
    if (blocks.length && window.mermaid) {
      for (const el of blocks) {
        if (seq !== renderSeq) return;   // 已有更新的渲染请求
        try {
          const code = decodeURIComponent(el.getAttribute('data-code') || '');
          const { svg } = await mermaid.render('svg-' + el.id, code);
          if (seq !== renderSeq) return;
          el.innerHTML = svg;
        } catch (e) {
          // 语法错误时显示原代码 + 错误提示，不影响其它内容
          if (seq !== renderSeq) return;
          el.innerHTML = `<pre style="text-align:left;color:#b91c1c;white-space:pre-wrap">流程图语法错误：\n${escapeHtml(e.message || String(e))}\n\n${escapeHtml(decodeURIComponent(el.getAttribute('data-code') || ''))}</pre>`;
        }
      }
    }
  }

  // 防抖输入
  let timer = null;
  src.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(render, 260);
  });
  src.addEventListener('keydown', (e) => {
    // Tab 插入两个空格
    if (e.key === 'Tab') {
      e.preventDefault();
      const p = src.selectionStart;
      src.value = src.value.slice(0, p) + '  ' + src.value.slice(src.selectionEnd);
      src.selectionStart = src.selectionEnd = p + 2;
      src.dispatchEvent(new Event('input'));
    }
  });

  // 打开 md 文件（自动判断 UTF-8 / GBK）
  function readFileText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(file);
    }).then(buf => {
      const bytes = new Uint8Array(buf);
      // UTF-8 BOM
      if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        return new TextDecoder('utf-8').decode(bytes.slice(3));
      }
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (e) {
        // 回退 GBK
        try { return new TextDecoder('gbk').decode(bytes); }
        catch (e2) { return new TextDecoder('utf-8').decode(bytes); }
      }
    });
  }

  async function openFile(file) {
    if (!file) return;
    try {
      const text = await readFileText(file);
      src.value = text;
      render();
      toast('已打开：' + file.name);
    } catch (e) {
      toast('打开失败：' + e.message);
    }
  }

  $('#btnOpen').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    openFile(fileInput.files[0]);
    fileInput.value = '';
  });

  // 拖拽打开
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault(); dragDepth++; document.body.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', (e) => {
    e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); }
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) openFile(f);
  });

  // 示例（含流程图）
  $('#btnDemo').addEventListener('click', () => {
    src.value = [
      '# Markdown 预览器示例',
      '',
      '支持 **粗体**、*斜体*、`行内代码`、[链接](https://example.com)。',
      '',
      '## 特性',
      '',
      '- 富文本实时预览',
      '- ✅ 任务列表',
      '- 表格：',
      '',
      '| 功能 | 状态 |',
      '|---|---|',
      '| Markdown | ✅ |',
      '| Mermaid 流程图 | ✅ |',
      '',
      '## 流程图（mermaid）',
      '',
      '```mermaid',
      'flowchart TD',
      '    A[开始] --> B{判断条件}',
      '    B -->|是| C[执行操作]',
      '    B -->|否| D[结束]',
      '    C --> D',
      '```',
      '',
      '## 代码块',
      '',
      '```python',
      'print("Hello, GeekHub!")',
      '```',
      '',
      '> 提示：可以直接把 .md 文件拖进窗口。'
    ].join('\n');
    render();
    toast('已载入示例');
  });

  // 导出独立 HTML（把渲染后的内容和样式打包）
  $('#btnExport').addEventListener('click', () => {
    const style = document.querySelector('style').textContent;
    const body = preview.innerHTML;
    const safe = body.replace(/<script[\s\S]*?<\/script>/gi, '');
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>Markdown 导出</title><style>${style}\nbody{padding:24px}#preview{padding:0;overflow:visible}</style></head><body><div id="preview">${safe}</div></body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'markdown-preview.html';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('已导出 HTML');
  });

  // 初始载入示例
  $('#btnDemo').click();
})();

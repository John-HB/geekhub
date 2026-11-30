/**
 * 把顶层 models/ 里的 Live2D 模型同步到代码期望的位置 src/renderer/assets/live2d/
 * 由 npm install 后自动调用（postinstall），也可手动 node scripts/sync-models.js
 * 这样仓库里模型与代码分区存放，但 clone + npm install 后即可直接编译。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'models');
const dst = path.join(root, 'src', 'renderer', 'assets', 'live2d');

if (!fs.existsSync(src)) {
  console.log('[sync-models] 未找到 models/，跳过（若只编译代码请确认模型位置）');
  process.exit(0);
}

function copyDir(a, b) {
  if (!fs.existsSync(b)) fs.mkdirSync(b, { recursive: true });
  for (const e of fs.readdirSync(a, { withFileTypes: true })) {
    const from = path.join(a, e.name), to = path.join(b, e.name);
    if (e.isDirectory()) copyDir(from, to);
    else if (!fs.existsSync(to)) fs.copyFileSync(from, to);
  }
}

copyDir(src, dst);
console.log('[sync-models] 模型已同步到 src/renderer/assets/live2d/');

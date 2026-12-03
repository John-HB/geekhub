const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  close: () => ipcRenderer.invoke('annotate-close'),
  save: () => ipcRenderer.invoke('annotate-save'),
  capture: () => ipcRenderer.invoke('annotate-capture'),
  copyImage: (dataUrl) => ipcRenderer.invoke('annotate-copy-image', dataUrl),
  saveImage: (dataUrl) => ipcRenderer.invoke('annotate-save-image', dataUrl),
  reveal: (file) => ipcRenderer.invoke('annotate-reveal', file),
  passthrough: (on) => ipcRenderer.invoke('annotate-passthrough', on),
  hover: (on) => ipcRenderer.invoke('annotate-hover', on),
  onToast: (cb) => ipcRenderer.on('toast', (e, msg) => cb(msg))
});

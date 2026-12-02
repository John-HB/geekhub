const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  close: () => ipcRenderer.invoke('annotate-close'),
  save: () => ipcRenderer.invoke('annotate-save'),
  passthrough: (on) => ipcRenderer.invoke('annotate-passthrough', on),
  hover: (on) => ipcRenderer.invoke('annotate-hover', on),
  onToast: (cb) => ipcRenderer.on('toast', (e, msg) => cb(msg))
});

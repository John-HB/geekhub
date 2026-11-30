const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pickerApi', {
  list: () => ipcRenderer.invoke('picker-list'),
  pick: (name) => ipcRenderer.send('picker-pick', name),
  close: () => ipcRenderer.send('picker-close'),
  onThumb: (cb) => ipcRenderer.on('thumb-ready', (e, n) => cb(n)),
  requestThumb: (name) => ipcRenderer.send('thumb-request', name),
  thumbPath: (name) => ipcRenderer.invoke('thumb-path', name),
  onTheme: (cb) => ipcRenderer.on('ui-theme-changed', (e, t) => cb(t))
});

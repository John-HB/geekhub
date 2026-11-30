const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gachaApi', {
  economy: () => ipcRenderer.invoke('economy'),
  pull: (count) => ipcRenderer.invoke('gacha-pull', count),
  collection: () => ipcRenderer.invoke('gacha-collection'),
  thumbPath: (name) => ipcRenderer.invoke('thumb-path', name),
  setModel: (name) => ipcRenderer.invoke('market-set-current', name),
  close: () => ipcRenderer.send('gacha-close'),
  onTheme: (cb) => ipcRenderer.on('ui-theme-changed', (e, t) => cb(t))
});

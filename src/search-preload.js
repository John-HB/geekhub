const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('searchApi', {
  search: (q) => ipcRenderer.invoke('search-tools', q),
  launch: (id) => ipcRenderer.invoke('launch-by-id', id),
  hide: () => ipcRenderer.send('hide-search'),
  onFocus: (cb) => ipcRenderer.on('search-focused', () => cb())
});

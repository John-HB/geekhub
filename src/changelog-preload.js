const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('changelogApi', {
  get: () => ipcRenderer.invoke('changelog-get')
});

const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('groupApi', {
  models: () => ipcRenderer.invoke('live2d-models'),
  displayName: (n) => ipcRenderer.invoke('model-display-name', n),
  sources: () => ipcRenderer.invoke('switch-sources'),
  favList: () => ipcRenderer.invoke('fav-list'),
  favToggle: (name) => ipcRenderer.invoke('fav-toggle', name),
  groupModels: (g) => ipcRenderer.invoke('group-models', g),
  setSource: (g) => ipcRenderer.invoke('switch-set-source', g),
  save: (name, models) => ipcRenderer.invoke('switch-group-save', { name, models }),
  del: (name) => ipcRenderer.invoke('switch-group-delete', name),
  rename: (oldName, newName) => ipcRenderer.invoke('switch-group-rename', { oldName, newName }),
  close: () => ipcRenderer.send('group-close')
});

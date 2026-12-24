const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('planApi', {
  get: () => ipcRenderer.invoke('plan-get'),
  add: (text) => ipcRenderer.invoke('plan-add', text),
  toggle: (id) => ipcRenderer.invoke('plan-toggle', id),
  remove: (id) => ipcRenderer.invoke('plan-remove', id),
  edit: (id, text) => ipcRenderer.invoke('plan-edit', id, text),
  clearDone: () => ipcRenderer.invoke('plan-clear-done'),
  setView: (v) => ipcRenderer.invoke('plan-set-view', v),
  setLock: (v) => ipcRenderer.invoke('plan-set-lock', v),
  hide: () => ipcRenderer.invoke('plan-hide'),
  close: () => ipcRenderer.invoke('plan-close'),
  history: () => ipcRenderer.invoke('plan-history'),
  restore: (index) => ipcRenderer.invoke('plan-restore', index),
  onChanged: (cb) => ipcRenderer.on('plan-changed', () => cb())
});

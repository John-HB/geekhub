const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('noteApi', {
  load: () => ipcRenderer.invoke('note-load'),
  save: (text) => ipcRenderer.invoke('note-save', text),
  close: () => ipcRenderer.send('note-close'),
  drag: (dx, dy) => ipcRenderer.send('note-drag', dx, dy)
});

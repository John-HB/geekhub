const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  aiChat: (text) => ipcRenderer.invoke('ai-chat', text),
  aiConfig: () => ipcRenderer.invoke('ai-config'),
  aiConfigSet: (cfg) => ipcRenderer.invoke('ai-config-set', cfg),
  aiTest: () => ipcRenderer.invoke('ai-test'),
  aiModels: (cfg) => ipcRenderer.invoke('ai-models', cfg),
  aiClear: () => ipcRenderer.invoke('ai-clear'),
  aiMemory: () => ipcRenderer.invoke('ai-memory')
});

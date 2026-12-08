const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  aiChat: (text) => ipcRenderer.invoke('ai-chat', text),
  aiConfig: () => ipcRenderer.invoke('ai-config'),
  aiConfigSet: (cfg) => ipcRenderer.invoke('ai-config-set', cfg),
  aiTest: () => ipcRenderer.invoke('ai-test'),
  aiModels: (cfg) => ipcRenderer.invoke('ai-models', cfg),
  aiClear: () => ipcRenderer.invoke('ai-clear'),
  aiMemory: () => ipcRenderer.invoke('ai-memory'),
  aiMemorySet: (k, v) => ipcRenderer.invoke('ai-memory-set', k, v),
  aiMemoryDel: (k) => ipcRenderer.invoke('ai-memory-del', k),
  aiSessions: () => ipcRenderer.invoke('ai-sessions'),
  aiSessionSwitch: (id) => ipcRenderer.invoke('ai-session-switch', id),
  aiSessionRename: (id, name) => ipcRenderer.invoke('ai-session-rename', id, name),
  aiSessionDel: (id) => ipcRenderer.invoke('ai-session-del', id),
  aiChatStream: (text) => ipcRenderer.invoke('ai-chat-stream', text),
  aiStreamStop: () => ipcRenderer.send('ai-stream-stop'),
  onStreamDelta: (cb) => ipcRenderer.on('ai-stream-delta', (e, d) => cb(d)),
  onStreamDone: (cb) => ipcRenderer.on('ai-stream-done', (e, d) => cb(d)),
  onStreamError: (cb) => ipcRenderer.on('ai-stream-error', (e, d) => cb(d)),
  onReminder: (cb) => ipcRenderer.on('ai-reminder-fired', (e, d) => cb(d))
});

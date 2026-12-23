const { contextBridge, ipcRenderer } = require('electron');
// 流式回调单例：只保留当前对话的回调，避免多次对话监听器叠加导致回复串到旧气泡
const _streamCbs = { delta: null, done: null, error: null, progress: null };
ipcRenderer.on('ai-stream-delta', (e, d) => { if (_streamCbs.delta) _streamCbs.delta(d); });
ipcRenderer.on('ai-stream-done', (e, d) => { if (_streamCbs.done) _streamCbs.done(d); });
ipcRenderer.on('ai-stream-error', (e, d) => { if (_streamCbs.error) _streamCbs.error(d); });
ipcRenderer.on('ai-stream-progress', (e, d) => { if (_streamCbs.progress) _streamCbs.progress(d); });
contextBridge.exposeInMainWorld('api', {
  aiChat: (text) => ipcRenderer.invoke('ai-chat', text),
  aiConfig: () => ipcRenderer.invoke('ai-config'),
  aiConfigSet: (cfg) => ipcRenderer.invoke('ai-config-set', cfg),
  aiConfigsList: () => ipcRenderer.invoke('ai-configs-list'),
  aiConfigSave: (name) => ipcRenderer.invoke('ai-config-save', name),
  aiConfigLoad: (name) => ipcRenderer.invoke('ai-config-load', name),
  aiConfigDelete: (name) => ipcRenderer.invoke('ai-config-delete', name),
  aiTest: () => ipcRenderer.invoke('ai-test'),
  aiModels: (cfg) => ipcRenderer.invoke('ai-models', cfg),
  aiClear: () => ipcRenderer.invoke('ai-clear'),
  aiContextStats: () => ipcRenderer.invoke('ai-context-stats'),
  aiContextCompress: (keep) => ipcRenderer.invoke('ai-context-compress', keep),
  aiMemory: () => ipcRenderer.invoke('ai-memory'),
  aiMemorySet: (k, v) => ipcRenderer.invoke('ai-memory-set', k, v),
  aiMemoryDel: (k) => ipcRenderer.invoke('ai-memory-del', k),
  aiHistory: () => ipcRenderer.invoke('ai-history'),
  aiSessions: () => ipcRenderer.invoke('ai-sessions'),
  aiSessionNew: (name, group) => ipcRenderer.invoke('ai-session-new', name, group),
  aiRestoreBackup: () => ipcRenderer.invoke('ai-restore-backup'),
  aiSessionCurrent: () => ipcRenderer.invoke('ai-session-current'),
  aiGroupList: () => ipcRenderer.invoke('ai-group-list'),
  aiGroupAdd: (name) => ipcRenderer.invoke('ai-group-add', name),
  aiGroupRename: (oldName, newName) => ipcRenderer.invoke('ai-group-rename', oldName, newName),
  aiGroupDel: (name) => ipcRenderer.invoke('ai-group-del', name),
  aiSessionSwitch: (id) => ipcRenderer.invoke('ai-session-switch', id),
  aiSessionRename: (id, name, group) => ipcRenderer.invoke('ai-session-rename', id, name, group),
  aiSessionDel: (id) => ipcRenderer.invoke('ai-session-del', id),
  aiChatStream: (text) => ipcRenderer.invoke('ai-chat-stream', text),
  aiStreamStop: () => ipcRenderer.send('ai-stream-stop'),
  // 单例回调：每次对话只让最新注册的回调生效，避免监听器累积导致新回复写进旧气泡
  onStreamDelta: (cb) => { _streamCbs.delta = cb; },
  onStreamDone: (cb) => { _streamCbs.done = cb; },
  onStreamError: (cb) => { _streamCbs.error = cb; },
  onStreamProgress: (cb) => { _streamCbs.progress = cb; },
  onReminder: (cb) => ipcRenderer.on('ai-reminder-fired', (e, d) => cb(d)),
  issueList: () => ipcRenderer.invoke('issue-list'),
  issueSearch: (q, cat) => ipcRenderer.invoke('issue-search', q, cat),
  issueCategories: () => ipcRenderer.invoke('issue-categories'),
  issueAdd: (data) => ipcRenderer.invoke('issue-add', data),
  issueUpdate: (id, patch) => ipcRenderer.invoke('issue-update', id, patch),
  issueDelete: (id) => ipcRenderer.invoke('issue-delete', id),
  noteSearch: (q, cat) => ipcRenderer.invoke('note-search', q, cat),
  noteAdd: (data) => ipcRenderer.invoke('note-add', data),
  noteUpdate: (id, patch) => ipcRenderer.invoke('note-update', id, patch),
  noteDelete: (id) => ipcRenderer.invoke('note-delete', id),
  noteCategories: () => ipcRenderer.invoke('note-categories')
});

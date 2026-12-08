const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  todoList: () => ipcRenderer.invoke('todo-list'),
  todoAdd: (text, priority) => ipcRenderer.invoke('todo-add', text, priority),
  todoToggle: (id) => ipcRenderer.invoke('todo-toggle', id),
  todoDelete: (id) => ipcRenderer.invoke('todo-delete', id),
  todoClearDone: () => ipcRenderer.invoke('todo-clear-done')
});

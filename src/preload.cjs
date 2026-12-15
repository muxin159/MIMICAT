const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, ...args) => { callback(...args); };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('cairn', {
  load: () => ipcRenderer.invoke('cairn:load'),
  save: (data) => ipcRenderer.invoke('cairn:save', data),
  info: () => ipcRenderer.invoke('cairn:info'),

  hot: (payload) => ipcRenderer.send('cairn:hot', payload),
  settings: (value) => ipcRenderer.send('cairn:settings', value),
  display: () => ipcRenderer.invoke('cairn:display'),
  dragStart: (payload) => ipcRenderer.send('cairn:drag-start', payload),
  dragEnd: () => ipcRenderer.send('cairn:drag-end'),

  autostart: () => ipcRenderer.invoke('cairn:autostart'),
  setAutostart: (on) => ipcRenderer.invoke('cairn:set-autostart', !!on),
  setDesktopMenu: (on) => ipcRenderer.invoke('cairn:set-desktop-menu', !!on),
  setMediaWatch: (on) => ipcRenderer.invoke('cairn:set-media-watch', !!on),
  debugHot: () => ipcRenderer.invoke('cairn:debug-hot'),
  mediaControl: (action) => ipcRenderer.invoke('cairn:media-control', action),
  typing: (on) => ipcRenderer.invoke('cairn:typing', !!on),

  boxCreate: (id) => ipcRenderer.invoke('cairn:box-create', id),
  boxFiles: (id) => ipcRenderer.invoke('cairn:box-files', id),
  boxAdd: (id, paths) => ipcRenderer.invoke('cairn:box-add', id, paths),
  boxOpen: (p) => ipcRenderer.invoke('cairn:box-open', p),
  boxReveal: (id) => ipcRenderer.invoke('cairn:box-reveal', id),
  boxRestore: (id, p) => ipcRenderer.invoke('cairn:box-restore', id, p),
  boxTrash: (p) => ipcRenderer.invoke('cairn:box-trash', p),
  boxRemove: (id) => ipcRenderer.invoke('cairn:box-remove', id),
  boxFileMenu: (id, p) => ipcRenderer.invoke('cairn:box-file-menu', id, p),
  boxDragOut: (p) => ipcRenderer.invoke('cairn:box-drag-out', p),
  boxMove: (fromId, toId, p) => ipcRenderer.invoke('cairn:box-move', fromId, toId, p),
  boxMenu: (id) => ipcRenderer.invoke('cairn:box-menu', id),
  boxRename: (p, name) => ipcRenderer.invoke('cairn:box-rename', p, name),
  boxShow: (p) => ipcRenderer.invoke('cairn:box-show', p),
  pickAudio: () => ipcRenderer.invoke('cairn:widget-pick-audio'),
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },

  quit: () => ipcRenderer.send('cairn:quit'),
  debugRect: (payload) => ipcRenderer.send('cairn:debug-rect', payload),
  debugNote: (note) => ipcRenderer.send('cairn:debug-note', note),

  onActivity: (callback) => subscribe('cairn:activity', callback),
  onCmd: (callback) => subscribe('cairn:cmd', callback),
  onCap: (callback) => subscribe('cairn:cap', callback),
  onView: (callback) => subscribe('cairn:view', callback),
  onMedia: (callback) => subscribe('cairn:media', callback),
  onStore: (callback) => subscribe('cairn:store', callback),
});

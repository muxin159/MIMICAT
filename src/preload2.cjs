const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 只把系统拖放中的 File 转为授权请求，页面传入的路径字符串不能授予访问权。
window.addEventListener('drop', event => {
  if (!event.isTrusted) return;
  const surface = new URLSearchParams(location.search).get('surface');
  if (surface !== 'cat' && surface !== 'ai') return;
  const paths = Array.from(event.dataTransfer?.files || [], file => webUtils.getPathForFile(file)).filter(Boolean);
  if (paths.length) ipcRenderer.send('cairn:manage-drop', paths);
}, true);

const subscribe = (channel, callback) => {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('cairn', {
  /* store:主进程单写,渲染层只发 mutation */
  load: () => ipcRenderer.invoke('cairn:load'),
  info: () => ipcRenderer.invoke('cairn:info'),
  patchBox: (id, patch) => ipcRenderer.invoke('cairn:patch-box', id, patch),
  patchWidget: (id, patch) => ipcRenderer.invoke('cairn:patch-widget', id, patch),
  patchSettings: (patch) => ipcRenderer.invoke('cairn:patch-settings', patch),
  addBox: (at) => ipcRenderer.invoke('cairn:add-box', at),
  addWidget: (type, at) => ipcRenderer.invoke('cairn:add-widget', type, at),
  removeWidget: (id) => ipcRenderer.invoke('cairn:remove-widget', id),
  pet: () => ipcRenderer.invoke('cairn:pet'),
  hot: (payload) => ipcRenderer.send('cairn:hot', payload),
  debugHot: () => ipcRenderer.invoke('cairn:debug-hot'),
  dragStart: (payload) => ipcRenderer.send('cairn:drag-start', payload),
  dragMotion: () => ipcRenderer.send('cairn:drag-motion'),
  dragEnd: () => ipcRenderer.invoke('cairn:drag-end'),
  nativePointerRelease: process.platform === 'win32',
  onCatDragFinished: (callback) => subscribe('cairn:cat-drag-finished', callback),
  display: () => ipcRenderer.invoke('cairn:display'),
  onCap: (callback) => subscribe('cairn:cap', callback),
  resetPets: () => ipcRenderer.invoke('cairn:reset-pets'),
  catHot: (rect) => ipcRenderer.send('cairn:cat-hot', rect),

  /* 窗口拖动/缩放:主进程移动原生窗口 */
  winDragStart: (kind, id, press) => ipcRenderer.send('cairn:win-drag-start', kind, id, press),
  winDragEnd: () => ipcRenderer.send('cairn:win-drag-end'),
  surfaceResizeStart: (kind, id, corner, press) => ipcRenderer.send('cairn:surface-resize-start', kind, id, corner, press),
  surfaceResizeEnd: () => ipcRenderer.send('cairn:surface-resize-end'),
  onSurfaceResizeFinished: (callback) => subscribe('cairn:resize-finished', callback),
  onSurfaceResizePreview: (callback) => subscribe('cairn:resize-preview', callback),
  onMoveGuides: (callback) => subscribe('cairn:move-guides', callback),
  moveGuideState: () => ipcRenderer.invoke('cairn:move-guide-state'),

  /* 猫/设置 */
  catMenu: (point) => ipcRenderer.send('cairn:cat-menu', point),
  openSettings: () => ipcRenderer.send('cairn:open-settings'),
  closeSettings: () => ipcRenderer.send('cairn:close-settings'),
  settingsResize: (height) => ipcRenderer.send('cairn:settings-resize', height),

  /* 文件格子 */
  boxFiles: (id) => ipcRenderer.invoke('cairn:box-files', id),
  systemIcons: () => ipcRenderer.invoke('cairn:system-icons'),
  openSystemIcon: (kind) => ipcRenderer.invoke('cairn:open-system-icon', kind),
  nativeDropStatus: () => ipcRenderer.invoke('cairn:native-drop-status'),
  previewFiles: (id, name, icon, count) => ipcRenderer.send('cairn:file-preview-start', id, name, icon, count),
  stopFilePreview: () => ipcRenderer.send('cairn:file-preview-stop'),
  onFilePreview: (callback) => subscribe('cairn:file-preview', callback),
  onDropHighlight: (callback) => subscribe('cairn:drop-highlight', callback),
  onDropSlot: (callback) => subscribe('cairn:drop-slot', callback),
  dropSlot: (payload) => ipcRenderer.send('cairn:drop-slot', payload),
  onFileRelease: (callback) => subscribe('cairn:file-release', callback),
  boxDropOut: (id, paths, release) => ipcRenderer.invoke('cairn:box-drop-out', id, paths, release),
  onBoxFilesChanged: (callback) => subscribe('cairn:box-files-changed', callback),
  onFilesHint: (callback) => subscribe('cairn:files-hint', callback),
  boxAdd: (id, paths) => ipcRenderer.invoke('cairn:box-add', id, paths),
  boxOpen: (path) => ipcRenderer.invoke('cairn:box-open', path),
  boxReveal: (id) => ipcRenderer.invoke('cairn:box-reveal', id),
  boxRestore: (id, path) => ipcRenderer.invoke('cairn:box-restore', id, path),
  boxTrash: (id, paths) => ipcRenderer.invoke('cairn:box-trash', id, paths),
  boxFileMenu: (id, path) => ipcRenderer.invoke('cairn:box-file-menu', id, path),
  boxDragOut: (path) => ipcRenderer.invoke('cairn:box-drag-out', path),
  boxMove: (id, path, dir) => ipcRenderer.invoke('cairn:box-move', id, path, dir),
  boxRename: (id, path, name) => ipcRenderer.invoke('cairn:box-rename', id, path, name),
  boxMenu: (id, point) => ipcRenderer.invoke('cairn:box-menu', id, point),
  boxRemove: (id) => ipcRenderer.invoke('cairn:box-remove', id),
  boxContentMenu: (items, point) => ipcRenderer.invoke('cairn:box-content-menu', items, point),
  widgetMenu: (id, point) => ipcRenderer.invoke('cairn:widget-menu', id, point),
  boxShow: (id) => ipcRenderer.invoke('cairn:box-show', id),
  pickAudio: () => ipcRenderer.invoke('cairn:widget-pick-audio'),
  widgetLyrics: (id) => ipcRenderer.invoke('cairn:widget-lyrics', id),
  openMusicApp: (key) => ipcRenderer.invoke('cairn:open-music-app', key),
  pathForFile: (file) => webUtils.getPathForFile(file),

  onPopupContent: (callback) => subscribe('cairn:popup-content', callback),
  popupMounted: () => ipcRenderer.send('cairn:popup-mounted'),
  popupShow: (id) => ipcRenderer.send('cairn:popup-show', id),
  popupBranch: (id, index) => ipcRenderer.send('cairn:popup-branch', id, index),
  popupPick: (id, key) => ipcRenderer.send('cairn:popup-pick', id, key),

  /* AI 管家 */
  openAi: (files) => ipcRenderer.send('cairn:open-ai', Array.isArray(files) ? files : []),
  aiState: () => ipcRenderer.invoke('cairn:ai-state'),
  aiPulse: () => ipcRenderer.invoke('cairn:ai-pulse'),
  aiResize: (width, height, manual = false) => ipcRenderer.send('cairn:ai-resize', { width, height, manual }),
  aiClassify: (paths) => ipcRenderer.invoke('cairn:ai-classify', paths),
  aiApproveLibrary: () => ipcRenderer.invoke('cairn:ai-approve-library'),
  aiLibraryTree: () => ipcRenderer.invoke('cairn:ai-library-tree'),
  aiOpenLibrary: () => ipcRenderer.invoke('cairn:ai-open-library'),
  aiRules: () => ipcRenderer.invoke('cairn:ai-rules-get'),
  aiDeleteRule: (id) => ipcRenderer.invoke('cairn:ai-rule-delete', id),
  aiAddRule: (payload) => ipcRenderer.invoke('cairn:ai-rule-add', payload),
  aiPickLibrary: () => ipcRenderer.invoke('cairn:ai-pick-library'),
  aiIndex: () => ipcRenderer.invoke('cairn:ai-index'),
  aiIndexScan: () => ipcRenderer.invoke('cairn:ai-index-scan'),
  aiWorkspace: (kind, args) => ipcRenderer.invoke('cairn:ai-workspace', kind, args),
  aiSource: (id) => ipcRenderer.invoke('cairn:ai-source', id),
  aiOpenFile: (target, reveal, identity) => ipcRenderer.invoke('cairn:ai-open-file', target, reveal, identity),
  aiSend: (text, files, scope) => ipcRenderer.invoke('cairn:ai-send', text, files, scope),
  aiCancel: () => ipcRenderer.invoke('cairn:ai-cancel'),
  aiApplyPlan: (selection) => ipcRenderer.invoke('cairn:ai-plan-apply', selection),
  aiCancelPlan: () => ipcRenderer.invoke('cairn:ai-plan-cancel'),
  aiUndo: (id) => ipcRenderer.invoke('cairn:ai-undo', id),
  aiClear: () => ipcRenderer.invoke('cairn:ai-clear'),
  aiDeleteSessions: () => ipcRenderer.invoke('cairn:ai-delete-sessions'),
  aiSessions: () => ipcRenderer.invoke('cairn:ai-sessions'),
  aiSessionLoad: (id) => ipcRenderer.invoke('cairn:ai-session-load', id),
  aiClose: () => ipcRenderer.invoke('cairn:ai-close'),
  aiConfig: () => ipcRenderer.invoke('cairn:ai-config-get'),
  aiSetConfig: (patch) => ipcRenderer.invoke('cairn:ai-config-set', patch),
  aiTest: () => ipcRenderer.invoke('cairn:ai-test'),
  aiOpenProviderHelp: (id, kind = 'key') => ipcRenderer.invoke('cairn:ai-provider-help', id, kind),
  commonFolders: (action, ids) => ipcRenderer.invoke('cairn:common-folders', action, ids),
  aiPickScope: () => ipcRenderer.invoke('cairn:ai-pick-scope'),
  aiPickRoot: () => ipcRenderer.invoke('cairn:ai-pick-root'),
  onAiEvent: (callback) => subscribe('cairn:ai-event', callback),
  onAiConfig: (callback) => subscribe('cairn:ai-config', callback),

  /* 系统 */
  autostart: () => ipcRenderer.invoke('cairn:autostart'),
  setAutostart: (on) => ipcRenderer.invoke('cairn:set-autostart', !!on),
  setDesktopMenu: (on) => ipcRenderer.invoke('cairn:set-desktop-menu', !!on),
  mediaState: () => ipcRenderer.invoke('cairn:media-state'),
  mediaLyrics: (id, trackKey) => ipcRenderer.invoke('cairn:media-lyrics', id, trackKey),
  alignLyrics: (id, trackKey, seconds) => ipcRenderer.invoke('cairn:align-lyrics', id, trackKey, seconds),
  mediaControl: (action, source, position, track) => ipcRenderer.invoke('cairn:media-control', action, source, position, track),
  quit: () => ipcRenderer.send('cairn:quit'),

  onStore: (callback) => subscribe('cairn:store', callback),
  onMedia: (callback) => subscribe('cairn:media', callback),
  onActivity: (callback) => subscribe('cairn:activity', callback),
  onNotice: (callback) => subscribe('cairn:notice', callback),
  onPet: (callback) => subscribe('cairn:pet', callback),
});

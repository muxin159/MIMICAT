import { BrowserWindow, ipcMain, Menu, screen } from 'electron';
import { layoutPopup } from './popup-layout.js';

export function createPopupMenu(loadSurface, webPreferences) {
  let win;
  let ready = false;
  let active;
  let nextId = 0;

  function finish(key = null, restoreFocus = false) {
    if (!active) return;
    const { owner, dismiss, resolve } = active;
    active = null;
    for (const event of ['hide', 'closed', 'move']) owner.removeListener(event, dismiss);
    if (win && !win.isDestroyed()) win.hide();
    if (restoreFocus && !owner.isDestroyed() && owner.isVisible() && owner.isFocusable()) owner.focus();
    resolve(key);
  }

  function send() {
    if (!active || !ready) return;
    const { id, items, layout } = active;
    win.setBounds(layout.bounds);
    win.setShape([layout.root]);
    win.webContents.send('cairn:popup-content', { id, items, layout });
  }

  function makeWindow() {
    win = new BrowserWindow({
      show: false, frame: false, transparent: true, hasShadow: false,
      resizable: false, skipTaskbar: true, alwaysOnTop: true,
      backgroundColor: '#00000000', webPreferences,
    });
    win.on('blur', () => finish());
    win.on('closed', () => {
      ready = false;
      win = null;
      finish();
    });
    win.webContents.on('render-process-gone', () => {
      if (!win.isDestroyed()) win.destroy();
    });
    loadSurface(win, { surface: 'popup-menu' }).catch(() => win?.destroy());
  }

  const fromMenu = (sender) => win && !win.isDestroyed() && sender === win.webContents;
  ipcMain.on('cairn:popup-mounted', ({ sender }) => {
    if (!fromMenu(sender)) return;
    ready = true;
    send();
  });
  ipcMain.on('cairn:popup-show', ({ sender }, id) => {
    if (fromMenu(sender) && active?.id === id) win.show();
  });
  ipcMain.on('cairn:popup-branch', ({ sender }, id, index) => {
    if (!fromMenu(sender) || active?.id !== id) return;
    const { root, children } = active.layout;
    const child = Number.isInteger(index) ? children[index] : null;
    win.setShape(child ? [root, child] : [root]);
  });
  ipcMain.on('cairn:popup-pick', ({ sender }, id, key) => {
    if (!fromMenu(sender) || active?.id !== id) return;
    if (key === null || active.items.flatMap((item) => item.children ?? [item])
      .some((item) => !item.disabled && !item.divider && item.key === key)) finish(key, true);
  });

  return (owner, items, at) => {
    const point = screen.getCursorScreenPoint();
    if (Number.isFinite(at?.x) && Number.isFinite(at?.y)) {
      const rect = owner.getContentBounds();
      point.x = rect.x + Math.round(at.x);
      point.y = rect.y + Math.round(at.y);
    }
    if (process.platform !== 'win32') {
      return new Promise((resolve) => {
        const template = (rows) => rows.map((item) => item.divider ? { type: 'separator' } : {
          label: item.label,
          enabled: !item.disabled,
          ...(item.children ? { submenu: template(item.children) } : {
            ...(typeof item.checked === 'boolean' ? { type: 'radio', checked: item.checked } : {}),
            click: () => resolve(item.key),
          }),
        });
        Menu.buildFromTemplate(template(items)).popup({ window: owner, ...point, callback: () => resolve(null) });
      });
    }

    finish();
    if (!win) makeWindow();
    return new Promise((resolve) => {
      const layout = layoutPopup(screen.getDisplayNearestPoint(point).workArea, point, items);
      const dismiss = () => finish();
      active = { id: ++nextId, owner, dismiss, items, layout, resolve };
      for (const event of ['hide', 'closed', 'move']) owner.once(event, dismiss);
      send();
    });
  };
}

/**
 * MIMICAT 桌面版 —— 只留猫猫。
 *
 * 一块覆盖工作区、透明、置顶、无边框的浮层:
 *   - 平时是一颗会卖萌的胶囊,点它撸一下,拖它换位置
 *   - 右键 / 托盘可以改花色、气泡频率、计数方式、开机自启、退出
 *
 * 不依赖 DSH,也没有面板。数据只有设置、打气计数和位置。
 */

import {
  app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, powerMonitor, protocol, screen, shell,
} from 'electron';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = process.env.CAIRN_SHOT_DIR ? path.resolve(process.env.CAIRN_SHOT_DIR) : '';
const TEST_MODE = process.env.CAIRN_TEST === '1';

app.setName('MIMICAT');
if (process.platform === 'win32') app.setAppUserModelId('MIMICAT');
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-transparent-visuals');

// 音乐格子用自定义协议读本地音频:file:// 在渲染层会被 URL 安全检查拦掉
protocol.registerSchemesAsPrivileged([
  { scheme: 'mimicat-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let win = null;
let deskWin = null;
let tray = null;
let quitting = false;
let activityTimer = null;
let deskWins = new Map();
let hotDeskById = new Map();
let interactiveDeskById = new Map();
let hotCat = null;
let interactiveCat = false;
let settings = { catTheme: 'orange', cheerRate: 'mid', petMode: 'today', desktopMenu: true };
let currentDisplay = null;
let initialCap = null;
let dragState = null;
let forceSeen = false;
let forceUntil = 0;
let pendingCmd = '';
let mediaProc = null;
let mediaState = null;

const DEFAULT_SETTINGS = {
  catTheme: 'orange', cheerRate: 'mid', petMode: 'today', desktopMenu: true, mediaWatch: false,
  boxIconSize: 'lg', boxSortKey: 'name', boxW: 420, boxH: 320, boxThumbs: true,
};

const LAUNCH_MAP = {
  '--new-box': 'new-box',
  '--new-calendar': 'new-calendar',
  '--new-note': 'new-note',
  '--new-music': 'new-music',
  '--settings': 'settings',
};

function launchCmd(argv) {
  for (const arg of argv || []) if (LAUNCH_MAP[arg]) return LAUNCH_MAP[arg];
  return '';
}
pendingCmd = launchCmd(process.argv);

const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/* ------------------------------------------------------------------ 存储 */

if (SHOT_DIR || TEST_MODE) {
  // 截图 / 测试模式用一次性 profile,不碰用户真实数据。
  const profile = path.join(os.tmpdir(), TEST_MODE ? 'cairn-test-profile' : 'cairn-shot-profile');
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
  try { fs.mkdirSync(profile, { recursive: true }); } catch { /* 忽略 */ }
  app.setPath('userData', profile);
}

function storeFile() {
  return path.join(app.getPath('userData'), 'mimicat.json');
}

/** 旧版叫 Cairn:第一次用 MIMICAT 时,把原来的设置 / 计数 / 位置搬过来。 */
function migrateLegacyProfile() {
  if (SHOT_DIR || TEST_MODE) return;
  try {
    const target = storeFile();
    if (fs.existsSync(target)) return;
    const legacy = path.join(app.getPath('appData'), 'Cairn', 'cairn.json');
    if (!fs.existsSync(legacy)) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(legacy, target);
  } catch { /* 忽略 */ }
}

function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const merged = { ...DEFAULT_SETTINGS };
  if (s.settings && typeof s.settings === 'object') Object.assign(merged, s.settings);
  if (!['orange', 'calico'].includes(merged.catTheme)) merged.catTheme = 'orange';
  if (!['high', 'mid', 'low'].includes(merged.cheerRate)) merged.cheerRate = 'mid';
  if (!['today', 'total'].includes(merged.petMode)) merged.petMode = 'today';

  const petsRaw = s.pets && typeof s.pets === 'object' ? s.pets : {};
  const today = dayKey();
  const pets = {
    total: Number(petsRaw.total) || 0,
    day: typeof petsRaw.day === 'string' ? petsRaw.day : today,
    today: typeof petsRaw.day === 'string' && petsRaw.day === today ? (Number(petsRaw.today) || 0) : 0,
  };

  const w = s.window && typeof s.window === 'object' ? s.window : null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const cap = w?.cap ? { x: num(w.cap.x), y: num(w.cap.y) } : null;

  const widgets = Array.isArray(s.widgets) ? s.widgets
    .filter((w) => w && typeof w === 'object' && w.id && ['calendar', 'note', 'music'].includes(w.type))
    .map((w) => ({
      id: String(w.id).replace(/[^a-zA-Z0-9_-]/g, ''),
      type: w.type,
      name: String(w.name || ''),
      x: Math.max(0, Number(w.x) || 0),
      y: Math.max(0, Number(w.y) || 0),
      w: Math.max(200, Math.min(Number(w.w) || 300, 2000)),
      h: Math.max(120, Math.min(Number(w.h) || 260, 2000)),
      locked: Boolean(w.locked),
      collapsed: Boolean(w.collapsed),
      data: w.data && typeof w.data === 'object' ? w.data : {},
    })) : [];

  const boxes = Array.isArray(s.boxes) ? s.boxes
    .filter((b) => b && typeof b === 'object' && b.id)
    .map((b) => ({
      id: String(b.id).replace(/[^a-zA-Z0-9_-]/g, ''),
      name: String(b.name || '收纳格'),
      x: Math.max(0, Number(b.x) || 0),
      y: Math.max(0, Number(b.y) || 0),
      w: Math.max(240, Math.min(Number(b.w) || 340, 3000)),
      h: Math.max(180, Math.min(Number(b.h) || 260, 3000)),
      locked: Boolean(b.locked),
      collapsed: Boolean(b.collapsed),
      iconSize: ['sm', 'md', 'lg', 'xl'].includes(b.iconSize) ? b.iconSize : 'xl',
      positions: b.positions && typeof b.positions === 'object' ? b.positions : {},
      sortKey: ['name', 'kind', 'time', 'custom'].includes(b.sortKey)
        ? b.sortKey
        : b.sort === 'name' ? 'name' : b.sort === 'date' ? 'time' : 'custom',
    })) : [];

  return {
    version: 3,
    settings: merged,
    pets,
    window: cap && cap.x !== null && cap.y !== null ? { cap } : null,
    boxes,
    widgets,
  };
}

function defaultState(extra = {}) {
  return normalizeState({
    version: 3,
    settings: { ...DEFAULT_SETTINGS },
    pets: {},
    window: null,
    boxes: [],
    widgets: [],
    ...extra,
  });
}

function demoState() {
  return defaultState({
    pets: { total: 128, day: dayKey(), today: 37 },
    window: null,
    boxes: [
      { id: 'demo-box', name: '桌面收纳', x: 20, y: 90, w: 400, h: 400, locked: false, collapsed: false, iconSize: 'lg', positions: {}, sortKey: 'name' },
    ],
    widgets: [
      { id: 'demo-cal', type: 'calendar', name: '日历', x: 450, y: 90, w: 300, h: 300, locked: false, collapsed: false, data: {} },
      {
        id: 'demo-note',
        type: 'note',
        name: '便签',
        x: 770,
        y: 90,
        w: 300,
        h: 260,
        locked: false,
        collapsed: false,
        data: { text: '今天要做的:\n• 收一下桌面\n• 给猫猫换个鱼干\n• 别加班' },
      },
      {
        id: 'demo-music',
        type: 'music',
        name: '音乐',
        x: 450,
        y: 410,
        w: 340,
        h: 240,
        locked: false,
        collapsed: false,
        data: { volume: 0.7 },
      },
    ],
  });
}

function readStore() {
  const file = storeFile();
  try {
    return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    if (SHOT_DIR || TEST_MODE) return demoState();
    if (error?.code !== 'ENOENT') {
      try { fs.copyFileSync(file, `${file}.broken-${Date.now()}`); } catch { /* 忽略 */ }
    }
    const fresh = defaultState();
    writeStore(fresh);
    return fresh;
  }
}

function writeStore(data) {
  const next = normalizeState(data);
  const file = storeFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* 忽略 */ }
  return next;
}

/* ------------------------------------------------------------------ 桌面收纳格 */

const boxesRoot = () => path.join(app.getPath('userData'), 'boxes');
const boxDir = (id) => path.join(boxesRoot(), String(id).replace(/[^a-zA-Z0-9_-]/g, ''));

function uniqPath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let target = path.join(dir, name);
  let i = 2;
  while (fs.existsSync(target)) {
    target = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  }
  return target;
}

/** 把文件真正搬进目标文件夹;跨盘时退回复制 + 删除。 */
function moveInto(src, dir) {
  const target = uniqPath(dir, path.basename(src));
  try {
    fs.renameSync(src, target);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    fs.cpSync(src, target, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
  return target;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.svg', '.avif', '.heic']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.wmv', '.m4v']);

async function boxFiles(id) {
  const dir = boxDir(id);
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries.slice(0, 150)) {
    const p = path.join(dir, entry.name);
    let icon = '';
    let thumb = '';
    const ext = path.extname(entry.name).toLowerCase();
    if (!entry.isDirectory() && (IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext))) {
      try {
        if (process.platform === 'linux') {
          // Linux 没有 createThumbnailFromPath,直接用图片解码再缩小
          const image = nativeImage.createFromPath(p);
          if (!image.isEmpty()) thumb = image.resize({ width: 256, quality: 'best' }).toDataURL();
        } else {
          const image = await nativeImage.createThumbnailFromPath(p, { width: 256, height: 256 });
          if (!image.isEmpty()) thumb = image.toDataURL();
        }
      } catch { /* 没有缩略图就退回图标 */ }
    }
    try {
      const image = await app.getFileIcon(p, { size: 'normal' });
      icon = image.toDataURL();
    } catch { /* 没有图标就算了 */ }
    let size = 0;
    let mtime = 0;
    try {
      const stat = fs.statSync(p);
      size = stat.size;
      mtime = stat.mtimeMs;
    } catch { /* 忽略 */ }
    out.push({ name: entry.name, path: p, dir: entry.isDirectory(), icon, thumb, size, mtime });
  }
  return out;
}

/** 图标从 asar 里读成 buffer 再交给 nativeImage,避免打包后路径读不到。 */
function loadIcon(rel) {
  try {
    return nativeImage.createFromBuffer(fs.readFileSync(path.join(ROOT, rel)));
  } catch {
    return nativeImage.createEmpty();
  }
}

/* ------------------------------------------------------------------ 音乐格子 */

const MEDIA_TYPES = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/ogg',
  '.weba': 'audio/webm',
};

/** 渲染层用 mimicat-media://local/<encodeURIComponent(path)> 访问本地音频。 */
function mediaResponse(request) {
  try {
    const url = new URL(request.url);
    let file = decodeURIComponent(url.pathname);
    if (file.startsWith('/')) file = file.slice(1);
    const stat = fs.statSync(file);
    const size = stat.size;
    const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = request.headers.get('range');
    const match = range ? /bytes=(\d+)-(\d*)/.exec(range) : null;
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (start >= size || end < start) return new Response('', { status: 416 });
      return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
        status: 206,
        headers: {
          'Content-Type': type,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Content-Length': String(end - start + 1),
        },
      });
    }
    return new Response(Readable.toWeb(fs.createReadStream(file)), {
      status: 200,
      headers: {
        'Content-Type': type,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(size),
      },
    });
  } catch {
    return new Response('', { status: 404 });
  }
}

/* ------------------------------------------------------------------ 窗口 */

function displayArea(display) {
  const area = display.workArea;
  return { x: area.x, y: area.y, width: area.width, height: area.height };
}

/** 整个虚拟桌面(所有屏幕的并集):窗口铺满所有屏,猫猫和收纳格才能跨屏摆放。 */
function virtualArea() {
  const displays = screen.getAllDisplays();
  if (!displays.length) return { x: 0, y: 0, width: 1280, height: 720 };
  const left = Math.min(...displays.map((d) => d.workArea.x));
  const top = Math.min(...displays.map((d) => d.workArea.y));
  const right = Math.max(...displays.map((d) => d.workArea.x + d.workArea.width));
  const bottom = Math.max(...displays.map((d) => d.workArea.y + d.workArea.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function currentArea() {
  return SHOT_DIR ? displayArea(screen.getPrimaryDisplay()) : virtualArea();
}

/** 猫猫所在那块屏的 workArea 和 display 对象。 */
function catArea() {
  if (SHOT_DIR) {
    const display = screen.getPrimaryDisplay();
    return { display, area: displayArea(display) };
  }
  const point = initialCap && Number.isFinite(Number(initialCap.x))
    ? { x: Number(initialCap.x), y: Number(initialCap.y) }
    : screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  return { display, area: displayArea(display) };
}

function createWindow() {
  const { display, area } = catArea();
  currentDisplay = display;

  win = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: process.platform === 'linux',
    show: false,
    alwaysOnTop: true,
    icon: loadIcon('assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      devTools: process.env.CAIRN_DEVTOOLS === '1',
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: false });
  try {
    win.setResizable(true);
    win.setMaximumSize(area.width, area.height);
    win.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
  } catch { /* 忽略 */ }
  win.loadFile(path.join(ROOT, 'app', 'index.html'), {
    query: {
      surface: 'cat',
      ...(SHOT_DIR ? { shot: '1' } : {}),
      ...(TEST_MODE ? { test: '1' } : {}),
    },
  });

  win.once('ready-to-show', () => {
    win.showInactive();
  });

  win.on('closed', () => { win = null; });

  win.webContents.on('did-finish-load', () => {
    // 猫窗口的窗口级 scale 跟随创建时那块屏;窗口搬到另一块 DPI 不同的屏时,
    // 内容视口会整体缩放(例:1440 宽的副屏只剩 960 CSS)。按两块屏的
    // scaleFactor 比值补一次 zoom,让 CSS 视口重新等于 workArea。

    if (SHOT_DIR) void runShots();
    if (pendingCmd) {
      const cmd = pendingCmd;
      pendingCmd = '';
      setTimeout(() => {
        sendCmd(cmd);
        try { win?.showInactive(); } catch { /* 忽略 */ }
      }, 1300);
    }
  });

  createDeskWindows();
}

/** 每块屏一个桌面层窗口:混合 DPI 下各自用本屏 workArea,坐标才不会错位。 */
function createDeskWindows() {
  for (const w of deskWins.values()) {
    try { w.close(); } catch { /* 忽略 */ }
  }
  deskWins.clear();
  hotDeskById.clear();
  interactiveDeskById.clear();
  const displays = SHOT_DIR ? [screen.getPrimaryDisplay()] : screen.getAllDisplays();
  for (const display of displays) createDeskWindow(display);
  deskWin = deskWins.get(String(screen.getPrimaryDisplay().id)) || deskWins.values().next().value || null;
}

/** 桌面层窗口:收纳格/小组件放在这一层(置底),普通窗口会盖住它。 */
function createDeskWindow(display) {
  const area = displayArea(display);
  const displayId = String(display.id);
  const w = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    show: false,
    alwaysOnTop: false,
    ...(process.platform === 'linux' ? { type: 'desktop' } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      devTools: process.env.CAIRN_DEVTOOLS === '1',
    },
  });

  deskWins.set(displayId, w);
  w.setIgnoreMouseEvents(true, { forward: false });
  try {
    w.setResizable(true);
    w.setMaximumSize(area.width, area.height);
    w.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
  } catch { /* 忽略 */ }
  w.loadFile(path.join(ROOT, 'app', 'index.html'), {
    query: {
      surface: 'desk',
      display: displayId,
      ...(SHOT_DIR ? { shot: '1' } : {}),
      ...(TEST_MODE ? { test: '1' } : {}),
    },
  });

  w.once('ready-to-show', () => {
    w.showInactive();
    setTimeout(() => deskToBottom(w), 350);
    setTimeout(() => deskToBottom(w), 1500);
  });

  w.on('closed', () => {
    deskWins.delete(displayId);
    hotDeskById.delete(displayId);
    interactiveDeskById.delete(displayId);
  });
}

/** Windows:把桌面层窗口压到 Z 序最底,普通窗口才会盖在格子上面。 */
function deskToBottom(target) {
  // 桌面图标(Progman/WorkerW)也在 Z 序里,HWND_BOTTOM 会把格子压到图标下面,
  // 物理点击会被桌面接管;先不置底,保证格子可点可拖。
  return;
  const w = target || deskWin;
  if (process.platform !== 'win32' || !w || w.isDestroyed()) return;
  try {
    const hwnd = w.getNativeWindowHandle().readBigUInt64LE(0).toString();
    const script = `$h=[IntPtr]${hwnd}; Add-Type -Name W -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);' -ErrorAction SilentlyContinue; [N.W]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0003) | Out-Null`;
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore' });
  } catch { /* 忽略 */ }
}

function sendCmd(cmd) {
  try { win?.webContents.send('cairn:cmd', cmd); } catch { /* 忽略 */ }
}

/* ------------------------------------------------------------------ 菜单 */

function linuxAutostartFile() {
  return path.join(app.getPath('home'), '.config', 'autostart', 'mimicat.desktop');
}

function autoStartState() {
  if (process.platform === 'linux') {
    try { return fs.existsSync(linuxAutostartFile()); } catch { return false; }
  }
  try {
    // 旧版写过的启动项带 --autostart,先认它;再认不带参数的当前项。
    if (app.getLoginItemSettings({ path: process.execPath, args: ['--autostart'] }).openAtLogin) return true;
    return app.getLoginItemSettings().openAtLogin;
  } catch { return false; }
}

function setAutoStart(on) {
  if (!app.isPackaged) return autoStartState();
  if (process.platform === 'linux') {
    try {
      const file = linuxAutostartFile();
      if (on) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, [
          '[Desktop Entry]',
          'Type=Application',
          'Version=1.0',
          'Name=MIMICAT',
          'Comment=猫猫 + 磨砂面板',
          `Exec="${process.execPath}"`,
          'Terminal=false',
          'X-GNOME-Autostart-enabled=true',
          '',
        ].join('\n'), 'utf8');
      } else if (fs.existsSync(file)) {
        fs.rmSync(file);
      }
    } catch { /* 忽略 */ }
    return autoStartState();
  }
  try {
    // 不传 args:这样 getLoginItemSettings() 用默认参数就能读回同一个启动项。
    app.setLoginItemSettings({
      openAtLogin: !!on,
      path: process.execPath,
    });
    if (!on) {
      // 把旧版带 --autostart 的那条也清掉
      app.setLoginItemSettings({
        openAtLogin: false,
        path: process.execPath,
        args: ['--autostart'],
      });
    }
  } catch { /* 忽略 */ }
  return autoStartState();
}

function toggleVisible() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) win.hide();
  else win.showInactive();
}

function trayTemplate() {
  return [
    { label: '显示 / 隐藏猫猫', click: () => toggleVisible() },
    { label: '新建收纳格', click: () => sendCmd('new-box') },
    {
      label: '新建小组件',
      submenu: [
        { label: '日历', click: () => sendCmd('new-calendar') },
        { label: '便签', click: () => sendCmd('new-note') },
        { label: '音乐', click: () => sendCmd('new-music') },
      ],
    },
    { label: '设置…', click: () => sendCmd('settings') },
    { type: 'separator' },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: autoStartState(),
      enabled: app.isPackaged,
      click: (item) => { setAutoStart(item.checked); refreshTrayMenu(); },
    },
    { type: 'separator' },
    { label: '退出 MIMICAT', click: () => quitApp() },
  ];
}

function refreshTrayMenu() {
  try { tray?.setContextMenu(Menu.buildFromTemplate(trayTemplate())); } catch { /* 忽略 */ }
}

function createTray() {
  const icon = loadIcon('assets/tray.png');
  if (TEST_MODE) {
    try {
      fs.writeFileSync(path.join(os.tmpdir(), 'cairn-tray.json'), JSON.stringify({ ok: !icon.isEmpty() }));
    } catch { /* 忽略 */ }
  }
  if (icon.isEmpty()) return;
  try {
    tray = new Tray(icon);
    tray.setToolTip('MIMICAT');
    tray.setContextMenu(Menu.buildFromTemplate(trayTemplate()));
    tray.on('click', () => toggleVisible());
  } catch {
    // 某些 Linux 桌面没有托盘支持;猫猫右键菜单仍可用
    tray = null;
  }
}

/* ------------------------------------------------------------------ 桌面右键菜单 */

const DESKTOP_ROOTS = ['DesktopBackground', 'Directory\\Background'];
const DESKTOP_VERBS = [
  ['new-box', '新建收纳格', '--new-box'],
  ['new-calendar', '新建日历', '--new-calendar'],
  ['new-note', '新建便签', '--new-note'],
  ['new-music', '新建音乐', '--new-music'],
  ['settings', '设置…', '--settings'],
];

function regAdd(key, value, data) {
  try {
    execFileSync('reg.exe', ['add', key, '/v', value, '/d', data, '/f'], { windowsHide: true, stdio: 'ignore' });
  } catch { /* 忽略 */ }
}

function regAddDefault(key, data) {
  try {
    execFileSync('reg.exe', ['add', key, '/ve', '/d', data, '/f'], { windowsHide: true, stdio: 'ignore' });
  } catch { /* 忽略 */ }
}

/**
 * 把「新建收纳格 / 小组件 / 设置」挂进桌面和文件夹背景的右键菜单。
 * 用 HKCU 的静态动词,不需要管理员权限,也不需要 COM 扩展。
 */
function installDesktopMenu() {
  if (process.platform !== 'win32' || !app.isPackaged || SHOT_DIR || TEST_MODE) return;
  const exe = process.execPath;
  try {
    for (const root of DESKTOP_ROOTS) {
      const base = `HKCU\\Software\\Classes\\${root}\\Shell\\MIMICAT`;
      regAddDefault(base, 'MIMICAT 桌面格子');
      regAdd(base, 'Icon', exe);
      regAdd(base, 'SubCommands', '');
      for (const [key, label, arg] of DESKTOP_VERBS) {
        regAddDefault(`${base}\\Shell\\${key}`, label);
        regAddDefault(`${base}\\Shell\\${key}\\command`, `"${exe}" ${arg}`);
      }
    }
  } catch { /* 忽略 */ }
}

function removeDesktopMenu() {
  if (process.platform !== 'win32') return;
  for (const root of DESKTOP_ROOTS) {
    try {
      execFileSync('reg.exe', ['delete', `HKCU\\Software\\Classes\\${root}\\Shell\\MIMICAT`, '/f'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* 忽略 */ }
  }
}

/* ------------------------------------------------------------------ 系统正在播放的音乐 */

function stopMediaWatcher() {
  try { mediaProc?.kill(); } catch { /* 忽略 */ }
  mediaProc = null;
  mediaState = null;
  broadcastMedia();
}

function broadcastMedia() {
  for (const w of [win, ...deskWins.values()]) {
    try { w?.webContents.send('cairn:media', mediaState); } catch { /* 忽略 */ }
  }
}

/** 打包后脚本在 app.asar 里,外部 powershell 读不到,先复制到 userData。 */
function mediaScriptPath(name) {
  const dir = path.join(app.getPath('userData'), 'media');
  const target = path.join(dir, name);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const src = path.join(ROOT, 'assets', name);
    const stat = fs.statSync(src);
    let current = null;
    try { current = fs.statSync(target); } catch { /* 不存在 */ }
    if (!current || current.size !== stat.size || current.mtimeMs < stat.mtimeMs) {
      fs.copyFileSync(src, target);
    }
  } catch { /* 忽略 */ }
  return target;
}

function startMediaWatcher() {
  // 测试/截图不启动系统媒体轮询:避免 PowerShell 占用和测试抖动
  if (TEST_MODE || SHOT_DIR) return;
  if (!settings.mediaWatch) return;
  if (process.platform === 'win32') {
    const script = mediaScriptPath('media-win.ps1');
    const boot = () => {
      try {
        mediaProc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        let buf = '';
        mediaProc.stdout.setEncoding('utf8');
        mediaProc.stdout.on('data', (chunk) => {
          buf += chunk;
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line) continue;
            try {
              const next = JSON.parse(line);
              mediaState = next && next.title ? next : null;
              broadcastMedia();
            } catch { /* 忽略 */ }
          }
        });
        mediaProc.on('exit', () => { mediaProc = null; setTimeout(boot, 5000); });
        mediaProc.on('error', () => { mediaProc = null; });
      } catch { /* 忽略 */ }
    };
    boot();
    return;
  }
  if (process.platform === 'linux') {
    const has = spawnSync('playerctl', ['--version'], { windowsHide: true, timeout: 2000 });
    if (has.status !== 0) return;
    setInterval(() => {
      try {
        const r = spawnSync('playerctl', [
          'metadata', '--format',
          '{{playerName}}\t{{title}}\t{{artist}}\t{{status}}\t{{position}}\t{{mpris:length}}',
        ], { windowsHide: true, timeout: 2500, encoding: 'utf8' });
        if (r.status !== 0) {
          if (mediaState) { mediaState = null; broadcastMedia(); }
          return;
        }
        const [app, title, artist, status, pos, len] = String(r.stdout || '').trim().split('\t');
        if (!title) {
          if (mediaState) { mediaState = null; broadcastMedia(); }
          return;
        }
        mediaState = {
          app,
          title,
          artist,
          status,
          position: (Number(pos) || 0) / 1e6,
          duration: (Number(len) || 0) / 1e6,
          canPrev: true,
          canNext: true,
        };
        broadcastMedia();
      } catch { /* 忽略 */ }
    }, 2500);
  }
}

function controlMedia(action) {
  const act = ['next', 'prev', 'toggle'].includes(action) ? action : 'toggle';
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', mediaScriptPath('media-control.ps1'), '-Action', act,
    ], { windowsHide: true, timeout: 8000, encoding: 'utf8' });
    return r.status === 0 && String(r.stdout || '').includes('ok');
  }
  if (process.platform === 'linux') {
    const cmd = act === 'next' ? 'next' : act === 'prev' ? 'previous' : 'play-pause';
    const r = spawnSync('playerctl', [cmd], { windowsHide: true, timeout: 3000 });
    return r.status === 0;
  }
  return false;
}

function quitApp() {
  quitting = true;
  if (activityTimer) clearInterval(activityTimer);
  try { win?.destroy(); } catch { /* 忽略 */ }
  app.quit();
}

/* ------------------------------------------------------------------ 指针命中 */

/**
 * 整块浮层平时是"穿透"的,只有光标落在猫猫上才接管鼠标。
 * 透明窗口收不到可靠的 mousemove,所以改成主进程每 30ms 读一次系统光标。
 */
function startPointerWatcher() {
  setInterval(() => {
    const point = screen.getCursorScreenPoint();

    // 猫窗口:整个浮层置顶,只在猫/菜单区域接管鼠标
    if (win && !win.isDestroyed() && win.isVisible()) {
      const force = Boolean(hotCat?.force) || Boolean(dragState);
      let hot = force;
      if (!force && hotCat) {
        const b = win.getContentBounds();
        const x = point.x - b.x;
        const y = point.y - b.y;
        const inside = (rect, pad) => Boolean(rect)
          && x >= rect.left - pad && x <= rect.left + rect.width + pad
          && y >= rect.top - pad && y <= rect.top + rect.height + pad;
        hot = inside(hotCat.cap, 18) || inside(hotCat.menu, 6);
      }
      if (hot !== interactiveCat) {
        interactiveCat = hot;
        win.setIgnoreMouseEvents(!hot, { forward: false });
      }
    }

    // 桌面层窗口:每块屏一个,各自只在本屏格子上接管鼠标
    for (const [displayId, dw] of deskWins) {
      if (!dw || dw.isDestroyed() || !dw.isVisible()) continue;
      const payload = hotDeskById.get(displayId);
      const force = Boolean(payload?.force);
      let hot = force;
      if (!force && payload) {
        const b = dw.getContentBounds();
        const x = point.x - b.x;
        const y = point.y - b.y;
        const inside = (rect, pad) => Boolean(rect)
          && x >= rect.left - pad && x <= rect.left + rect.width + pad
          && y >= rect.top - pad && y <= rect.top + rect.height + pad;
        hot = (Array.isArray(payload.boxes) ? payload.boxes : []).some((r) => inside(r, 4));
      }
      if (hot !== interactiveDeskById.get(displayId)) {
        interactiveDeskById.set(displayId, hot);
        dw.setIgnoreMouseEvents(!hot, { forward: false });
      }
    }
  }, 30);
}

/* ------------------------------------------------------------------ 跨屏拖动 */

/**
 * 拖动交给主进程:光标每 16ms 读一次,猫猫屏幕位置 = 光标 - 抓取偏移。
 * 光标进入另一块屏时,把整个浮层窗口搬过去,渲染层再用新的屏幕原点重画。
 * 这样两块屏缩放不同也不会算错坐标。
 */
function startDragWatcher() {
  setInterval(() => {
    if (!dragState || !win || win.isDestroyed()) return;
    const point = screen.getCursorScreenPoint();
    if (!dragState.moved) {
      // 还没真的移动:先别动猫猫,否则一次"点一下"也会被当成拖动。
      if (Math.hypot(point.x - dragState.start.x, point.y - dragState.start.y) <= 3) return;
      dragState.moved = true;
    }

    // 猫猫所在屏变了:窗口搬到那块屏,渲染层换成本屏原点重画。
    const display = screen.getDisplayNearestPoint(point);
    const area = displayArea(display);
    if (!currentDisplay || currentDisplay.id !== display.id) {
      currentDisplay = display;
      try {
        win.setMaximumSize(area.width, area.height);
        win.setBounds(area);
      } catch { /* 忽略 */ }
      try { win.webContents.send('cairn:view', area); } catch { /* 忽略 */ }
    }
    const cap = { x: point.x - dragState.grab.x, y: point.y - dragState.grab.y };
    dragState.cap = cap;
    try {
      win.webContents.send('cairn:cap', { x: cap.x, y: cap.y, view: area });
    } catch { /* 忽略 */ }
  }, 16);
}

/* ------------------------------------------------------------------ 活动采样 */

/**
 * 不用键盘钩子:只读系统的"空闲秒数"。
 * 每 500ms 采样一次,如果还是 0,说明这半秒里有人动过手 —— 就发一次 pulse。
 * 打气气泡、情绪都建立在这个 pulse 上。
 */
function startActivitySampler() {
  let last = 0;
  activityTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return;
    let idle = 0;
    try { idle = powerMonitor.getSystemIdleTime(); } catch { return; }
    if (idle !== 0) return;
    const now = Date.now();
    if (now - last < 700) return;
    last = now;
    try { win.webContents.send('cairn:activity'); } catch { /* 忽略 */ }
  }, 500);
}

/* ------------------------------------------------------------------ IPC */

function registerIpc() {
  ipcMain.handle('cairn:load', () => readStore());
  ipcMain.handle('cairn:save', (_e, data) => {
    const next = writeStore(data);
    for (const w of [win, ...deskWins.values()]) {
      try { w?.webContents.send('cairn:store', next); } catch { /* 忽略 */ }
    }
    return next;
  });
  ipcMain.handle('cairn:info', () => ({
    packaged: app.isPackaged,
    version: app.getVersion(),
    autoStart: autoStartState(),
  }));

  ipcMain.on('cairn:settings', (_e, next) => {
    if (next && typeof next === 'object') {
      settings = { ...settings, ...next };
      refreshTrayMenu();
    }
  });

  ipcMain.on('cairn:hot', (_e, payload) => {
    if (!payload) return;
    if (payload.surface === 'desk') hotDeskById.set(String(payload.displayId || ''), payload);
    else hotCat = payload;
  });

  ipcMain.handle('cairn:display', (event) => {
    try {
      const w = BrowserWindow.fromWebContents(event.sender);
      if (w && !w.isDestroyed()) {
        const b = w.getContentBounds();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      }
    } catch { /* 忽略 */ }
    return currentArea();
  });

  ipcMain.handle('cairn:debug-hot', () => ({
    hotCat,
    interactiveCat,
    hotDesk: Object.fromEntries(hotDeskById),
    interactiveDesk: Object.fromEntries(interactiveDeskById),
    cursor: screen.getCursorScreenPoint(),
    windows: [...deskWins].map(([id, w]) => ({ id, bounds: w.getBounds() })),
    catBounds: win && !win.isDestroyed() ? win.getBounds() : null,
  }));

  ipcMain.on('cairn:drag-start', (_e, payload) => {
    const point = screen.getCursorScreenPoint();
    const cap = payload?.cap;
    if (TEST_MODE) {
      try { fs.appendFileSync(path.join(os.tmpdir(), 'cairn-notes.log'), `${Date.now()} main:drag-start cap=${JSON.stringify(cap)} cursor=${point.x},${point.y}\n`); } catch { /* 忽略 */ }
    }
    if (!cap || !Number.isFinite(Number(cap.x)) || !Number.isFinite(Number(cap.y))) return;
    dragState = {
      grab: { x: point.x - Number(cap.x), y: point.y - Number(cap.y) },
      start: point,
      moved: false,
    };
  });

  ipcMain.on('cairn:drag-end', () => {
    if (!dragState) return;
    if (TEST_MODE) {
      try { fs.appendFileSync(path.join(os.tmpdir(), 'cairn-notes.log'), `${Date.now()} main:drag-end moved=${dragState.moved}\n`); } catch { /* 忽略 */ }
    }
    const moved = dragState.moved;
    dragState = null;
    if (!moved) sendCmd('pet');
    else sendCmd('drag-end');
  });

  ipcMain.handle('cairn:autostart', () => autoStartState());
  ipcMain.handle('cairn:set-autostart', (_e, on) => {
    const next = setAutoStart(on);
    refreshTrayMenu();
    return next;
  });

  // Windows 上窗口平时不可聚焦,改名/写便签时临时允许键盘输入
  ipcMain.handle('cairn:typing', (event, on) => {
    if (process.platform === 'linux') return true;
    try {
      const w = BrowserWindow.fromWebContents(event.sender);
      if (!w || w.isDestroyed()) return true;
      w.setFocusable(!!on);
      if (on) w.focus();
      else w.blur();
    } catch { /* 忽略 */ }
    return true;
  });

  /* 桌面收纳格 */
  ipcMain.handle('cairn:box-create', (_e, id) => {
    try { fs.mkdirSync(boxDir(id), { recursive: true }); return true; } catch { return false; }
  });

  ipcMain.handle('cairn:box-files', (_e, id) => boxFiles(id));

  ipcMain.handle('cairn:box-add', async (_e, id, paths) => {
    const dir = boxDir(id);
    const errors = [];
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 忽略 */ }
    for (const p of Array.isArray(paths) ? paths : []) {
      try {
        if (!p || !fs.existsSync(p)) { errors.push(`${path.basename(String(p))}: 不存在`); continue; }
        if (path.resolve(p) === path.resolve(dir)) continue;
        moveInto(p, dir);
      } catch (error) { errors.push(`${path.basename(String(p))}: ${error?.message ?? error}`); }
    }
    return { files: await boxFiles(id), errors };
  });

  ipcMain.handle('cairn:box-open', (_e, p) => shell.openPath(String(p ?? '')));
  ipcMain.handle('cairn:box-reveal', (_e, id) => shell.openPath(boxDir(id)));

  ipcMain.handle('cairn:box-restore', async (_e, id, p) => {
    try {
      moveInto(String(p), app.getPath('desktop'));
      return { ok: true, files: await boxFiles(id) };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error), files: await boxFiles(id) };
    }
  });

  ipcMain.handle('cairn:box-trash', async (_e, p) => {
    try { await shell.trashItem(String(p)); } catch { /* 忽略 */ }
    return true;
  });

  ipcMain.handle('cairn:box-file-menu', async (_e, id, p) => {
    const filePath = String(p ?? '');
    if (!filePath || !fs.existsSync(filePath) || !fs.existsSync(boxDir(id))) return 'missing';
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => { if (!done) { done = true; resolve(value); } };
      const menu = Menu.buildFromTemplate([
        { label: '打开', click: () => { shell.openPath(filePath); finish('open'); } },
        { label: '在文件夹中显示', click: () => { shell.showItemInFolder(filePath); finish('reveal'); } },
        { type: 'separator' },
        {
          label: '放回桌面',
          click: () => {
            try { moveInto(filePath, app.getPath('desktop')); } catch { /* 忽略 */ }
            finish('restored');
          },
        },
        {
          label: '删除(回收站)',
          click: async () => {
            try { await shell.trashItem(filePath); } catch { /* 忽略 */ }
            finish('trashed');
          },
        },
      ]);
      menu.popup({ window: win, callback: () => finish('dismissed') });
    });
  });

  ipcMain.handle('cairn:box-drag-out', async (_e, p) => {
    try {
      const filePath = String(p ?? '');
      if (!fs.existsSync(filePath)) return false;
      const icon = await app.getFileIcon(filePath, { size: 'normal' });
      win.webContents.startDrag({ file: filePath, icon });
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('cairn:box-move', async (_e, fromId, toId, p) => {
    try {
      const filePath = String(p ?? '');
      const fromDir = path.resolve(boxDir(fromId));
      if (path.dirname(path.resolve(filePath)) !== fromDir) return { ok: false, error: 'not-in-source' };
      moveInto(filePath, boxDir(toId));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  });

  ipcMain.handle('cairn:box-rename', async (_e, p, name) => {
    try {
      const src = path.resolve(String(p ?? ''));
      const dir = path.dirname(src);
      if (!dir.startsWith(path.resolve(boxesRoot()) + path.sep)) return { ok: false, error: 'not-in-box' };
      let base = String(name ?? '').replace(/[\\/:*?"<>|]/g, '').trim();
      if (!base) return { ok: false, error: 'empty' };
      const oldExt = path.extname(src);
      if (oldExt && path.extname(base) === '') base += oldExt;
      const target = path.join(dir, base);
      if (path.resolve(target) === src) return { ok: true, path: src };
      if (fs.existsSync(target)) return { ok: false, error: 'exists' };
      fs.renameSync(src, target);
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  });

  ipcMain.handle('cairn:box-show', (_e, p) => {
    try { shell.showItemInFolder(String(p ?? '')); return true; } catch { return false; }
  });

  ipcMain.handle('cairn:widget-pick-audio', async () => {
    try {
      const result = await dialog.showOpenDialog(win, {
        title: '选一首歌',
        properties: ['openFile'],
        filters: [{ name: '音频', extensions: ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus'] }],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const file = result.filePaths[0];
      return { path: file, name: path.basename(file) };
    } catch {
      return null;
    }
  });

  ipcMain.handle('cairn:box-menu', async (_e, id) => new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    const menu = Menu.buildFromTemplate([
      { label: '重命名', click: () => finish('rename') },
      {
        label: '图标大小',
        submenu: [
          { label: '小', click: () => finish('size-sm') },
          { label: '中', click: () => finish('size-md') },
          { label: '大', click: () => finish('size-lg') },
          { label: '特大', click: () => finish('size-xl') },
        ],
      },
      { label: '打开文件夹', click: () => { shell.openPath(boxDir(id)); finish('revealed'); } },
      { type: 'separator' },
      { label: '删除收纳格', click: () => finish('remove') },
    ]);
    menu.popup({ window: win, callback: () => finish('dismissed') });
  }));

  ipcMain.handle('cairn:box-remove', async (_e, id) => {
    const dir = boxDir(id);
    const result = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['取消', '把文件放回桌面并删除', '保留文件并删除'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
      message: '删除这个收纳格?',
      detail: '里面的文件可以放回桌面,或者留在应用数据目录里(之后可从 %APPDATA%\\MIMICAT\\boxes 找到)。',
    });
    if (result.response === 0) return 'cancelled';
    try {
      if (result.response === 1) {
        const desk = app.getPath('desktop');
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          moveInto(path.join(dir, entry.name), desk);
        }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* 忽略 */ }
    return 'removed';
  });

  ipcMain.on('cairn:quit', () => quitApp());

  ipcMain.handle('cairn:set-desktop-menu', (_e, on) => {
    settings.desktopMenu = Boolean(on);
    if (on) installDesktopMenu();
    else removeDesktopMenu();
    return Boolean(on);
  });

  ipcMain.handle('cairn:media-control', (_e, action) => controlMedia(action));

  ipcMain.handle('cairn:set-media-watch', (_e, on) => {
    settings.mediaWatch = Boolean(on);
    if (on) startMediaWatcher();
    else stopMediaWatcher();
    return Boolean(on);
  });

  if (TEST_MODE) {
    ipcMain.on('cairn:debug-note', (_e, note) => {
      try {
        fs.appendFileSync(path.join(os.tmpdir(), 'cairn-notes.log'), `${Date.now()} ${String(note)}\n`);
      } catch { /* 忽略 */ }
    });

    ipcMain.on('cairn:debug-rect', (_e, payload) => {
      if (!win || win.isDestroyed()) return;
      try {
        const dip = payload.cap;
        const physical = screen.dipToScreenRect(win, {
          x: Math.round(dip.left), y: Math.round(dip.top),
          width: Math.round(dip.width), height: Math.round(dip.height),
        });
        const display = screen.getPrimaryDisplay();
        fs.writeFileSync(path.join(os.tmpdir(), 'cairn-test-rect.json'), JSON.stringify({
          dip,
          physical,
          scale: display.scaleFactor,
          bounds: win.getBounds(),
          visible: win.isVisible(),
        }, null, 2));
      } catch { /* 忽略 */ }
    });
  }
}

/* ------------------------------------------------------------------ 截图模式 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runShots() {
  const shot = async (name, target = win) => {
    try {
      if (!target || target.isDestroyed()) return;
      const image = await target.webContents.capturePage();
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      fs.writeFileSync(path.join(SHOT_DIR, name), image.toPNG());
    } catch { /* 忽略 */ }
  };

  // 等渲染层真的把猫画出来,别拍一张空图。
  for (let i = 0; i < 40; i += 1) {
    try {
      const ready = await win.webContents.executeJavaScript("!!document.querySelector('.crn-cap')", true);
      if (ready) break;
    } catch { /* 忽略 */ }
    await sleep(250);
  }
  // 等桌面层把格子画出来。
  for (let i = 0; i < 40; i += 1) {
    if (!deskWin || deskWin.isDestroyed()) break;
    try {
      const ready = await deskWin.webContents.executeJavaScript("!!document.querySelector('.box')", true);
      if (ready) break;
    } catch { /* 忽略 */ }
    await sleep(250);
  }
  await sleep(600);
  await shot('01-capsule.png');
  try { await win.webContents.executeJavaScript('window.__cairnShot?.pet()', true); } catch { /* 忽略 */ }
  await sleep(450);
  await shot('02-pet.png');

  // 桌面收纳格 + 小组件(桌面层窗口)
  await sleep(400);
  await shot('03-box.png', deskWin);

  // 右键菜单(猫层)
  try { await win.webContents.executeJavaScript('window.__cairnShot?.menu()', true); } catch { /* 忽略 */ }
  await sleep(600);
  await shot('04-menu.png');
  try { await win.webContents.executeJavaScript("document.querySelector('.crn-menu .crn-x')?.click()", true); } catch { /* 忽略 */ }

  // 三花
  try { await win.webContents.executeJavaScript("window.__cairnShot?.theme('calico')", true); } catch { /* 忽略 */ }
  await sleep(700);
  await shot('05-calico.png', deskWin);

  // 设置(猫层)
  try { await win.webContents.executeJavaScript('window.__cairnShot?.settings()', true); } catch { /* 忽略 */ }
  await sleep(700);
  await shot('06-settings.png');

  quitting = true;
  try { mediaProc?.kill(); } catch { /* 忽略 */ }
  app.exit(0);
}

/* ------------------------------------------------------------------ 启动 */

const gotLock = (SHOT_DIR || TEST_MODE) ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!win) return;
    win.showInactive();
    const cmd = launchCmd(argv);
    sendCmd(cmd || 'pet');
  });

  app.whenReady().then(() => {
    migrateLegacyProfile();
    const stored = readStore();
    settings = { ...DEFAULT_SETTINGS, ...stored.settings };
    initialCap = stored.window?.cap ?? null;
    if (settings.desktopMenu !== false) installDesktopMenu();
    if (SHOT_DIR || TEST_MODE) {
      try {
        for (const b of stored.boxes || []) {
          const dir = boxDir(b.id);
          fs.mkdirSync(dir, { recursive: true });
          if (!fs.readdirSync(dir).length) {
            fs.writeFileSync(path.join(dir, '欢迎.txt'), '把桌面图标拖进来,它们会被真的移进这个格子。\n', 'utf8');
            fs.writeFileSync(path.join(dir, '计划.md'), '# 桌面收纳\n\n- [ ] 试试拖一个文件进来\n', 'utf8');
            fs.writeFileSync(path.join(dir, '一个很长很长的文件名_用来测试两行显示与省略效果_2026.txt'), '长文件名测试。\n', 'utf8');
            try { fs.copyFileSync(path.join(ROOT, 'assets', 'icon.png'), path.join(dir, 'MIMICAT.png')); } catch { /* 忽略 */ }
          }
        }
      } catch { /* 忽略 */ }
    }
    registerIpc();
    protocol.handle('mimicat-media', (request) => mediaResponse(request));
    createWindow();
    createTray();
    startActivitySampler();
    startPointerWatcher();
    startDragWatcher();
    startMediaWatcher();

    const refreshArea = () => {
      if (win && !win.isDestroyed()) {
        const display = screen.getDisplayMatching(win.getBounds());
        const area = displayArea(display);
        try {
          win.setMaximumSize(area.width, area.height);
          win.setBounds(area);
          win.webContents.send('cairn:view', area);
        } catch { /* 忽略 */ }
      }
      createDeskWindows();
    };
    screen.on('display-metrics-changed', refreshArea);
    screen.on('display-added', refreshArea);
    screen.on('display-removed', refreshArea);
  });

  app.on('window-all-closed', () => {
    // 托盘应用:关掉窗口不退出,退出走菜单。
  });

  app.on('before-quit', () => {
    quitting = true;
    try { mediaProc?.kill(); } catch { /* 忽略 */ }
  });
}

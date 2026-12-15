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
  app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, powerMonitor, protocol, screen, shell,
} from 'electron';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { shouldOfferFolders } from './ai/config.js';
import { identity, transferDesktopFiles } from './desktop-files.js';
import { insertFileOrder } from './saved-layout.js';
import { readLyrics } from './lyrics.js';
import { alignObservedMedia, hasPlaybackPosition, isNetEaseSession, mediaTrackKey, sampleMedia } from './media-clock.js';
import { getNetEaseLyrics } from './netease-lyrics.js';
import { createNetEaseTimelineReader, withNetEaseTimeline } from './netease-timeline.js';
import { BOX_SORT_ITEMS, BOX_VIEW_ITEMS, CREATE_ITEMS, SYSTEM_ICON_ITEMS } from './menu-items.js';
import { shellKindFromName } from './native-shell.js';
import { createShellIconRegistry, restoreManagedShellIcons, syncShellIcons } from './desktop-icons.js';
import { surfaceResizeGeometry, snapEdge } from './resize-geometry.js';
import { createPopupMenu } from './popup-menu.js';
import { createAiService } from './ai/service.js';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const SHOT_DIR = process.env.CAIRN_SHOT_DIR ? path.resolve(process.env.CAIRN_SHOT_DIR) : '';
const TEST_MODE = process.env.CAIRN_TEST === '1';

app.setName('MIMICAT');
if (process.platform === 'win32') app.setAppUserModelId('MIMICAT');
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-transparent-visuals');

// 音乐格子用自定义协议读本地音频:file:// 在渲染层会被 URL 安全检查拦掉
protocol.registerSchemesAsPrivileged([
  { scheme: 'mimicat-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let catWin = null;
const catSurfaces = new Map();
let catVisible = true;
let boxesVisible = true;
let desktopInput = null;
let filePreview;
let fileGesture;
let lastDropSlot = null;
let lastFileRelease;
let desktopHint = null;
let desktopHintTimer = null;
let catPoint = null;
let catWidth = 172;
let settingsWin = null;
let tray = null;
let aiService = null;
let quitting = false;
let activityTimer = null;
let boxWins = new Map();
let widgetWins = new Map();
let overlayWin = null;
let overlayBounds = null;
let overlayDropBox = '';
const OVERLAY_MODE = false;
let deskDrop = null;
const deskDropHwnds = new Map();
let store = null;
let settings = {
  catTheme: 'orange', cheerRate: 'mid', petMode: 'today', desktopMenu: false, mediaWatch: false, returnFilesOnExit: true, aiOnFileDrag: true,
  boxIconSize: 'lg', boxSortKey: 'name', boxW: 420, boxH: 320, boxThumbs: true, boxBlur: true, hideShellOriginals: true,
  boxTransparency: 30,
};
let dragState = null;
let catHot = null;
let drag = null;
let moveGuide = null;
let surfaceResize = null;
let saveTimer = null;
let pendingCmd = '';
let mediaProc = null;
let mediaState = null;
let mediaRestart = null;
let mediaTimer = null;
let reminderTimer = null;

const DEFAULT_SETTINGS = {
  catTheme: 'orange', cheerRate: 'mid', petMode: 'today', desktopMenu: false, mediaWatch: false, returnFilesOnExit: true, aiOnFileDrag: true,
  boxIconSize: 'lg', boxSortKey: 'name', boxW: 420, boxH: 320, boxThumbs: true, boxBlur: true, hideShellOriginals: true,
  boxTransparency: 30,
};

const LAUNCH_MAP = {
  '--ai': 'ai',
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
  const profile = path.join(fs.realpathSync.native(os.tmpdir()), TEST_MODE ? 'cairn-test-profile' : 'cairn-shot-profile');
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
  try { fs.mkdirSync(profile, { recursive: true }); } catch { /* 忽略 */ }
  app.setPath('userData', profile);
  const desktop = path.join(profile, 'desktop');
  fs.mkdirSync(desktop, { recursive: true });
  app.setPath('desktop', desktop);
  const documents = path.join(profile, 'documents');
  fs.mkdirSync(documents, { recursive: true });
  app.setPath('documents', documents);
  const downloads = path.join(profile, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  app.setPath('downloads', downloads);
  if (SHOT_DIR) seedAiDemoFiles(desktop);
}

/** 截图时给 AI 演示准备一个像样的桌面,不读用户真实文件。 */
function seedAiDemoFiles(desktop) {
  const day = 86400000;
  const files = [
    ['桌面截图-2026-12-01.png', 'demo image', 0],
    ['猫咪照片.png', 'demo image', 1 * day],
    ['报价单-2026.pdf', 'demo pdf', 2 * day],
    ['会议纪要.md', '# 会议纪要\n\n- 下周一提交报价\n- 周五前确认设计稿\n', 1 * day],
    ['需求说明.docx', 'demo doc', 4 * day],
    ['产品说明.md', '# 客户A\n\n2026 年报价 128000 元\n', 2 * day],
    ['Setup-Old-2019.exe', 'demo installer', 240 * day],
    ['旧项目备份.zip', 'demo archive', 210 * day],
  ];
  const now = Date.now();
  for (const [name, content, age] of files) {
    try {
      const target = path.join(desktop, name);
      fs.writeFileSync(target, content, 'utf8');
      const at = new Date(now - age);
      fs.utimesSync(target, at, at);
    } catch { /* 忽略 */ }
  }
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
  delete merged.musicMode;
  if (!['name', 'kind', 'time'].includes(merged.boxSortKey)) merged.boxSortKey = 'name';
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
      x: Number(w.x) || 0,
      y: Number(w.y) || 0,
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
      x: Number(b.x) || 0,
      y: Number(b.y) || 0,
      w: Math.max(240, Math.min(Number(b.w) || 340, 3000)),
      h: Math.max(180, Math.min(Number(b.h) || 260, 3000)),
      locked: Boolean(b.locked),
      collapsed: Boolean(b.collapsed),
      iconSize: ['sm', 'md', 'lg', 'xl'].includes(b.iconSize) ? b.iconSize : Math.max(24, Math.min(128, Number(b.iconSize) || 64)),
      iconPresets: [0, 1, 2].map((index) => Math.max(24, Math.min(128, Number(b.iconPresets?.[index]) || [40, 64, 96][index]))),
      positions: b.positions && typeof b.positions === 'object' ? b.positions : {},
      sortKey: ['name', 'kind', 'time', 'manual'].includes(b.sortKey)
        ? b.sortKey
        : b.sort === 'date' ? 'time' : 'name',
      viewMode: b.viewMode === 'list' ? 'list' : 'icons',
      fileOrder: Array.isArray(b.fileOrder) ? b.fileOrder.filter((file) => typeof file === 'string') : [],
      virtuals: Array.isArray(b.virtuals)
        ? b.virtuals.filter((item) => item && SYSTEM_ICON_ITEMS.some((entry) => entry.key === item.kind))
          .map((item) => ({ kind: item.kind }))
        : [],
    })) : [];

  const hiddenShellIcons = {};
  if (s.hiddenShellIcons && typeof s.hiddenShellIcons === 'object') {
    for (const [kind, value] of Object.entries(s.hiddenShellIcons)) {
      if (!SYSTEM_ICON_ITEMS.some((item) => item.key === kind) || !value || typeof value !== 'object') continue;
      hiddenShellIcons[kind] = {
        new: value.new === true ? true : value.new === false ? false : null,
        classic: value.classic === true ? true : value.classic === false ? false : null,
      };
    }
  }

  return {
    version: 3,
    settings: merged,
    pets,
    window: cap && cap.x !== null && cap.y !== null ? { cap } : null,
    boxes,
    widgets,
    hiddenShellIcons,
  };
}

function migrateRetiredBoxes(state) {
  if (!state || !Array.isArray(state.boxes) || !state.boxes.length) return false;
  const desktop = app.getPath('desktop');
  for (const box of state.boxes) {
    const dir = boxDir(box.id);
    if (!dir || !fs.existsSync(dir)) continue;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* 忽略 */ }
    for (const name of names) {
      try { moveInto(path.join(dir, name), desktop); } catch { /* 文件保留在格子目录,便于恢复 */ }
    }
    try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* 忽略 */ }
  }
  try {
    const adapter = createShellIconRegistry(deskDrop);
    restoreManagedShellIcons(state.hiddenShellIcons, adapter);
  } catch { /* 忽略 */ }
  state.boxes = [];
  state.hiddenShellIcons = {};
  for (const key of ['boxIconSize', 'boxSortKey', 'boxW', 'boxH', 'boxThumbs', 'boxBlur', 'boxTransparency', 'hideShellOriginals', 'returnFilesOnExit']) {
    if (state.settings) delete state.settings[key];
  }
  try { writeStore(state); } catch { /* 忽略 */ }
  return true;
}

function defaultState(extra = {}) {  return normalizeState({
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
  const state = defaultState({
    pets: { total: 128, day: dayKey(), today: 37 },
    window: { cap: { x: 1791, y: 193 } },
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
  if (TEST_MODE) {
    state.boxes = [{ id: 'demo-box', name: '桌面收纳', x: 20, y: 90, w: 400, h: 400, locked: false, collapsed: false, iconSize: 'lg', positions: {}, sortKey: 'name' }];
  }
  return state;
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

function cycleBoxFiles(returning) {
  if (!store || TEST_MODE || SHOT_DIR) return;
  try {
    const failed = transferDesktopFiles({
      boxes: store.boxes, root: boxesRoot(), desktop: app.getPath('desktop'),
      receipts: path.join(app.getPath('userData'), 'desktop-receipts'), returning,
    });
    if (!failed) return;
  } catch (error) { console.error(error); }
  dialog.showErrorBox('MIMICAT', returning
    ? '部分桌面文件未能收回。请检查文件是否正在使用，下次启动会重试。'
    : '部分文件未能移回桌面，仍保存在格子目录中。请检查文件占用、权限，以及桌面与格子是否位于同一磁盘分区。');
}

function uniqPath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let target = path.join(dir, name);
  let i = 2;
  while (fs.lstatSync(target, { throwIfNoEntry: false })) {
    target = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  }
  return target;
}

/** 把文件真正搬进目标文件夹;跨盘或文件被占用时退回复制。 */
function moveInto(src, dir) {
  const target = uniqPath(dir, path.basename(src));
  try {
    fs.renameSync(src, target);
  } catch (error) {
    const code = error?.code;
    // EXDEV: 跨盘;EBUSY/EPERM/EACCES: 桌面壁纸、正在运行的安装包、被资源管理器占用的快捷方式。
    if (!['EXDEV', 'EBUSY', 'EPERM', 'EACCES'].includes(code)) throw error;
    fs.cpSync(src, target, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true });
    try {
      fs.rmSync(src, { recursive: true, force: true });
    } catch { /* 文件被系统占用(比如当前桌面壁纸):保留原文件,格子内留一份副本 */ }
  }
  return target;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.svg', '.avif', '.heic']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.wmv', '.m4v']);

function windowsResourceIcons(paths) {
  if (process.platform !== 'win32' || !paths.length) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = execFile(mediaScriptPath('ShellIconReader.exe'), [], {
      windowsHide: true, timeout: 15000, maxBuffer: 48 * 1024 * 1024,
    }, (error, stdout) => resolve(error ? [] : stdout.split(/\r?\n/)));
    child.stdin.on('error', () => {});
    child.stdin.end(paths.map(p => Buffer.from(p).toString('base64')).join('\n') + '\n');
  });
}

let systemIconPromise = null;
function systemIconMap() {
  if (systemIconPromise) return systemIconPromise;
  systemIconPromise = windowsResourceIcons(SYSTEM_ICON_ITEMS.map((item) => item.shell))
    .then((resources) => {
      const map = {};
      SYSTEM_ICON_ITEMS.forEach((item, index) => {
        if (resources[index]) map[item.key] = 'data:image/png;base64,' + resources[index];
      });
      return map;
    })
    .catch(() => ({}));
  return systemIconPromise;
}

const iconCache = new Map();
const ICON_CACHE_LIMIT = 1200;

function rememberIcon(key, entry) {
  iconCache.set(key, entry);
  while (iconCache.size > ICON_CACHE_LIMIT) iconCache.delete(iconCache.keys().next().value);
}

async function boxFiles(id) {
  const dir = boxDir(id);
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  entries = entries.slice(0, 150);
  const metas = entries.map((entry) => {
    const p = path.join(dir, entry.name);
    let size = 0;
    let mtime = 0;
    try {
      const stat = fs.statSync(p);
      size = stat.size;
      mtime = stat.mtimeMs;
    } catch { /* 忽略 */ }
    const cached = iconCache.get(p);
    const hit = cached && cached.mtime === mtime && cached.size === size ? cached : null;
    return { entry, p, size, mtime, cached: hit };
  });
  const missing = metas.filter((item) => !item.cached);
  const resources = missing.length ? await windowsResourceIcons(missing.map((item) => item.p)) : [];
  const resourceByPath = new Map();
  missing.forEach((item, index) => resourceByPath.set(item.p, resources[index] || ''));

  const out = [];
  for (const { entry, p, size, mtime, cached } of metas) {
    let icon = cached?.icon || '';
    let thumb = cached?.thumb || '';
    const ext = path.extname(entry.name).toLowerCase();
    if (!cached) {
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
      if (resourceByPath.get(p)) {
        icon = 'data:image/png;base64,' + resourceByPath.get(p);
      } else try {
        let image;
        if (process.platform === 'win32' && !IMAGE_EXT.has(ext) && !VIDEO_EXT.has(ext)) {
          try { image = await nativeImage.createThumbnailFromPath(p, { width: 256, height: 256 }); } catch { /* shell fallback */ }
        }
        if (!image || image.isEmpty()) image = await app.getFileIcon(p, { size: 'large' });
        icon = image.toDataURL();
      } catch {
        try { icon = (await app.getFileIcon(p, { size: 'normal' })).toDataURL(); } catch { /* 无系统图标 */ }
      }
      if (icon && ext === '.lnk') icon = normalizeShortcutIcon(icon);
      rememberIcon(p, { mtime, size, icon, thumb });
    }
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

/**
 * 快捷方式图标经常是 256×256 画布中间一个 16×16 的小图标(中信、Inno Setup 等)。
 * 用 alpha 找出真实内容边界并放大,避免在格子里显示成一个空方块 + 一个小点。
 */
function normalizeShortcutIcon(dataUrl) {
  if (!dataUrl) return dataUrl;
  try {
    const image = nativeImage.createFromDataURL(dataUrl);
    if (image.isEmpty()) return dataUrl;
    const { width, height } = image.getSize();
    if (!width || !height) return dataUrl;
    const bitmap = image.toBitmap();
    if (bitmap.length < width * height * 4) return dataUrl;
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const alpha = bitmap[(y * width + x) * 4 + 3];
        if (alpha <= 128) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (right < left || bottom < top) return dataUrl;
    const contentWidth = right - left + 1;
    const contentHeight = bottom - top + 1;
    // 正常图标内容基本铺满画布;只有明显“小图塞大画布”时才裁剪。
    if (contentWidth > width * 0.55 && contentHeight > height * 0.55) return dataUrl;
    const cropped = image.crop({
      x: Math.max(0, left - 1),
      y: Math.max(0, top - 1),
      width: Math.min(width, contentWidth + 2),
      height: Math.min(height, contentHeight + 2),
    });
    const size = Math.max(width, height);
    return cropped.resize({ width: size, height: size, quality: 'best' }).toDataURL();
  } catch {
    return dataUrl;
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

async function addPathsToBox(id, paths) {
  const dir = boxDir(id);
  const errors = [];
  const notes = [];
  const added = [];
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 忽略 */ }
  for (const p of Array.isArray(paths) ? paths : []) {
    try {
      if (!p || !fs.existsSync(p)) { errors.push(`${path.basename(String(p))}: 不存在`); continue; }
      if (path.resolve(p) === path.resolve(dir) || path.dirname(path.resolve(p)) === path.resolve(dir)) continue;
      const target = moveInto(p, dir);
      added.push(target);
      if (fs.existsSync(p)) notes.push(`${path.basename(String(p))}: 文件被占用，已复制进格子（原文件保留）`);
    } catch (error) { errors.push(`${path.basename(String(p))}: ${error?.message ?? error}`); }
  }
  if (added.length) {
    const win = boxWins.get(String(id));
    if (win && !win.isDestroyed()) {
      win.webContents.send('cairn:files-hint', { boxId: String(id), added, removed: [] });
      win.webContents.send('cairn:box-files-changed');
    }
  }
  return { files: await boxFiles(id), errors, notes };
}

/* ------------------------------------------------------------------ 原生 shell 拖拽接收器 */

function loadDeskDropAddon() {
  if (process.platform !== 'win32' || deskDrop) return deskDrop;
  try {
    const file = mediaScriptPath('desk-drop.node');
    deskDrop = require(file);
    console.log('[cairn] native drop addon loaded:', file);
  } catch (error) {
    console.warn('[cairn] native drop addon unavailable:', error?.message ?? error);
    deskDrop = null;
  }
  return deskDrop;
}

function windowHandle(win) {
  try {
    const buffer = win.getNativeWindowHandle();
    return Number(buffer.length >= 8 ? buffer.readBigUInt64LE(0) : buffer.readUInt32LE(0));
  } catch { return 0; }
}

function addVirtualToBox(boxId, kind) {
  if (!SYSTEM_ICON_ITEMS.some((item) => item.key === kind)) return;
  const box = store?.boxes.find((entry) => entry.id === String(boxId));
  if (!box) return;
  const virtuals = Array.isArray(box.virtuals) ? box.virtuals : [];
  if (virtuals.some((item) => item.kind === kind)) return;
  box.virtuals = [...virtuals, { kind }];
  persist();
  broadcastStore();
  syncDesktopShellIcons();
}

function handleNativeDrop(boxId, event) {
  const text = String(event || '');
  const pointMatch = /^(enter|move|drop):(-?\d+),(-?\d+)$/.exec(text);
  if (pointMatch) {
    if (boxId) {
      boxWins.get(String(boxId))?.webContents.send('cairn:drop-highlight', pointMatch[1] !== 'drop');
      return;
    }
    const target = boxAtScreenPoint({ x: Number(pointMatch[2]), y: Number(pointMatch[3]) });
    overlayDropBox = target?.id || '';
    overlayWin?.webContents.send('cairn:drop-highlight', {
      boxId: overlayDropBox,
      active: Boolean(target),
    });
    return;
  }
  if (text === 'enter') {
    boxWins.get(String(boxId))?.webContents.send('cairn:drop-highlight', true);
    return;
  }
  if (text === 'leave' || text === 'drop') {
    if (boxId) boxWins.get(String(boxId))?.webContents.send('cairn:drop-highlight', false);
    else {
      overlayWin?.webContents.send('cairn:drop-highlight', { boxId: overlayDropBox, active: false });
      overlayDropBox = '';
    }
    return;
  }
  const targetId = boxId || overlayDropBox;
  if (!targetId) return;
  if (text.startsWith('file:')) {
    try {
      const file = Buffer.from(text.slice(5), 'base64').toString('utf8');
      void addPathsToBox(targetId, [file]).catch(() => {});
    } catch { /* 忽略 */ }
    return;
  }
  if (text.startsWith('shell:')) {
    try {
      const name = Buffer.from(text.slice(6), 'base64').toString('utf8');
      const kind = shellKindFromName(name);
      if (kind) addVirtualToBox(targetId, kind);
    } catch { /* 忽略 */ }
  }
}

function registerNativeDrop(boxId, win, force = false) {
  if (!loadDeskDropAddon() || !win || win.isDestroyed()) return;
  const hwnd = windowHandle(win);
  if (!hwnd || (!force && deskDropHwnds.has(hwnd))) return;
  try {
    const ok = deskDrop.register(hwnd, (event) => handleNativeDrop(boxId, event));
    if (ok) deskDropHwnds.set(hwnd, boxId ? String(boxId) : 'overlay');
    else console.warn('[cairn] native drop target registration failed:', hwnd);
  } catch (error) {
    console.warn('[cairn] native drop target error:', error?.message ?? error);
  }
}

function unregisterNativeDrop(boxId) {
  if (!deskDrop) return;
  for (const [hwnd, id] of [...deskDropHwnds]) {
    if (id !== String(boxId)) continue;
    try { deskDrop.unregister(hwnd); } catch { /* 忽略 */ }
    deskDropHwnds.delete(hwnd);
  }
}

let shellIconRegistry = null;
function shellIconAdapter() {
  if (!shellIconRegistry) shellIconRegistry = createShellIconRegistry(deskDrop);
  return shellIconRegistry;
}

function syncDesktopShellIcons() {
  if (!store) return;
  const adapter = shellIconAdapter();
  const result = syncShellIcons({
    boxes: store.boxes,
    managed: store.hiddenShellIcons,
    adapter,
    enabled: settings.hideShellOriginals !== false,
  });
  if (result.changed) {
    store.hiddenShellIcons = result.managed;
    persist();
    adapter.refresh();
  }
}

function restoreDesktopShellIcons() {
  if (!store) return;
  const managed = store.hiddenShellIcons;
  if (!managed || !Object.keys(managed).length) return;
  const adapter = shellIconAdapter();
  restoreManagedShellIcons(managed, adapter);
  store.hiddenShellIcons = {};
  persist();
}

/* ------------------------------------------------------------------ 打开音乐软件 */

const MUSIC_APPS = {
  netease: {
    name: '网易云音乐',
    winExe: 'cloudmusic.exe',
    winPaths: [
      ['ProgramFiles(x86)', '网易云音乐PC版', 'cloudmusic.exe'],
      ['ProgramFiles', '网易云音乐PC版', 'cloudmusic.exe'],
      ['ProgramFiles(x86)', 'NetEase', 'CloudMusic', 'cloudmusic.exe'],
      ['ProgramFiles', 'NetEase', 'CloudMusic', 'cloudmusic.exe'],
      ['LOCALAPPDATA', 'NetEase', 'CloudMusic', 'cloudmusic.exe'],
    ],
    linux: ['netease-cloud-music', 'cloudmusic'],
    uri: 'orpheus://',
  },
  qq: {
    name: 'QQ 音乐',
    winExe: 'QQMusic.exe',
    winPaths: [
      ['ProgramFiles(x86)', 'Tencent', 'QQMusic', 'QQMusic.exe'],
      ['ProgramFiles', 'Tencent', 'QQMusic', 'QQMusic.exe'],
      ['LOCALAPPDATA', 'Tencent', 'QQMusic', 'QQMusic.exe'],
      ['ProgramFiles(x86)', 'QQ音乐', 'QQMusic.exe'],
      ['ProgramFiles', 'QQ音乐', 'QQMusic.exe'],
    ],
    linux: ['qqmusic'],
    uri: 'qqmusic://',
  },
  kugou: {
    name: '酷狗音乐',
    winExe: 'KuGou.exe',
    winPaths: [
      ['ProgramFiles(x86)', 'KuGou', 'KGMusic', 'KuGou.exe'],
      ['ProgramFiles', 'KuGou', 'KGMusic', 'KuGou.exe'],
      ['LOCALAPPDATA', 'KuGou', 'KGMusic', 'KuGou.exe'],
      ['ProgramFiles(x86)', '酷狗音乐', 'KuGou.exe'],
      ['ProgramFiles', '酷狗音乐', 'KuGou.exe'],
    ],
    linux: ['kugou'],
    uri: 'kugou://',
  },
  spotify: {
    name: 'Spotify',
    winExe: 'Spotify.exe',
    winPaths: [
      ['APPDATA', 'Spotify', 'Spotify.exe'],
      ['LOCALAPPDATA', 'Microsoft', 'WindowsApps', 'Spotify.exe'],
      ['ProgramFiles', 'WindowsApps', 'Spotify.exe'],
    ],
    linux: ['spotify'],
    uri: 'spotify:',
  },
};

function envPath(parts) {
  const root = process.env[parts[0]];
  if (!root) return '';
  const value = path.join(root, ...parts.slice(1));
  try { return fs.existsSync(value) ? value : ''; } catch { return ''; }
}

function decodeWindowsOutput(buffer) {
  try { return new TextDecoder('gbk').decode(buffer); }
  catch { return Buffer.from(buffer).toString('utf8'); }
}

function registryAppPath(exe) {
  for (const hive of ['HKLM', 'HKCU']) {
    try {
      const key = `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`;
      const output = decodeWindowsOutput(execFileSync('reg.exe', ['query', key, '/ve'], {
        windowsHide: true, timeout: 2500,
      }));
      const match = /REG_SZ\s+(.+?)\s*$/m.exec(output);
      const value = match?.[1]?.replace(/^"|"$/g, '').trim();
      if (value && fs.existsSync(value)) return value;
    } catch { /* 试下一个 */ }
  }
  return '';
}

function findMusicAppPath(app) {
  if (process.platform !== 'win32') return '';
  const registered = registryAppPath(app.winExe);
  if (registered) return registered;
  for (const candidate of app.winPaths) {
    const found = envPath(candidate);
    if (found) return found;
  }
  try {
    const output = decodeWindowsOutput(execFileSync('where.exe', [app.winExe], {
      windowsHide: true, timeout: 2500,
    }));
    const first = output.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch { /* 不在 PATH */ }
  return '';
}

function mediaAumidFor(key) {
  const app = String(mediaState?.app || '');
  if (!app || !app.includes('!')) return '';
  const guide = { netease: /cloudmusic|netease/i, qq: /qqmusic/i, kugou: /kugou/i, spotify: /spotify/i }[key];
  return guide?.test(app) ? app : '';
}

function protocolRegistered(uri) {
  if (process.platform !== 'win32') return true;
  const scheme = String(uri).split(':')[0];
  for (const root of ['HKCR', 'HKCU\\Software\\Classes']) {
    try {
      execFileSync('reg.exe', ['query', `${root}\\${scheme}`], { windowsHide: true, timeout: 2000 });
      return true;
    } catch { /* 试下一个 */ }
  }
  return false;
}

async function openMusicApp(key) {
  const app = MUSIC_APPS[key];
  if (!app) return { ok: false, error: 'unknown-app' };
  if (process.platform === 'linux') {
    for (const bin of app.linux) {
      const found = spawnSync('which', [bin], { timeout: 2000, encoding: 'utf8' });
      if (found.status !== 0) continue;
      try {
        spawn(bin, [], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true, name: app.name, via: 'command' };
      } catch { /* 试下一个 */ }
    }
    return { ok: false, error: 'not-found' };
  }
  if (process.platform === 'win32') {
    const target = findMusicAppPath(app);
    if (target) {
      const error = await shell.openPath(target);
      return error ? { ok: false, error, path: target } : { ok: true, name: app.name, path: target };
    }
    const aumid = mediaAumidFor(key);
    if (aumid) {
      try {
        spawn('explorer.exe', [`shell:AppsFolder\\${aumid}`], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true, name: app.name, via: 'aumid' };
      } catch { /* 试协议 */ }
    }
    if (protocolRegistered(app.uri)) {
      try {
        await shell.openExternal(app.uri);
        return { ok: true, name: app.name, via: 'uri' };
      } catch { /* 没装或协议打不开 */ }
    }
    return { ok: false, error: 'not-found' };
  }
  return { ok: false, error: 'unsupported' };
}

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

// Windows 的不同 DPI 会让相同 DIP 坐标在接缝两侧对应不同像素。
// 小猫的位置和大小统一用物理桌面坐标，各屏幕只投影并裁剪自己的部分。
const toCatPixels = (point) => process.platform === 'win32' ? screen.dipToScreenPoint(point) : point;
const fromCatPixels = (point) => process.platform === 'win32' ? screen.screenToDipPoint(point) : point;
const catScale = (display) => process.platform === 'win32' ? display.scaleFactor : 1;
const catDesktopScale = () => catScale(screen.getPrimaryDisplay());

function catOverlap(point, width, height, area) {
  const w = Math.min(point.x + width, area.x + area.width) - Math.max(point.x, area.x);
  const h = Math.min(point.y + height, area.y + area.height) - Math.max(point.y, area.y);
  return Math.max(0, w) * Math.max(0, h);
}

function fitCatPoint(point, displayId) {
  const scale = catDesktopScale();
  const width = Math.ceil(catWidth * scale);
  const height = Math.ceil(40 * scale);
  const surfaces = [...catSurfaces.values()];
  const covered = surfaces.reduce((total, { pixels }) => total + catOverlap(point, width, height, pixels), 0);
  if (covered >= width * height) return point;
  const { pixels } = catSurfaces.get(displayId) ?? surfaces[0];
  return {
    x: Math.round(Math.max(pixels.x + 8, Math.min(point.x, pixels.x + pixels.width - width))),
    y: Math.round(Math.max(pixels.y + 16 * scale, Math.min(point.y, pixels.y + pixels.height - 68 * scale))),
  };
}

function catPresentation(surface, moving = Boolean(dragState?.moved)) {
  const scale = catDesktopScale();
  const localScale = catScale(surface.display);
  const { pixels } = surface;
  const width = Math.ceil(catWidth * scale);
  const height = Math.ceil(40 * scale);
  const overlap = catOverlap(catPoint, width, height, pixels);
  const split = overlap > 0 && overlap < width * height;
  return {
    x: (catPoint.x - pixels.x) / localScale,
    y: (catPoint.y - pixels.y) / localScale,
    view: { ...surface.area, scale: scale / localScale },
    moving,
    split,
  };
}

// 猫跨屏时选择覆盖面积较大的屏幕，沿用猫所在窗口的缩放和坐标原点。
function getCatAnchor() {
  if (!catVisible || !catPoint) return null;
  const scale = catDesktopScale();
  let anchor = null;
  let largest = 0;
  for (const surface of catSurfaces.values()) {
    if (surface.win.isDestroyed()) continue;
    const overlap = catOverlap(catPoint, catWidth * scale, 40 * scale, surface.pixels);
    if (overlap <= largest) continue;
    largest = overlap;
    const { x, y, view } = catPresentation(surface);
    const { area } = surface;
    const width = surface.hot?.cap?.width;
    anchor = {
      area,
      cat: {
        x: Math.round(area.x + x), y: Math.round(area.y + y),
        width: Math.ceil(Number.isFinite(width) && width > 0 ? width : catWidth * view.scale),
        height: Math.ceil(40 * view.scale),
      },
    };
  }
  return anchor;
}

function sendCatPresentation(moving) {
  for (const surface of catSurfaces.values()) {
    if (!surface.win.isDestroyed()) {
      surface.win.webContents.send('cairn:cap', catPresentation(surface, moving));
    }
  }
}

function catSurfaceFor(sender) {
  return [...catSurfaces.values()].find(({ win }) => win.webContents === sender);
}


const CAT_LOCAL = { x: 111, y: 428 };
const BOX_MIN_WIDTH = 240;
const BOX_MIN_HEIGHT = 180;
const WIDGET_DEFAULTS = {
  calendar: { w: 300, h: 300, minW: 240, minH: 240, name: '日历' },
  note: { w: 300, h: 260, minW: 220, minH: 180, name: '便签' },
  music: { w: 340, h: 240, minW: 300, minH: 200, name: '音乐' },
};

function allWins() {
  const cats = Array.from(catSurfaces.values(), ({ win }) => win);
  return [...new Set([...cats, settingsWin, ...boxWins.values(), ...widgetWins.values()])]
    .filter((w) => w && !w.isDestroyed());
}

function broadcastStore() {
  for (const w of allWins()) {
    try { w.webContents.send('cairn:store', store); } catch { /* 忽略 */ }
  }
  if (OVERLAY_MODE) updateOverlayShape();
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { writeStore(store); } catch { /* 忽略 */ }
    broadcastStore();
  }, 120);
}

function clampWin(x, y, w, h) {
  const display = screen.getDisplayNearestPoint({ x: Math.round(x + w / 2), y: Math.round(y + h / 2) });
  const area = display.workArea;
  return {
    x: Math.round(Math.min(Math.max(x, area.x), area.x + area.width - w)),
    y: Math.round(Math.min(Math.max(y, area.y), area.y + area.height - h)),
  };
}

const WIN_WEB_PREFS = {
  preload: path.join(__dirname, 'preload2.cjs'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: false,
  backgroundThrottling: false,
  devTools: process.env.CAIRN_DEVTOOLS === '1',
};
// Boxes/widgets are desktop-layer windows and are often occluded by normal
// software. Keeping them at full frame rate while hidden is pure GPU/CPU cost.
const SURFACE_WEB_PREFS = { ...WIN_WEB_PREFS, backgroundThrottling: true };

function loadSurface(w, query) {
  return w.loadFile(path.join(ROOT, 'app', 'index.html'), {
    query: {
      ...query,
      ...(SHOT_DIR ? { shot: '1' } : {}),
      ...(TEST_MODE ? { test: '1' } : {}),
    },
  });
}

const popupMenu = createPopupMenu(loadSurface, WIN_WEB_PREFS);

function catPixelBounds(win) {
  const bounds = win.getContentBounds();
  return process.platform === 'win32' ? screen.dipToScreenRect(win, bounds) : bounds;
}

function createCatSurface(display) {
  const area = displayArea(display);
  const win = new BrowserWindow({
    ...area,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: false, show: false, alwaysOnTop: true,
    icon: loadIcon('assets/icon.png'),
    webPreferences: WIN_WEB_PREFS,
  });
  const surface = { display, area, win, pixels: catPixelBounds(win), hot: null, interactive: false };
  catSurfaces.set(display.id, surface);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: false });
  loadSurface(win, { surface: 'cat', display: String(display.id) });
  win.once('ready-to-show', () => {
    if (catVisible) win.showInactive();
  });
  win.on('closed', () => {
    catSurfaces.delete(display.id);
    if (dragState?.surface === surface) dragState = null;
  });
  win.webContents.on('did-finish-load', () => {
    if (win !== catWin) return;
    if (SHOT_DIR) void runShots();
    if (pendingCmd) {
      const cmd = pendingCmd;
      pendingCmd = '';
      setTimeout(() => { runCmd(cmd); }, 800);
    }
  });
  return surface;
}

function syncCatWindows() {
  const primary = screen.getPrimaryDisplay();
  const others = SHOT_DIR ? [] : screen.getAllDisplays().filter(({ id }) => id !== primary.id);
  const displays = [primary, ...others];
  const ids = new Set(displays.map(({ id }) => id));
  for (const [id, { win }] of catSurfaces) {
    if (!ids.has(id)) win.destroy();
  }
  for (const display of displays) {
    const existing = catSurfaces.get(display.id);
    if (!existing) {
      createCatSurface(display);
      continue;
    }
    const area = displayArea(display);
    const old = existing.area;
    if (old.x !== area.x || old.y !== area.y || old.width !== area.width || old.height !== area.height) {
      existing.win.setBounds(area);
    }
    existing.display = display;
    existing.area = area;
    existing.pixels = catPixelBounds(existing.win);
  }
  const primarySurface = catSurfaces.get(primary.id);
  catWin = primarySurface.win;
  if (!dragState) {
    const saved = store.window?.cap;
    const area = primarySurface.area;
    const point = saved ?? { x: area.x + area.width - 196, y: area.y + area.height - 92 };
    catPoint = fitCatPoint(toCatPixels(point), screen.getDisplayNearestPoint(point).id);
    sendCatPresentation(false);
  }
}

function ensureBoxWindow(box) {
  if (OVERLAY_MODE) {
    const win = ensureOverlay();
    if (win) boxWins.set(box.id, win);
    updateOverlayShape();
    return win;
  }
  const collapsed = Boolean(box.collapsed);
  const width = Math.max(BOX_MIN_WIDTH, Math.round(Number(box.w) || 420));
  const height = collapsed ? 36 : Math.max(BOX_MIN_HEIGHT, Math.round(Number(box.h) || 320));
  const x = Math.round(Number(box.x) || 0);
  const y = Math.round(Number(box.y) || 0);
  let w = boxWins.get(box.id);
  if (!w || w.isDestroyed()) {
    w = new BrowserWindow({
      x, y, width, height,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, thickFrame: false,
      movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, focusable: true, show: false, alwaysOnTop: false,
      ...(process.platform === 'linux' ? { type: 'desktop' } : {}),
      webPreferences: SURFACE_WEB_PREFS,
    });
    boxWins.set(box.id, w);
    loadSurface(w, { surface: 'box', id: box.id });
    w.once('ready-to-show', () => {
      if (boxesVisible) w.showInactive();
      registerNativeDrop(box.id, w);
      w.webContents.on('did-finish-load', () => registerNativeDrop(box.id, w, true));
      setTimeout(() => registerNativeDrop(box.id, w, true), 1200);
      scheduleZDesktop();
      if (process.platform === 'win32') setTimeout(() => scheduleZDesktop(0), 800);
    });
    w.on('closed', () => {
      unregisterNativeDrop(box.id);
      boxWins.delete(box.id);
      if (surfaceResize?.win === w) surfaceResize = null;
    });
    if (process.platform === 'win32') {
      w.on('blur', () => {
        if (!w.isDestroyed() && !w.isAlwaysOnTop()) scheduleZDesktop(120);
      });
    }
    return w;
  }
  if (drag?.win === w || surfaceResize?.win === w) return w;
  const b = w.getBounds();
  if (b.x !== x || b.y !== y || b.width !== width || b.height !== height) {
    try { w.setBounds({ x, y, width, height }); } catch { /* 忽略 */ }
  }
  return w;
}

function ensureWidgetWindow(widget) {
  if (OVERLAY_MODE) {
    const win = ensureOverlay();
    if (win) widgetWins.set(widget.id, win);
    updateOverlayShape();
    return win;
  }
  const collapsed = Boolean(widget.collapsed);
  const width = Math.max(200, Math.round(Number(widget.w) || 300));
  const height = collapsed ? 40 : Math.max(120, Math.round(Number(widget.h) || 260));
  const x = Math.round(Number(widget.x) || 0);
  const y = Math.round(Number(widget.y) || 0);
  let w = widgetWins.get(widget.id);
  if (!w || w.isDestroyed()) {
    w = new BrowserWindow({
      x, y, width, height,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, thickFrame: false,
      movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, focusable: true, show: false, alwaysOnTop: false,
      ...(process.platform === 'linux' ? { type: 'desktop' } : {}),
      webPreferences: SURFACE_WEB_PREFS,
    });
    widgetWins.set(widget.id, w);
    loadSurface(w, { surface: 'widget', id: widget.id });
    w.once('ready-to-show', () => {
      if (boxesVisible) w.showInactive();
      scheduleZDesktop();
      if (process.platform === 'win32') setTimeout(() => scheduleZDesktop(0), 800);
    });
    w.on('closed', () => {
      widgetWins.delete(widget.id);
      if (surfaceResize?.win === w) surfaceResize = null;
    });
    if (process.platform === 'win32') {
      w.on('blur', () => {
        if (!w.isDestroyed() && !w.isAlwaysOnTop()) scheduleZDesktop(120);
      });
    }
    return w;
  }
  if (drag?.win === w || surfaceResize?.win === w) return w;
  const b = w.getBounds();
  if (b.x !== x || b.y !== y || b.width !== width || b.height !== height) {
    try { w.setBounds({ x, y, width, height }); } catch { /* 忽略 */ }
  }
  return w;
}

function overlayUnionBounds() {
  const displays = screen.getAllDisplays();
  if (!displays.length) return screen.getPrimaryDisplay().bounds;
  const left = Math.min(...displays.map((d) => d.bounds.x));
  const top = Math.min(...displays.map((d) => d.bounds.y));
  const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width));
  const bottom = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function overlayShape() {
  if (!overlayBounds) return [{ x: 0, y: 0, width: 1, height: 1 }];
  const pad = 24;
  const rects = [];
  for (const box of store.boxes || []) {
    const height = box.collapsed ? 36 : Math.max(BOX_MIN_HEIGHT, Math.round(Number(box.h) || 320));
    rects.push({
      x: Math.round(Number(box.x) - overlayBounds.x - pad),
      y: Math.round(Number(box.y) - overlayBounds.y - pad),
      width: Math.round(Math.max(BOX_MIN_WIDTH, Number(box.w) || 420)) + pad * 2,
      height: Math.round(height) + pad * 2,
    });
  }
  for (const widget of store.widgets || []) {
    const height = widget.collapsed ? 40 : Math.max(120, Math.round(Number(widget.h) || 260));
    rects.push({
      x: Math.round(Number(widget.x) - overlayBounds.x - pad),
      y: Math.round(Number(widget.y) - overlayBounds.y - pad),
      width: Math.round(Math.max(200, Number(widget.w) || 300)) + pad * 2,
      height: Math.round(height) + pad * 2,
    });
  }
  return rects.length ? rects : [{ x: 0, y: 0, width: 1, height: 1 }];
}

function updateOverlayShape() {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  try { overlayWin.setShape(overlayShape()); } catch { /* 忽略 */ }
}

function ensureOverlay() {
  if (!OVERLAY_MODE) return null;
  const bounds = overlayUnionBounds();
  const changed = !overlayBounds || overlayBounds.x !== bounds.x || overlayBounds.y !== bounds.y
    || overlayBounds.width !== bounds.width || overlayBounds.height !== bounds.height;
  if (overlayWin && !overlayWin.isDestroyed() && !changed) {
    overlayBounds = bounds;
    return overlayWin;
  }
  if (overlayWin && !overlayWin.isDestroyed()) {
    try { overlayWin.destroy(); } catch { /* 忽略 */ }
    overlayWin = null;
  }
  overlayBounds = bounds;
  overlayWin = new BrowserWindow({
    ...bounds,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: true, show: false, alwaysOnTop: false,
    ...(process.platform === 'linux' ? { type: 'desktop' } : {}),
    webPreferences: SURFACE_WEB_PREFS,
  });
  loadSurface(overlayWin, {
    surface: 'overlay',
    vx: String(bounds.x),
    vy: String(bounds.y),
    vw: String(bounds.width),
    vh: String(bounds.height),
  });
  overlayWin.once('ready-to-show', () => {
    updateOverlayShape();
    if (boxesVisible) overlayWin.showInactive();
    registerNativeDrop(null, overlayWin, true);
    scheduleZDesktop(0);
  });
  overlayWin.webContents.on('did-finish-load', () => registerNativeDrop(null, overlayWin, true));
  overlayWin.on('focus', () => {
    if (process.platform === 'win32' && deskDrop?.desktopBottom) {
      try { deskDrop.desktopBottom([windowHandle(overlayWin)]); } catch { /* 忽略 */ }
    }
  });
  overlayWin.on('blur', () => {
    if (process.platform === 'win32') scheduleZDesktop(120);
  });
  overlayWin.on('closed', () => {
    overlayWin = null;
    overlayBounds = null;
    boxWins.clear();
    widgetWins.clear();
  });
  return overlayWin;
}

function syncWindows() {
  if (OVERLAY_MODE) {
    const win = ensureOverlay();
    boxWins.clear();
    widgetWins.clear();
    if (win) {
      for (const box of store.boxes) boxWins.set(box.id, win);
      for (const widget of store.widgets) widgetWins.set(widget.id, win);
      updateOverlayShape();
    }
    return;
  }
  for (const [id, w] of [...boxWins]) {
    if (!store.boxes.some((b) => b.id === id)) {
      try { w.close(); } catch { /* 忽略 */ }
      boxWins.delete(id);
    }
  }
  for (const [id, w] of [...widgetWins]) {
    if (!store.widgets.some((x) => x.id === id)) {
      try { w.close(); } catch { /* 忽略 */ }
      widgetWins.delete(id);
    }
  }
  for (const box of store.boxes) ensureBoxWindow(box);
  for (const widget of store.widgets) ensureWidgetWindow(widget);
}

/**
 * 桌面层 Z 序:插到桌面图标宿主(WorkerW/Progman)之上、普通窗口之下。
 * 一次 PowerShell 批量处理所有窗口 —— 每个窗口单独 spawn 会在多格子时把 CPU 打满。
 */
function zDesktopBatch(wins = [...new Set([...boxWins.values(), ...widgetWins.values()])]) {
  if (process.platform !== 'win32') return;
  const targets = wins.filter((w) => w && !w.isDestroyed() &&
    drag?.win !== w && surfaceResize?.win !== w && (OVERLAY_MODE || !w.isFocused()) && !w.isAlwaysOnTop());
  if (!targets.length) return;
  if (deskDrop?.desktopBottom) {
    try {
      deskDrop.desktopBottom(targets.map((w) => Number(w.getNativeWindowHandle().readBigUInt64LE(0))));
      return;
    } catch { /* 回退到 PowerShell */ }
  }
  try {
    const handles = targets.map((w) => `[IntPtr]${w.getNativeWindowHandle().readBigUInt64LE(0).toString()}`).join(',');
    const script = `$hs=@(${handles}); Add-Type -Name W -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string n); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr c, string k, string n); [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n); public delegate bool EnumProc(IntPtr h, IntPtr p); public static IntPtr[] WorkerWs() { var l = new System.Collections.Generic.List<IntPtr>(); EnumWindows((h,p) => { var sb = new System.Text.StringBuilder(256); GetClassName(h, sb, 256); if (sb.ToString() == "WorkerW") l.Add(h); return true; }, IntPtr.Zero); return l.ToArray(); }' -ErrorAction SilentlyContinue; $p=[N.W]::FindWindow('Progman',$null); $host=[IntPtr]0; if ($p -ne [IntPtr]0 -and [N.W]::FindWindowEx($p,[IntPtr]0,'SHELLDLL_DefView',$null) -ne [IntPtr]0) { $host=$p } else { foreach ($w in [N.W]::WorkerWs()) { if ([N.W]::FindWindowEx($w,[IntPtr]0,'SHELLDLL_DefView',$null) -ne [IntPtr]0) { $host=$w; break } } }; if ($host -eq [IntPtr]0) { $host=$p }; if ($host -ne [IntPtr]0) { $above=[N.W]::GetWindow($host,3); foreach ($h in $hs) { if ($above -ne [IntPtr]0) { [N.W]::SetWindowPos($h,$above,0,0,0,0,0x0013) | Out-Null } else { [N.W]::SetWindowPos($h,$host,0,0,0,0,0x0013) | Out-Null } } }`;
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore' });
  } catch { /* 忽略 */ }
}

let zDesktopTimer = null;
function scheduleZDesktop(delay = 120) {
  if (process.platform !== 'win32') return;
  clearTimeout(zDesktopTimer);
  zDesktopTimer = setTimeout(() => zDesktopBatch(), delay);
}

function openSettingsWindow(welcome = false) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    try { settingsWin.show(); settingsWin.focus(); } catch { /* 忽略 */ }
    return;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const W = 520;
  const H = Math.min(620, area.height - 40);
  settingsWin = new BrowserWindow({
    x: Math.round(area.x + (area.width - W) / 2),
    y: Math.round(area.y + (area.height - H) / 2),
    width: W, height: H,
    minWidth: 460, minHeight: 380,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: true, movable: true, skipTaskbar: true, show: false, alwaysOnTop: true, focusable: true,
    icon: loadIcon('assets/icon.png'),
    webPreferences: WIN_WEB_PREFS,
  });
  settingsWin.setAlwaysOnTop(true, 'screen-saver');
  loadSurface(settingsWin, { surface: 'settings', ...(welcome ? { welcome: '1' } : {}) });
  settingsWin.once('ready-to-show', () => {
    try {
      settingsWin.show();
      settingsWin.focus();
      // 展示过即记录，跳过或关闭窗口均不会在下次启动重复询问。
      if (welcome) patchSettings({ commonFoldersShown: true });
    } catch { /* 窗口已关闭 */ }
  });
  settingsWin.on('closed', () => { settingsWin = null; });
}

function closeSettingsWindow() {
  try { settingsWin?.close(); } catch { /* 忽略 */ }
}

/* ------------------------------------------------------------------ 通知 */

function notify(text) {
  for (const { win } of catSurfaces.values()) {
    if (!win.isDestroyed()) win.webContents.send('cairn:notice', text);
  }
  for (const win of boxWins.values()) {
    if (!win.isDestroyed()) win.webContents.send('cairn:notice', text);
  }
}

const createMenuItem = { key: 'create', label: '新建', children: CREATE_ITEMS };
async function showCatMenu(win, point) {
  const choice = await popupMenu(win, [
    { key: 'ai', label: '文件工作台…' },
    { key: 'pet', label: '摸摸小猫' },
    createMenuItem,
    { key: 'settings', label: '设置' },
    { key: 'quit', label: '退出 MIMICAT' },
  ], point);
  if (choice) runCmd(choice);
}

function doPet() {
  const today = dayKey();
  if (store.pets.day !== today) {
    store.pets.day = today;
    store.pets.today = 0;
  }
  store.pets.today += 1;
  store.pets.total += 1;
  try { writeStore(store); } catch { /* 忽略 */ }
  broadcastStore();
  for (const { win } of catSurfaces.values()) win.webContents.send('cairn:pet', store.pets);
  if (process.platform === 'win32') {
    for (const win of [...boxWins.values(), ...widgetWins.values()]) {
      if (win && !win.isDestroyed() && !win.isAlwaysOnTop() && win.isFocused()) win.blur();
    }
    scheduleZDesktop(120);
  }
}

function addBox(at) {
  const n = store.boxes.length + 1;
  const w = 420;
  const h = 320;
  const pos = at && Number.isFinite(Number(at.x)) && Number.isFinite(Number(at.y))
    ? { x: Number(at.x), y: Number(at.y) }
    : { x: 60 + ((n - 1) % 8) * 30, y: 90 + ((n - 1) % 6) * 30 };
  const box = {
    id: `b${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`,
    name: `收纳格 ${n}`,
    x: pos.x,
    y: pos.y,
    w,
    h,
    locked: false,
    collapsed: false,
    iconSize: 64,
    iconPresets: [40, 64, 96],
    positions: {},
    sortKey: 'name',
    viewMode: 'icons',
    virtuals: [],
  };
  try { fs.mkdirSync(boxDir(box.id), { recursive: true }); } catch { /* 忽略 */ }
  store.boxes.push(box);
  try { writeStore(store); } catch { /* 忽略 */ }
  ensureBoxWindow(box);
  broadcastStore();
  return box.id;
}

function addWidget(type, at) {
  const meta = WIDGET_DEFAULTS[type] || WIDGET_DEFAULTS.calendar;
  const n = store.widgets.length + 1;
  const widget = {
    id: `w${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`,
    type,
    name: meta.name,
    x: at && Number.isFinite(Number(at.x)) ? Number(at.x) : 60 + ((n - 1) % 8) * 30,
    y: at && Number.isFinite(Number(at.y)) ? Number(at.y) : 120 + ((n - 1) % 6) * 30,
    w: meta.w,
    h: meta.h,
    locked: false,
    collapsed: false,
    data: {},
  };
  store.widgets.push(widget);
  try { writeStore(store); } catch { /* 忽略 */ }
  ensureWidgetWindow(widget);
  if (type === 'music') startMediaWatcher();
  broadcastStore();
  return widget.id;
}

function removeBox(id) {
  const i = store.boxes.findIndex((b) => b.id === String(id));
  if (i < 0) return false;
  store.boxes.splice(i, 1);
  try { writeStore(store); } catch { /* 忽略 */ }
  const w = boxWins.get(String(id));
  if (!OVERLAY_MODE) { try { w?.close(); } catch { /* 忽略 */ } }
  boxWins.delete(String(id));
  broadcastStore();
  updateOverlayShape();
  syncDesktopShellIcons();
  return true;
}

function removeWidget(id) {
  const i = store.widgets.findIndex((w) => w.id === String(id));
  if (i < 0) return false;
  store.widgets.splice(i, 1);
  try { writeStore(store); } catch { /* 忽略 */ }
  const w = widgetWins.get(String(id));
  if (!OVERLAY_MODE) { try { w?.close(); } catch { /* 忽略 */ } }
  widgetWins.delete(String(id));
  startMediaWatcher();
  broadcastStore();
  updateOverlayShape();
  return true;
}

function patchBox(id, patch) {
  const box = store.boxes.find((b) => b.id === String(id));
  if (!box || !patch || typeof patch !== 'object') return false;
  if (surfaceResize?.item === box && (patch.collapsed || patch.locked)) endSurfaceResize();
  Object.assign(box, patch);
  ensureBoxWindow(box);
  persist();
  updateOverlayShape();
  if (Object.hasOwn(patch, 'virtuals')) syncDesktopShellIcons();
  return true;
}

function patchWidget(id, patch) {
  const widget = store.widgets.find((w) => w.id === String(id));
  if (!widget || !patch || typeof patch !== 'object') return false;
  if (surfaceResize?.item === widget && (patch.collapsed || patch.locked)) endSurfaceResize();
  Object.assign(widget, patch);
  ensureWidgetWindow(widget);
  persist();
  updateOverlayShape();
  return true;
}

function patchSettings(patch) {
  if (!patch || typeof patch !== 'object') return settings;
  Object.assign(store.settings, patch);
  settings = store.settings;
  try { writeStore(store); } catch { /* 忽略 */ }
  refreshTrayMenu();
  broadcastStore();
  if (Object.hasOwn(patch, 'hideShellOriginals')) syncDesktopShellIcons();
  return settings;
}

function startWindowDrag(event, kind, id, press) {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (!w || w.isDestroyed() || drag || surfaceResize) return;
  const owner = kind === 'box' ? boxWins.get(String(id)) : kind === 'widget' ? widgetWins.get(String(id)) : null;
  if (owner !== w) return;
  const b = w.getBounds();
  const point = Number.isFinite(press?.x) && Number.isFinite(press?.y)
    ? { x: b.x + press.x, y: b.y + press.y } : screen.getCursorScreenPoint();
  if (TEST_MODE) {
    try { fs.appendFileSync(path.join(os.tmpdir(), 'cairn-notes.log'), `${Date.now()} drag-start ${kind}/${id} bounds=${JSON.stringify(b)} cursor=${point.x},${point.y}\n`); } catch { /* 忽略 */ }
  }
  drag = {
    kind,
    id: String(id || ''),
    win: w,
    grabX: point.x - b.x,
    grabY: point.y - b.y,
    start: point,
    moved: false,
    ...b,
    snapped: new Map(),
  };
}

function endWindowDrag() {
  if (!drag) return;
  updateWindowDrag(false);
  const ended = drag;
  drag = null;
  showMoveGuides(null, []);
  if (!ended) return;
  if (TEST_MODE) {
    try { fs.appendFileSync(path.join(os.tmpdir(), 'cairn-notes.log'), `${Date.now()} drag-end ${ended.kind}/${ended.id} moved=${ended.moved} at=${ended.x},${ended.y}\n`); } catch { /* 忽略 */ }
  }
  if (!ended.moved) return;
  if (ended.kind === 'box') {
    const box = store.boxes.find((b) => b.id === ended.id);
    if (box) { box.x = Math.round(ended.x); box.y = Math.round(ended.y); }
  } else if (ended.kind === 'widget') {
    const widget = store.widgets.find((w) => w.id === ended.id);
    if (widget) { widget.x = Math.round(ended.x); widget.y = Math.round(ended.y); }
  }
  persist();
  syncWindows();
}

function updateCatDrag() {
  if (!dragState?.armed) return;
  const cursor = screen.getCursorScreenPoint();
  const point = toCatPixels(cursor);
  if (!dragState.moved) {
    if (Math.hypot(point.x - dragState.start.x, point.y - dragState.start.y) <= 3 * catDesktopScale()) return;
    dragState.moved = true;
  }
  const grabbed = {
    x: point.x - dragState.grab.x,
    y: point.y - dragState.grab.y,
  };
  const next = fitCatPoint(grabbed, screen.getDisplayNearestPoint(cursor).id);
  if (catPoint.x === next.x && catPoint.y === next.y && dragState.sentMove) return;
  catPoint = next;
  dragState.sentMove = true;
  sendCatPresentation();
}

function startDragWatcher() {
  setInterval(updateCatDrag, 16);
}

function finishCatDrag() {
  updateCatDrag();
  const { moved, surface } = dragState;
  dragState = null;
  if (moved) {
    store.window = { cap: fromCatPixels(catPoint) };
    persist();
    sendCatPresentation(false);
  }
  surface.win.webContents.send('cairn:cat-drag-finished');
  return !moved;
}

function startWindowDragWatcher() {
  setInterval(() => {
    updateSurfaceResize();
    updateWindowDrag();
  }, 16);
}

function ensureMoveGuideWindow(display) {
  if (moveGuide) return moveGuide;
  const area = displayArea(display);
  const win = new BrowserWindow({
    ...area, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    hasShadow: false, skipTaskbar: true, focusable: false, resizable: false,
    alwaysOnTop: true, webPreferences: WIN_WEB_PREFS,
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  const guide = { win, area, lines: [], ready: false };
  moveGuide = guide;
  win.once('ready-to-show', () => {
    guide.ready = true;
    // Keep the window open and clear just its contents to avoid native show/hide transitions.
    win.webContents.send('cairn:move-guides', guide.lines);
    win.showInactive();
  });
  win.on('closed', () => { moveGuide = null; });
  loadSurface(win, { surface: 'move-guides' });
  return guide;
}

function showMoveGuides(display, lines) {
  const guide = lines.length ? ensureMoveGuideWindow(display) : moveGuide;
  if (!guide) return;
  let local = [];
  if (lines.length) {
    const area = displayArea(display);
    if (Object.keys(area).some((key) => area[key] !== guide.area[key])) {
      guide.win.setBounds(area);
      guide.area = area;
    }
    local = lines.map(({ axis, value }) => ({ axis, value: value - area[axis] }));
  }
  if (JSON.stringify(local) === JSON.stringify(guide.lines)) return;
  guide.lines = local;
  if (guide.ready) guide.win.webContents.send('cairn:move-guides', local);
}

function surfaceAlignmentTargets(win, area) {
  return [area, ...[...boxWins.values(), ...widgetWins.values()]
    .filter((other) => other !== win && other.isVisible())
    .map((other) => other.getContentBounds())
    .filter((other) => catOverlap(other, other.width, other.height, area) > 0)];
}

function updateWindowDrag(showGuides = true) {
  if (!drag) return;
  if (drag.win.isDestroyed()) {
    drag = null;
    showMoveGuides(null, []);
    return;
  }
  const point = screen.getCursorScreenPoint();
  if (!drag.moved) {
    if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) <= 3) return;
    drag.moved = true;
  }
  const next = { x: Math.round(point.x - drag.grabX), y: Math.round(point.y - drag.grabY), width: drag.width, height: drag.height };
  const display = screen.getDisplayNearestPoint(point);
  const targets = surfaceAlignmentTargets(drag.win, displayArea(display));
  const lines = [];
  for (const [axis, size] of [['x', 'width'], ['y', 'height']]) {
    const candidates = targets.flatMap((target) => [target[axis], target[axis] + target[size]]
      .flatMap((guide) => [{ position: guide, guide }, { position: guide - next[size], guide }]));
    const snap = snapEdge(next[axis], candidates, drag.snapped.get(axis));
    if (!snap) { drag.snapped.delete(axis); continue; }
    next[axis] = snap.position;
    drag.snapped.set(axis, snap);
    lines.push({ axis, value: snap.guide });
  }
  if (showGuides) showMoveGuides(display, lines);
  if (drag.x === next.x && drag.y === next.y) return;
  drag.x = next.x;
  drag.y = next.y;
  drag.win.setBounds(next);
}

function startSurfaceResize(sender, kind, id, corner, press) {
  if (surfaceResize || drag || !['box', 'widget'].includes(kind) || !['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'].includes(corner)) return;
  const isBox = kind === 'box';
  const win = (isBox ? boxWins : widgetWins).get(String(id));
  const item = (isBox ? store.boxes : store.widgets).find((item) => item.id === String(id));
  if (!win || win.webContents !== sender || !item || item.locked || item.collapsed) return;
  const limits = isBox ? { minW: BOX_MIN_WIDTH, minH: BOX_MIN_HEIGHT }
    : WIDGET_DEFAULTS[item.type] || WIDGET_DEFAULTS.calendar;
  const bounds = win.getContentBounds();
  const area = displayArea(screen.getDisplayMatching(bounds));
  const x = Math.min(bounds.x, area.x);
  const y = Math.min(bounds.y, area.y);
  const canvas = {
    x, y,
    width: Math.max(bounds.x + bounds.width, area.x + area.width) - x,
    height: Math.max(bounds.y + bounds.height, area.y + area.height) - y,
  };
  const origin = Number.isFinite(press?.x) && Number.isFinite(press?.y)
    ? { x: Math.round(bounds.x + press.x), y: Math.round(bounds.y + press.y) }
    : screen.getCursorScreenPoint();
  surfaceResize = {
    win, item, kind, bounds, canvas, targets: surfaceAlignmentTargets(win, area), origin,
    edges: [
      /[ew]/.test(corner) && { axis: 'x', size: 'width', direction: corner.includes('w') ? -1 : 1, minimum: limits.minW },
      /[ns]/.test(corner) && { axis: 'y', size: 'height', direction: corner.includes('n') ? -1 : 1, minimum: limits.minH },
    ].filter(Boolean),
    snapped: new Map(), expanded: false,
  };
}
function updateSurfaceResize() {
  const resize = surfaceResize;
  if (!resize) return;
  const { win } = resize;
  const cursor = screen.getCursorScreenPoint();
  if (!resize.expanded) {
    if (Math.hypot(cursor.x - resize.origin.x, cursor.y - resize.origin.y) < 2) return;
    resize.expanded = true;
  }
  const { rect, guides } = surfaceResizeGeometry(resize, cursor);
  // 窗口 bounds 始终等于格子 bounds：原生窗口直接缩放到预览矩形，
  // 卡片本身仍然 inset:0 铺满窗口，不再需要“扩画布 + CSS 定位”的中间态。
  if (rect.x !== resize.lastRect?.x || rect.y !== resize.lastRect?.y
    || rect.width !== resize.lastRect?.width || rect.height !== resize.lastRect?.height) {
    win.setContentBounds(rect);
    resize.lastRect = rect;
  }
  // 对齐线画在独立的整屏 moveGuide 窗口上，跨出卡片也不会被裁掉。
  showMoveGuides(screen.getDisplayMatching(rect), guides);
}

function endSurfaceResize() {
  const resize = surfaceResize;
  if (!resize) return;
  const { win, item, kind, bounds, origin, expanded } = resize;
  surfaceResize = null;
  showMoveGuides(null, []);
  const cursor = screen.getCursorScreenPoint();
  const moved = expanded || Math.hypot(cursor.x - origin.x, cursor.y - origin.y) >= 2;
  const rect = moved ? surfaceResizeGeometry(resize, cursor).rect : bounds;
  if (expanded || rect.x !== bounds.x || rect.y !== bounds.y || rect.width !== bounds.width || rect.height !== bounds.height) {
    win.setContentBounds(rect);
  }
  win.webContents.send('cairn:resize-finished');
  const { x, y, width, height } = win.getContentBounds();
  if (item.x !== x || item.y !== y || item.w !== width || item.h !== height) {
    Object.assign(item, { x, y, w: width, h: height });
    persist();
  }
  if (item.collapsed) (kind === 'box' ? ensureBoxWindow : ensureWidgetWindow)(item);
}


function startCatPointerWatcher() {
  setInterval(() => {
    const point = toCatPixels(screen.getCursorScreenPoint());
    for (const surface of catSurfaces.values()) {
      const { win, pixels, display, hot } = surface;
      if (!win.isVisible()) continue;
      const x = (point.x - pixels.x) / catScale(display);
      const y = (point.y - pixels.y) / catScale(display);
      const inside = (rect, pad) => Boolean(rect)
        && x >= rect.left - pad && x <= rect.left + rect.width + pad
        && y >= rect.top - pad && y <= rect.top + rect.height + pad;
      const onScreen = catOverlap(point, 1, 1, pixels) > 0;
      const cat = catPresentation(surface);
      const position = { left: cat.x, top: cat.y, width: catWidth * cat.view.scale, height: 40 * cat.view.scale };
      const interactive = dragState ? dragState.surface === surface
        : onScreen && (inside(position, 18) || inside(hot?.cap, 10) || inside(hot?.menu, 6));
      if (interactive === surface.interactive) continue;
      surface.interactive = interactive;
      win.setIgnoreMouseEvents(!interactive, { forward: !interactive });
    }
  }, 30);
}

function runCmd(cmd) {
  if (cmd === 'ai') return aiService?.open();
  if (cmd === 'new-calendar') return addWidget('calendar');
  if (cmd === 'new-note') return addWidget('note');
  if (cmd === 'new-music') return addWidget('music');
  if (cmd === 'settings') return openSettingsWindow();
  if (cmd === 'quit') return quitApp();
  if (cmd === 'pet') return doPet();
  return undefined;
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

function setCatVisible(visible) {
  catVisible = visible;
  for (const { win } of catSurfaces.values()) {
    if (visible) win.showInactive();
    else win.hide();
  }
  refreshTrayMenu();
}

function toggleDesktopSurfaces() {
  boxesVisible = !(boxesVisible || catVisible);
  for (const win of [...boxWins.values(), ...widgetWins.values()]) {
    if (boxesVisible) win.showInactive();
    else win.hide();
  }
  setCatVisible(boxesVisible);
  clearTimeout(desktopHintTimer);
  desktopHint?.destroy();
  if (boxesVisible) return;

  const area = displayArea(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
  const width = 304;
  const height = 62;
  const hint = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + area.height - height - 30,
    width, height, frame: false, transparent: true, backgroundColor: '#00000000',
    hasShadow: false, skipTaskbar: true, focusable: false, resizable: false, show: false,
    alwaysOnTop: true, webPreferences: WIN_WEB_PREFS,
  });
  desktopHint = hint;
  hint.setIgnoreMouseEvents(true);
  hint.once('ready-to-show', () => {
    if (desktopHint !== hint) return;
    hint.showInactive();
    desktopHintTimer = setTimeout(() => hint.close(), 3400);
  });
  hint.on('closed', () => { if (desktopHint === hint) desktopHint = null; });
  loadSurface(hint, { surface: 'desktop-hint' });
}

function trayTemplate() {
  return [
    { label: '文件工作台…', click: () => aiService?.open() },
    { label: catVisible ? '隐藏小猫' : '显示小猫', click: () => setCatVisible(!catVisible) },
    {
      label: '新建',
      submenu: CREATE_ITEMS.map(({ key, label }) => ({ label, click: () => runCmd(key) })),
    },
    { label: '设置…', click: () => openSettingsWindow() },
    ...(process.platform === 'win32' ? [] : [{ type: 'separator' }, {
      label: '开机自启',
      type: 'checkbox',
      checked: autoStartState(),
      enabled: app.isPackaged,
      click: (item) => { setAutoStart(item.checked); refreshTrayMenu(); },
    }]),
    { type: 'separator' },
    { label: '退出 MIMICAT', click: () => quitApp() },
  ];
}

function refreshTrayMenu() {
  if (process.platform === 'win32') return;
  try { tray?.setContextMenu(Menu.buildFromTemplate(trayTemplate())); } catch { /* 忽略 */ }
}

function createTray() {
  const icon = loadIcon('assets/tray.png');
  if (TEST_MODE) {
    try {
      let menu = true;
      try { Menu.buildFromTemplate(trayTemplate()); } catch (error) { menu = String(error?.message ?? error); }
      fs.writeFileSync(path.join(os.tmpdir(), 'cairn-tray.json'), JSON.stringify({ ok: !icon.isEmpty(), menu }));
    } catch { /* 忽略 */ }
  }
  if (icon.isEmpty()) return;
  try {
    tray = new Tray(icon);
    tray.setToolTip('MIMICAT');
    if (process.platform === 'win32') {
      const open = () => tray.popUpContextMenu(Menu.buildFromTemplate(trayTemplate()), screen.getCursorScreenPoint());
      tray.on('click', open);
      tray.on('right-click', open);
    } else {
      tray.setContextMenu(Menu.buildFromTemplate(trayTemplate()));
      tray.on('click', () => setCatVisible(!catVisible));
    }
  } catch {
    // 某些 Linux 桌面没有托盘支持;猫猫右键菜单仍可用
    tray = null;
  }
}

/* ------------------------------------------------------------------ 桌面右键菜单 */

const DESKTOP_ROOTS = ['DesktopBackground', 'Directory\\Background'];
const DESKTOP_VERBS = [
  ['ai', '文件工作台…', '--ai'],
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
  removeDesktopMenu();
  const group = 'HKCU\\Software\\Classes\\DesktopBackground\\Shell\\MIMICAT';
  regAddDefault(group, 'MIMICAT');
  regAdd(group, 'MUIVerb', 'MIMICAT');
  regAdd(group, 'Icon', `"${exe}",0`);
  regAdd(group, 'SubCommands', '');
  for (const [key, label, arg] of DESKTOP_VERBS) {
    const verb = `${group}\\Shell\\${key}`;
    regAddDefault(verb, label);
    regAddDefault(`${verb}\\command`, `"${exe}" ${arg}`);
  }
}

function removeDesktopMenu() {
  if (process.platform !== 'win32') return;
  for (const root of DESKTOP_ROOTS) {
    try {
      execFileSync('reg.exe', ['delete', `HKCU\\Software\\Classes\\${root}\\Shell\\MIMICAT`, '/f'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* 忽略 */ }
  }
  for (const [key] of DESKTOP_VERBS) {
    try {
      execFileSync('reg.exe', ['delete', `HKCU\\Software\\Classes\\DesktopBackground\\Shell\\MIMICAT.${key}`, '/f'],
        { windowsHide: true, stdio: 'ignore' });
    } catch { /* 旧版可能尚未注册 */ }
  }
}

/* ------------------------------------------------------------------ 系统正在播放的音乐 */

function stopMediaWatcher() {
  clearTimeout(mediaRestart);
  clearInterval(mediaTimer);
  mediaRestart = null;
  mediaTimer = null;
  const child = mediaProc;
  mediaProc = null;
  try { child?.kill(); } catch { /* 忽略 */ }
  if (!mediaState) return;
  mediaState = null;
  broadcastMedia();
}

function broadcastMedia() {
  for (const widget of store.widgets) {
    if (widget.type !== 'music') continue;
    const win = widgetWins.get(widget.id);
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('cairn:media', mediaState);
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


function startDesktopInput() {
  if (process.platform !== 'win32' || SHOT_DIR || quitting || desktopInput) return;
  const script = mediaScriptPath('desktop-input.ps1');
  const launch = (flags, onLine) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script, ...flags], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) onLine(line);
    });
    return child;
  };
  const child = launch(TEST_MODE ? ['-ReleaseOnly'] : [], (line) => {
    if (line.startsWith('file-hit ')) updateFilePreview(line.slice(9));
    if (line.startsWith('file-up ')) {
      const [, x, y, hit] = line.split(' ');
      const point = screen.screenToDipPoint({ x: Number(x), y: Number(y) });
      lastFileRelease = { point, hit, at: Date.now() };
      const win = boxWins.get(fileGesture?.id);
      if (win) {
        const bounds = win.getContentBounds();
        win.webContents.send('cairn:file-release', { x: point.x - bounds.x, y: point.y - bounds.y });
      }
    }
    if (line === 'left-up') endFilePreview();
    if (line === 'desktop-double-click') toggleDesktopSurfaces();
    if (line !== 'left-up') return;
    const activeCat = dragState;
    const activeResize = surfaceResize;
    const activeMove = drag;
    if (!activeCat && !activeResize && !activeMove) return;
    setTimeout(() => {
      if (activeCat && dragState === activeCat) finishCatDrag();
      if (activeResize && surfaceResize === activeResize) endSurfaceResize();
      if (activeMove && drag === activeMove) endWindowDrag();
    }, 70);
  });
  desktopInput = child;
  const restart = () => {
    if (desktopInput !== child) return;
    desktopInput = null;
    if (quitting) return;
    if (drag) endWindowDrag();
    if (surfaceResize) endSurfaceResize();
    setTimeout(startDesktopInput, 2000);
  };
  child.on('error', restart);
  child.on('exit', restart);
  child.stdin.on('error', () => {});
}

function prepareFilePreview() {
  filePreview = new BrowserWindow({
    width: 205, height: 46, frame: false, transparent: true, show: false, focusable: false,
    skipTaskbar: true, hasShadow: false, resizable: false, alwaysOnTop: true, webPreferences: WIN_WEB_PREFS,
  });
  filePreview.setIgnoreMouseEvents(true);
  filePreview.setAlwaysOnTop(true, 'screen-saver');
  loadSurface(filePreview, { surface: 'file-preview' });
}

function clearDropSlot(targetId) {
  if (!fileGesture) return;
  const id = targetId ?? fileGesture.target;
  if (id) boxWins.get(id)?.webContents.send('cairn:drop-slot', null);
  fileGesture.slot = null;
  fileGesture.slotPoint = null;
}

function endFilePreview() {
  if (!fileGesture) return;
  if (fileGesture.slot && Date.now() - fileGesture.slot.at < 2500) lastDropSlot = fileGesture.slot;
  clearDropSlot();
  highlightDropTarget(null);
  fileGesture = null;
  desktopInput?.stdin.write('stop-files\n');
  if (!filePreview?.isDestroyed()) filePreview?.hide();
}

function highlightDropTarget(id) {
  if (!fileGesture || fileGesture.target === id) return;
  const previous = fileGesture.target;
  if (OVERLAY_MODE) {
    if (previous) boxWins.get(previous)?.webContents.send('cairn:drop-highlight', { boxId: previous, active: false });
    if (id) boxWins.get(id)?.webContents.send('cairn:drop-highlight', { boxId: id, active: true });
  } else {
    boxWins.get(previous)?.webContents.send('cairn:drop-highlight', false);
    if (previous && previous !== id) boxWins.get(previous)?.webContents.send('cairn:drop-slot', null);
    if (previous && previous !== id) {
      fileGesture.slot = null;
      fileGesture.slotPoint = null;
    }
    boxWins.get(id)?.webContents.send('cairn:drop-highlight', true);
  }
  fileGesture.target = id;
}

/** 把光标在目标格子里的局部坐标发过去,让目标窗口自己算插入位置并画插入线。 */
function pushDropSlot(target, point) {
  if (!fileGesture || !target?.id || target.id === fileGesture.id) return;
  const win = boxWins.get(target.id);
  if (!win || win.isDestroyed()) return;
  const bounds = win.getContentBounds();
  const local = {
    boxId: target.id,
    x: Math.round(point.x - bounds.x),
    y: Math.round(point.y - bounds.y),
    count: fileGesture.count,
  };
  const last = fileGesture.slotPoint;
  if (last && Math.hypot(local.x - last.x, local.y - last.y) < 3) return;
  fileGesture.slotPoint = local;
  win.webContents.send('cairn:drop-slot', local);
}

function updateFilePreview(hit) {
  if (!fileGesture || !filePreview || filePreview.isDestroyed()) return;
  const owner = boxWins.get(fileGesture.id);
  if (!owner || owner.isDestroyed()) { endFilePreview(); return; }
  const point = screen.getCursorScreenPoint();
  const target = targetForHandle(hit);
  const inside = target?.id === fileGesture.id;
  highlightDropTarget(inside ? null : target?.id);
  if (inside) {
    clearDropSlot();
    filePreview.hide();
    return;
  }
  if (target?.id) pushDropSlot(target, point);
  const label = target?.id ? '移入' + store.boxes.find(b => b.id === target.id)?.name
    : target ? '移到桌面' : '无法放在这里';
  const area = screen.getDisplayNearestPoint(point).workArea;
  const x = point.x + 220 <= area.x + area.width ? point.x + 15 : point.x - 220;
  const y = point.y + 62 <= area.y + area.height ? point.y + 16 : point.y - 62;
  filePreview.setPosition(x, y);
  if (label !== fileGesture.label || !filePreview.isVisible()) {
    fileGesture.label = label;
    filePreview.webContents.send('cairn:file-preview', { name: fileGesture.name, icon: fileGesture.icon, label });
    filePreview.showInactive();
  }
}

function boxAtDipPoint(dip) {
  for (let index = store.boxes.length - 1; index >= 0; index -= 1) {
    const box = store.boxes[index];
    const height = box.collapsed ? 36 : Math.max(BOX_MIN_HEIGHT, Number(box.h) || 320);
    if (dip.x >= box.x && dip.x <= box.x + box.w && dip.y >= box.y && dip.y <= box.y + height) {
      return { id: box.id, directory: boxDir(box.id) };
    }
  }
  return null;
}

function boxAtScreenPoint(point) {
  return boxAtDipPoint(screen.screenToDipPoint({ x: Math.round(point.x), y: Math.round(point.y) }));
}

function targetForHandle(hit) {
  if (OVERLAY_MODE && overlayWin && !overlayWin.isDestroyed()
      && hit === overlayWin.getNativeWindowHandle().readBigUInt64LE(0).toString()) {
    return boxAtDipPoint(screen.getCursorScreenPoint());
  }
  if (hit === 'desktop') return { directory: app.getPath('desktop') };
  for (const [id, win] of boxWins) {
    if (win.isVisible() && win.getNativeWindowHandle().readBigUInt64LE(0).toString() === hit) {
      return { id, directory: boxDir(id) };
    }
  }
  return null;
}

async function fileDropTarget(point) {
  if (OVERLAY_MODE) return boxAtDipPoint(point);
  if (process.platform === 'win32') {
    const { x, y } = toCatPixels(point);
    const hit = await new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', mediaScriptPath('desktop-input.ps1'), '-Probe', '-X', String(x), '-Y', String(y)],
      { windowsHide: true, timeout: 4000 }, (error, output) => resolve(error ? '' : output.trim()));
    });
    return targetForHandle(hit);
  }
  for (const [id, win] of boxWins) {
    if (win.isVisible() && catOverlap(point, 1, 1, win.getBounds())) return { id, directory: boxDir(id) };
  }
  return null;
}


function startMediaWatcher() {
  const enabled = !quitting && !TEST_MODE && !SHOT_DIR
    && store.widgets.some((widget) => widget.type === 'music');
  if (!enabled) { stopMediaWatcher(); return; }
  if (mediaProc || mediaTimer || mediaRestart) return;
  if (process.platform === 'win32') {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', mediaScriptPath('media-win.ps1')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    mediaProc = child;
    let pending = '';
    let smtcMedia = null;
    let logTimeline;
    let readingLog = false;
    const readLog = createNetEaseTimelineReader();
    const needsLog = () => smtcMedia?.title && isNetEaseSession(smtcMedia) && !hasPlaybackPosition(smtcMedia)
      && store.widgets.some((widget) => widget.type === 'music');
    const publish = () => {
      mediaState = sampleMedia(withNetEaseTimeline(smtcMedia, logTimeline), mediaState);
      broadcastMedia();
    };
    const pollLog = async () => {
      if (mediaProc !== child || readingLog || !needsLog()) return;
      readingLog = true;
      try {
        const next = await readLog();
        if (mediaProc !== child || next === logTimeline) return;
        logTimeline = next;
        if (needsLog()) publish();
      } finally {
        readingLog = false;
      }
    };
    mediaTimer = setInterval(pollLog, 250);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (mediaProc !== child) return;
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) {
        try {
          smtcMedia = JSON.parse(line);
          if (!needsLog() || logTimeline !== undefined) publish();
          if (needsLog()) void pollLog();
        } catch { /* 忽略非 JSON 输出 */ }
      }
    });
    const retry = () => {
      if (mediaProc !== child) return;
      stopMediaWatcher();
      mediaRestart = setTimeout(() => {
        mediaRestart = null;
        startMediaWatcher();
      }, 4000);
    };
    child.on('error', retry);
    child.on('exit', retry);
    return;
  }
  if (process.platform === 'linux') {
    const has = spawnSync('playerctl', ['--version'], { timeout: 2000 });
    if (has.status !== 0) return;
    const poll = () => {
      execFile('playerctl', ['metadata', '--format',
        '{{playerName}}\t{{title}}\t{{artist}}\t{{status}}\t{{position}}\t{{mpris:length}}'],
      { timeout: 2000, encoding: 'utf8' }, (error, output) => {
        if (!mediaTimer) return;
        const [app, title, artist, status, pos, len] = (error ? '' : output.trim()).split('\t');
        const end = Number(len || 0) / 1e6;
        mediaState = sampleMedia(title ? { app, title, artist, status, position: Number(pos || 0) / 1e6,
          start: 0, end, seekMin: 0, seekMax: end, canSeek: end > 0,
          canPrev: true, canNext: true, canToggle: true } : null, mediaState);
        broadcastMedia();
      });
    };
    mediaTimer = setInterval(poll, 2500);
    poll();
  }
}

function controlMedia(action, source, position, track) {
  if (!['next', 'prev', 'toggle', 'seek'].includes(action) || !source || mediaState?.app !== source) return false;
  if (action === 'seek' && (!mediaState.canSeek || !Number.isFinite(position) ||
      position < mediaState.seekMin || position > mediaState.seekMax ||
      mediaState.title !== track?.title || mediaState.artist !== track?.artist || mediaState.album !== track?.album)) return false;
  if (process.platform === 'win32') {
    const seekArgs = action === 'seek' ? ['-PositionTicks', String(Math.round(position * 1e7))] : [];
    return new Promise((resolve) => execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', mediaScriptPath('media-control.ps1'), '-Action', action, '-Source', source, ...seekArgs,
    ], { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (error, output) => resolve(!error && output.trim() === 'ok')));
  }
  if (process.platform === 'linux') {
    const cmd = { next: ['next'], prev: ['previous'], toggle: ['play-pause'], seek: ['position', String(position)] };
    return new Promise((resolve) => execFile('playerctl', ['--player', source, ...cmd[action]],
      { timeout: 3000 }, (error) => resolve(!error)));
  }
  return false;
}


function quitApp() {
  quitting = true;
  if (activityTimer) clearInterval(activityTimer);
  if (reminderTimer) clearInterval(reminderTimer);
  for (const w of allWins()) { try { w.destroy(); } catch { /* 忽略 */ } }
  app.quit();
}

/* 命中/拖动:每窗口原生,见上方窗口管理 */


/* ------------------------------------------------------------------ 活动采样 */

/**
 * 不用键盘钩子:只读系统的"空闲秒数"。
 * 每 500ms 采样一次,如果还是 0,说明这半秒里有人动过手 —— 就发一次 pulse。
 * 打气气泡、情绪都建立在这个 pulse 上。
 */
function startActivitySampler() {
  let last = 0;
  activityTimer = setInterval(() => {
    if (!catWin || catWin.isDestroyed()) return;
    let idle = 0;
    try { idle = powerMonitor.getSystemIdleTime(); } catch { return; }
    if (idle !== 0) return;
    const now = Date.now();
    if (now - last < 700) return;
    last = now;
    for (const { win } of catSurfaces.values()) win.webContents.send('cairn:activity');
  }, 500);
}

/* ------------------------------------------------------------------ 提醒 */

const REMINDER_GRACE = 60 * 60 * 1000;

/** 便签提醒 + 日历日程里带时间的条目,都从 store 里现算,不另存一份。 */
function dueReminders() {
  const out = [];
  for (const widget of store.widgets) {
    if (widget.type === 'note') {
      for (const reminder of widget.data?.reminders ?? []) {
        if (!reminder || reminder.done || reminder.firedAt) continue;
        const at = Number(reminder.at);
        if (Number.isFinite(at)) out.push({ widget, reminder, at, title: '便签提醒', text: String(reminder.text || '该做这件事了') });
      }
    } else if (widget.type === 'calendar') {
      const events = widget.data?.events;
      if (!events || typeof events !== 'object') continue;
      for (const [date, list] of Object.entries(events)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(list)) continue;
        for (const event of list) {
          if (!event || event.done || event.firedAt) continue;
          const time = /^\d{2}:\d{2}$/.test(event.time || '') ? event.time : '09:00';
          const at = new Date(`${date}T${time}:00`).getTime();
          if (Number.isFinite(at)) out.push({ widget, reminder: event, at, title: '日程提醒', text: `${time} ${event.text || ''}`.trim() });
        }
      }
    }
  }
  return out;
}

function fireDueReminders() {
  if (!store || quitting) return;
  const now = Date.now();
  let changed = false;
  for (const entry of dueReminders()) {
    if (entry.at > now) continue;
    entry.reminder.firedAt = now;
    changed = true;
    if (now - entry.at > REMINDER_GRACE) continue;
    try {
      if (Notification.isSupported()) {
        const note = new Notification({ title: `MIMICAT · ${entry.title}`, body: entry.text });
        note.on('click', () => {
          const win = widgetWins.get(entry.widget.id);
          if (win && !win.isDestroyed()) { win.showInactive(); win.focus(); }
        });
        note.show();
      }
    } catch { /* 系统通知不可用时仍然冒猫猫气泡 */ }
    notify(`⏰ ${entry.text}`);
  }
  if (!changed) return;
  try { writeStore(store); } catch { /* 忽略 */ }
  broadcastStore();
}

function startReminderWatcher() {
  if (TEST_MODE || SHOT_DIR) return;
  clearInterval(reminderTimer);
  reminderTimer = setInterval(fireDueReminders, 15_000);
  setTimeout(fireDueReminders, 2500);
}

/* ------------------------------------------------------------------ IPC */

function registerIpc() {
  aiService?.registerIpc();
  ipcMain.handle('cairn:load', () => store || readStore());
  ipcMain.handle('cairn:info', () => ({
    packaged: app.isPackaged,
    desktopMenuAvailable: process.platform === 'win32' && app.isPackaged && !TEST_MODE && !SHOT_DIR,
    version: app.getVersion(),
    autoStart: autoStartState(),
  }));
  ipcMain.handle('cairn:patch-box', (_e, id, patch) => patchBox(id, patch));
  ipcMain.handle('cairn:patch-widget', (_e, id, patch) => patchWidget(id, patch));
  ipcMain.handle('cairn:patch-settings', (_e, patch) => patchSettings(patch));
  ipcMain.handle('cairn:add-box', (_e, at) => addBox(at));
  ipcMain.handle('cairn:add-widget', (_e, type, at) => addWidget(type, at));
  ipcMain.handle('cairn:remove-widget', (_e, id) => removeWidget(id));
  ipcMain.handle('cairn:pet', () => { doPet(); return store.pets; });
  ipcMain.handle('cairn:debug-hot', ({ sender }) => ({
    hotCat: catSurfaceFor(sender)?.hot,
    catInteractive: catSurfaceFor(sender)?.interactive,
    cursor: screen.getCursorScreenPoint(),
    catBounds: catSurfaceFor(sender)?.win.getBounds(),
  }));
  ipcMain.on('cairn:hot', ({ sender }, payload) => {
    const surface = catSurfaceFor(sender);
    if (surface && payload?.surface === 'cat') surface.hot = payload;
  });
  ipcMain.handle('cairn:display', (event) => {
    try {
      const surface = catSurfaceFor(event.sender);
      if (surface) return catPresentation(surface);
      const w = BrowserWindow.fromWebContents(event.sender);
      if (w && !w.isDestroyed()) {
        const display = screen.getDisplayMatching(w.getBounds());
        return displayArea(display);
      }
    } catch { /* 忽略 */ }
    return currentArea();
  });
  ipcMain.on('cairn:drag-start', (event, payload) => {
    const surface = catSurfaceFor(event.sender);
    if (!surface || dragState) return;
    const scale = catScale(surface.display);
    const point = Number.isFinite(payload?.x) && Number.isFinite(payload?.y)
      ? { x: Math.round(surface.pixels.x + payload.x * scale), y: Math.round(surface.pixels.y + payload.y * scale) }
      : toCatPixels(screen.getCursorScreenPoint());
    const current = toCatPixels(screen.getCursorScreenPoint());
    const width = Number(payload?.width);
    if (Number.isFinite(width) && width > 0) catWidth = width;
    dragState = {
      surface,
      grab: { x: point.x - catPoint.x, y: point.y - catPoint.y },
      start: point,
      armed: Math.hypot(current.x - point.x, current.y - point.y) <= 3 * catDesktopScale(),
      moved: false,
    };
  });
  ipcMain.on('cairn:drag-motion', ({ sender }) => {
    if (dragState?.surface.win.webContents === sender) dragState.armed = true;
  });
  ipcMain.handle('cairn:drag-end', (event) => {
    if (dragState?.surface.win.webContents !== event.sender) return false;
    return finishCatDrag();
  });
  ipcMain.handle('cairn:reset-pets', () => {
    store.pets.day = dayKey();
    store.pets.today = 0;
    try { writeStore(store); } catch { /* 忽略 */ }
    broadcastStore();
    return store.pets;
  });
  ipcMain.on('cairn:cat-hot', (_e, rect) => { catHot = rect && typeof rect === 'object' ? rect : null; });
  ipcMain.on('cairn:win-drag-start', (event, kind, id, press) => startWindowDrag(event, kind, id, press));
  ipcMain.on('cairn:win-drag-end', ({ sender }) => {
    if (drag && !drag.win.isDestroyed() && drag.win.webContents === sender) endWindowDrag();
  });
  ipcMain.handle('cairn:move-guide-state', ({ sender }) => moveGuide?.win.webContents === sender ? moveGuide.lines : []);
  ipcMain.on('cairn:surface-resize-start', ({ sender }, kind, id, corner, press) => startSurfaceResize(sender, kind, id, corner, press));
  ipcMain.on('cairn:surface-resize-end', ({ sender }) => {
    if (surfaceResize?.win.webContents === sender) endSurfaceResize();
  });
  ipcMain.on('cairn:cat-menu', ({ sender }, point) => {
    const surface = catSurfaceFor(sender);
    if (surface) showCatMenu(surface.win, point);
  });
  ipcMain.on('cairn:open-ai', (event, files) => {
    if (!Array.isArray(files) || !files.length) { aiService?.open(); return; }
    if (!settings.aiOnFileDrag || !Array.from(catSurfaces.values()).some(({win}) => !win.isDestroyed() && win.webContents === event.sender)) return;
    aiService?.selectFiles(files);
  });
  ipcMain.on('cairn:open-settings', () => openSettingsWindow());
  ipcMain.on('cairn:close-settings', () => closeSettingsWindow());
  ipcMain.on('cairn:settings-resize', (event, height) => {
    if (!settingsWin || settingsWin.isDestroyed() || settingsWin.webContents !== event.sender) return;
    const bounds = settingsWin.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const next = Math.round(Math.max(380, Math.min(Number(height) || 620, 760, area.height - 40)));
    if (Math.abs(bounds.height - next) < 2) return;
    const y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - next);
    settingsWin.setBounds({ x: bounds.x, y, width: bounds.width, height: next });
  });

  ipcMain.handle('cairn:autostart', () => autoStartState());
  ipcMain.handle('cairn:set-autostart', (_e, on) => {
    const next = setAutoStart(on);
    refreshTrayMenu();
    return next;
  });

  /* 旧收纳格的文件接口不能被工作台、模型或设置页用来绕过文件库权限。 */
  const handleBoxFile = (channel, handler) => {
    ipcMain.handle(channel, (event, ...args) => {
      const sender = [...boxWins.values(), overlayWin].find(w => w && !w.isDestroyed() && w.webContents === event.sender);
      if (!sender) return { ok: false, error: '未授权的文件操作' };
      return handler(event, ...args);
    });
  };
  handleBoxFile('cairn:box-create', (_e, id) => {
    try { fs.mkdirSync(boxDir(id), { recursive: true }); return true; } catch { return false; }
  });

  handleBoxFile('cairn:box-files', (_e, id) => boxFiles(id));

  ipcMain.on('cairn:file-preview-start', ({sender}, id, name, icon, count) => {
    if (boxWins.get(id)?.webContents !== sender) return;
    endFilePreview();
    lastDropSlot = null;
    fileGesture = {
      id,
      name,
      icon,
      count: Math.max(1, Number(count) || 1),
      target: null,
      slot: null,
      slotPoint: null,
      label: '',
    };
    desktopInput?.stdin.write('track-files\n');
  });
  ipcMain.on('cairn:file-preview-stop', ({sender}) => {
    if (fileGesture && boxWins.get(fileGesture.id)?.webContents === sender) endFilePreview();
  });

  ipcMain.on('cairn:drop-slot', ({ sender }, payload) => {
    if (!fileGesture) return;
    const id = (payload && typeof payload.boxId === 'string' && boxWins.get(payload.boxId)?.webContents === sender)
      ? payload.boxId
      : [...boxWins].find(([, win]) => !win.isDestroyed() && win.webContents === sender)?.[0];
    if (!id || fileGesture.target !== id) return;
    if (!payload || typeof payload !== 'object') { fileGesture.slot = null; return; }
    const order = Array.isArray(payload.order) ? payload.order.filter((p) => typeof p === 'string') : [];
    const index = Math.max(0, Math.min(Math.round(Number(payload.index) || 0), order.length));
    fileGesture.slot = { boxId: id, index, order, at: Date.now() };
  });

  ipcMain.handle('cairn:box-drop-out', async ({ sender }, id, names, release) => {
    const source = boxWins.get(String(id));
    if (!source || source.webContents !== sender || !Array.isArray(names)) return { ok: false };
    const bounds = source.getContentBounds();
    const point = release && Number.isFinite(release.x) && Number.isFinite(release.y)
      ? { x: Math.round(bounds.x + release.x), y: Math.round(bounds.y + release.y) } : screen.getCursorScreenPoint();
    if (desktopInput && (!lastFileRelease || Date.now() - lastFileRelease.at > 250)) {
      await new Promise(resolve => setTimeout(resolve, 35));
    }
    const cached = lastFileRelease;
    const target = cached && Date.now() - cached.at < 300 &&
      Math.hypot(point.x - cached.point.x, point.y - cached.point.y) < 5
      ? targetForHandle(cached.hit) : await fileDropTarget(point);
    if (!target || target.id === id) return { ok: false };
    const sourceDir = path.resolve(boxDir(id));
    const slot = target.id && lastDropSlot && lastDropSlot.boxId === target.id
      && Date.now() - lastDropSlot.at < 2500 ? lastDropSlot : null;
    lastDropSlot = null;
    let moved = 0;
    let failed = 0;
    const movedPaths = [];
    const movedSources = [];
    for (const file of new Set(names)) {
      if (typeof file !== 'string' || path.dirname(path.resolve(file)) !== sourceDir) continue;
      try {
        movedPaths.push(moveInto(file, target.directory));
        movedSources.push(file);
        moved += 1;
      } catch { failed += 1; }
    }
    if (moved) {
      source.webContents.send('cairn:files-hint', { boxId: id, added: [], removed: movedSources });
      if (target.id) {
        boxWins.get(target.id)?.webContents.send('cairn:files-hint', { boxId: target.id, added: movedPaths, removed: [] });
      }
    }
    if (moved && target.id) {
      const targetBox = store.boxes.find((box) => box.id === target.id);
      if (targetBox) {
        const dir = path.resolve(target.directory);
        const movedSet = new Set(movedPaths);
        const seen = new Set();
        const existing = [];
        const add = (item) => {
          const resolved = path.resolve(item);
          if (path.dirname(resolved) !== dir || !fs.existsSync(resolved) || seen.has(resolved) || movedSet.has(resolved)) return;
          seen.add(resolved);
          existing.push(resolved);
        };
        for (const item of (slot?.order?.length ? slot.order : targetBox.fileOrder) || []) add(item);
        try { for (const name of fs.readdirSync(dir)) add(path.join(dir, name)); } catch { /* 忽略 */ }
        const at = slot ? Math.max(0, Math.min(slot.index, existing.length)) : existing.length;
        targetBox.fileOrder = insertFileOrder(existing, movedPaths, at);
        targetBox.sortKey = 'manual';
        persist();
        broadcastStore();
      }
      boxWins.get(target.id)?.webContents.send('cairn:box-files-changed');
    }
    return { ok: moved > 0, failed, target: target.id };
  });

  handleBoxFile('cairn:box-add', (_e, id, paths) => addPathsToBox(id, paths));

  handleBoxFile('cairn:box-open', (_e, p) => shell.openPath(String(p ?? '')));
  handleBoxFile('cairn:box-reveal', (_e, id) => shell.openPath(boxDir(id)));

  handleBoxFile('cairn:box-restore', async (_e, id, p) => {
    try {
      moveInto(String(p), app.getPath('desktop'));
      return { ok: true, files: await boxFiles(id) };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error), files: await boxFiles(id) };
    }
  });

  handleBoxFile('cairn:box-trash', async (_e, p) => {
    try { await shell.trashItem(String(p)); } catch { /* 忽略 */ }
    return true;
  });

  handleBoxFile('cairn:box-file-menu', async (event, id, p) => {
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
      menu.popup({ window: BrowserWindow.fromWebContents(event.sender) || catWin, callback: () => finish('dismissed') });
    });
  });

  handleBoxFile('cairn:box-drag-out', async (event, p) => {
    try {
      const filePath = String(p ?? '');
      if (!fs.existsSync(filePath)) return false;
      const icon = await app.getFileIcon(filePath, { size: 'normal' });
      BrowserWindow.fromWebContents(event.sender)?.webContents.startDrag({ file: filePath, icon });
      return true;
    } catch {
      return false;
    }
  });

  handleBoxFile('cairn:box-move', async (_e, fromId, toId, p) => {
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

  handleBoxFile('cairn:box-rename', async (_e, p, name) => {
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

  handleBoxFile('cairn:box-show', (_e, p) => {
    try { shell.showItemInFolder(String(p ?? '')); return true; } catch { return false; }
  });

  ipcMain.handle('cairn:widget-pick-audio', async (event) => {
    try {
      const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender) || catWin, {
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

  ipcMain.handle('cairn:widget-lyrics', ({ sender }, id) => {
    const widget = store.widgets.find((item) => item.id === id && item.type === 'music');
    const file = widget?.data?.path;
    if (widgetWins.get(id)?.webContents !== sender || typeof file !== 'string' ||
        !path.isAbsolute(file) || !Object.hasOwn(MEDIA_TYPES, path.extname(file).toLowerCase())) return [];
    return readLyrics(file);
  });

  ipcMain.handle('cairn:box-menu', ({ sender }, id, point) => {
    const win = boxWins.get(id);
    const box = store.boxes.find((item) => item.id === id);
    if (!box || !win || win.isDestroyed() || win.webContents !== sender) return null;
    const view = box.viewMode === 'list' ? 'list' : box.iconSize;
    return popupMenu(win, [
      createMenuItem,
      { key: 'view', label: '查看', children: BOX_VIEW_ITEMS.map(({ key, label }) => ({
        key: `view-${key}`, label, checked: view === key,
      })) },
      { key: 'sort', label: '排序方式', children: BOX_SORT_ITEMS.map(({ key, label }) => ({
        key: `sort-${key}`, label, checked: box.sortKey === key,
      })) },
      { key: 'system', label: '系统图标', children: SYSTEM_ICON_ITEMS.map(({ key, label }) => ({
        key: `system-${key}`, label,
      })) },
      { key: 'sep', divider: true },
      { key: 'rename', label: '重命名' },
      { key: 'reveal', label: '打开文件夹' },
      { key: 'remove', label: '解散收纳格', danger: true },
    ], point);
  });

  ipcMain.handle('cairn:box-content-menu', ({ sender }, items, point) => {
    const win = BrowserWindow.fromWebContents(sender);
    if (!win || ![...boxWins.values()].includes(win) || !Array.isArray(items) || !items.length) return null;
    return popupMenu(win, items, point);
  });

  ipcMain.handle('cairn:widget-menu', ({ sender }, id, point) => {
    const win = widgetWins.get(id);
    const widget = store.widgets.find((item) => item.id === id);
    if (!widget || !win || win.isDestroyed() || win.webContents !== sender) return null;
    return popupMenu(win, [
      createMenuItem,
      { key: 'sep', divider: true },
      { key: 'rename', label: '重命名' },
      ...(widget.type === 'music' ? [{ key: 'pick-audio', label: '选择音乐' }] : []),
      { key: 'remove', label: '删除', danger: true },
    ], point);
  });

  ipcMain.handle('cairn:box-remove', async (event, id) => {
    const owner = boxWins.get(id);
    if (!owner || owner.webContents !== event.sender) return 'cancelled';
    const dir = boxDir(id);
    owner.setAlwaysOnTop(true);
    owner.focus();
    try {
      const { response } = await dialog.showMessageBox(owner, {
        type: 'question', buttons: ['取消', '解散格子'], defaultId: 0, cancelId: 0, noLink: true,
        message: '确定解散这个收纳格吗？',
        detail: '格子内的文件会移回桌面，可能打乱当前桌面的图标布局。',
      });
      if (response !== 1) return 'cancelled';
      if (fs.existsSync(dir)) {
        for (const name of fs.readdirSync(dir)) moveInto(path.join(dir, name), app.getPath('desktop'));
        fs.rmdirSync(dir);
      }
      removeBox(id);
      return 'removed';
    } catch (error) {
      if (!owner.isDestroyed()) await dialog.showMessageBox(owner, {
        type: 'error', message: '未能完成解散，格子已保留', detail: error.message,
      });
      if (!owner.isDestroyed()) owner.webContents.send('cairn:box-files-changed');
      return 'failed';
    } finally {
      if (!owner.isDestroyed()) {
        owner.setAlwaysOnTop(false);
        if (process.platform === 'win32') scheduleZDesktop(0);
      }
    }
  });

  ipcMain.on('cairn:quit', () => quitApp());

  ipcMain.handle('cairn:set-desktop-menu', (event, on) => {
    if (process.platform !== 'win32' || !app.isPackaged || TEST_MODE || SHOT_DIR || event.sender !== settingsWin?.webContents) return false;
    if (on) installDesktopMenu();
    else removeDesktopMenu();
    patchSettings({ desktopMenu: Boolean(on) });
    return Boolean(on);
  });

  ipcMain.handle('cairn:media-state', () => mediaState);
  ipcMain.handle('cairn:native-drop-status', () => ({ loaded: Boolean(deskDrop), targets: deskDropHwnds.size }));
  ipcMain.handle('cairn:system-icons', () => systemIconMap());
  ipcMain.handle('cairn:open-system-icon', (_e, kind) => {
    const item = SYSTEM_ICON_ITEMS.find((entry) => entry.key === String(kind));
    if (!item || process.platform !== 'win32') return false;
    try {
      spawn('explorer.exe', [item.shell], { detached: true, stdio: 'ignore' }).unref();
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('cairn:open-music-app', (_e, key) => openMusicApp(String(key || '')));
  ipcMain.handle('cairn:media-lyrics', ({ sender }, id, trackKey) => {
    if (widgetWins.get(id)?.webContents !== sender || !mediaState || mediaTrackKey(mediaState) !== trackKey) {
      return { status: 'skipped' };
    }
    if (!store.widgets.some((w) => w.id === id && w.type === 'music' && w.data?.onlineLyrics === true)) return { status: 'skipped' };
    return getNetEaseLyrics(mediaState);
  });
  ipcMain.handle('cairn:align-lyrics', ({ sender }, id, trackKey, position) => {
    if (widgetWins.get(id)?.webContents !== sender || !mediaState || mediaTrackKey(mediaState) !== trackKey) return false;
    const aligned = alignObservedMedia(mediaState, position);
    if (!aligned) return false;
    mediaState = aligned;
    broadcastMedia();
    return true;
  });
  ipcMain.handle('cairn:media-control', (_e, action, source, position, track) => controlMedia(action, source, position, track));

  if (TEST_MODE) {
    ipcMain.on('cairn:debug-note', (_e, note) => {
      try {
        fs.appendFileSync(path.join(os.tmpdir(), 'cairn-notes.log'), `${Date.now()} ${String(note)}\n`);
      } catch { /* 忽略 */ }
    });

  }
}

/* ------------------------------------------------------------------ 截图模式 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runShots() {
  const shot = async (name, target) => {
    try {
      if (!target || target.isDestroyed()) return;
      const image = await target.webContents.capturePage();
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      fs.writeFileSync(path.join(SHOT_DIR, name), image.toPNG());
    } catch { /* 忽略 */ }
  };
  const waitFor = async (target, expression, tries = 40) => {
    for (let i = 0; i < tries; i += 1) {
      try {
        if (target && !target.isDestroyed() && await target.webContents.executeJavaScript(expression, true)) return true;
      } catch { /* 忽略 */ }
      await sleep(250);
    }
    return false;
  };

  await waitFor(catWin, "!!document.querySelector('.crn-cap')");
  await sleep(600);
  await shot('01-capsule.png', catWin);
  try { await catWin.webContents.executeJavaScript('window.__cairnShot?.pet()', true); } catch { /* 忽略 */ }
  await sleep(500);
  await shot('02-pet.png', catWin);

  // 原生菜单不在页面里,04 先用猫窗口占位;菜单截图后续用桌面抓取补。
  await shot('04-menu.png', catWin);

  patchSettings({ catTheme: 'calico' });
  await sleep(800);
  await shot('05-calico.png', catWin);

  openSettingsWindow();
  for (let i = 0; i < 20 && !settingsWin; i += 1) await sleep(150);
  await waitFor(settingsWin, "!!document.querySelector('.set-page, .crn-modal, .set-tabs')", 20);
  await sleep(600);
  await shot('06-settings.png', settingsWin);

  if (aiService) {
    const aiWin = aiService.open();
    await waitFor(aiWin, "!!document.querySelector('.ai-float')", 60);
    await sleep(700);
    await shot('07-ai-welcome.png', aiWin);
    aiService.startRun('帮我整理一下桌面,先给我看看方案。');
    await waitFor(aiWin, "!!document.querySelector('.ai-plan')", 100);
    await sleep(600);
    await shot('08-ai-plan.png', aiWin);

    try {
      await aiWin.webContents.executeJavaScript('window.cairn.aiClear()', true);
      await sleep(400);
      aiService.startRun('帮我找「报价」');
      await waitFor(aiWin, "!!document.querySelector('.ai-file')", 100);
      await sleep(400);
      await shot('09-ai-find.png', aiWin);

      await aiWin.webContents.executeJavaScript(`(() => {
        const dt = new DataTransfer();
        dt.items.add(new File(['demo'], '截图-2026.png'));
        document.querySelector('.ai-float')?.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }));
        return true;
      })()`, true);
      await sleep(260);
      await shot('10-ai-drop.png', aiWin);

      try {
        await aiWin.webContents.executeJavaScript("window.cairn.aiClear()", true);
        await aiWin.webContents.executeJavaScript(`(() => {
          const dt = new DataTransfer();
          document.querySelector('.ai-float')?.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: dt }));
          return true;
        })()`, true);
        aiService.approveLibrary();
        const desktopDir = app.getPath('desktop');
        const paths = ['桌面截图-2026-12-01.png', '猫咪照片.png', '报价单-2026.pdf', 'Setup-Old-2019.exe', '产品说明.md']
          .map((name) => path.join(desktopDir, name))
          .filter((target) => fs.existsSync(target));
        await aiService.classify(paths);
        await waitFor(aiWin, "!!document.querySelector('.ai-plan')", 100);
        await sleep(500);
        await shot('11-ai-classify.png', aiWin);
      } catch { /* 忽略 */ }
    } catch { /* 忽略 */ }
  }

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
    const cmd = launchCmd(argv);
    if (!cmd) setCatVisible(true);
    runCmd(cmd || 'pet');
  });

  app.whenReady().then(async () => {
    migrateLegacyProfile();
    store = readStore();
    loadDeskDropAddon();
    if (!TEST_MODE) migrateRetiredBoxes(store);
    settings = { ...DEFAULT_SETTINGS, ...store.settings };
    syncDesktopShellIcons();
    cycleBoxFiles(true);
    if (settings.desktopMenu) installDesktopMenu();
    if (SHOT_DIR || TEST_MODE) {
      try {
        for (const b of store.boxes || []) {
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
    aiService = await createAiService({
      app,
      getCatAnchor,
      loadSurface,
      webPreferences: WIN_WEB_PREFS,
      getStore: () => store,
      addWidget,
      patchWidget,
      openSettingsWindow,
      canDropOnCat: sender => settings.aiOnFileDrag && Boolean(catSurfaceFor(sender)),
      isWidgetSender: (sender) => [...widgetWins.values(), overlayWin].some((w) => w && !w.isDestroyed() && w.webContents === sender),
      isSettingsSender: (sender) => Boolean(settingsWin && !settingsWin.isDestroyed() && settingsWin.webContents === sender),
      notify,
      testMode: Boolean(SHOT_DIR || TEST_MODE),
      demoDesktop: Boolean(SHOT_DIR || (TEST_MODE && process.env.CAIRN_TEST_LIBRARY === '1')),
    });
    registerIpc();
    protocol.handle('mimicat-media', (request) => mediaResponse(request));
    ensureMoveGuideWindow(screen.getPrimaryDisplay());
    syncCatWindows();
    syncWindows();
    createTray();
    startActivitySampler();
    startWindowDragWatcher();
    startDragWatcher();
    startCatPointerWatcher();
    startMediaWatcher();
    startReminderWatcher();
    startDesktopInput();
    aiService.registerHotkey();
    const interactive = !pendingCmd && !process.argv.includes('--autostart') && !SHOT_DIR;
    if (interactive && (!TEST_MODE || process.env.CAIRN_TEST_LIBRARY === 'welcome') &&
        shouldOfferFolders(aiService.getConfig(), settings)) openSettingsWindow(true);
    if (process.platform === 'win32') prepareFilePreview();

    // 壳的 Progman/WorkerW 可能启动后才就绪;只在启动后补两次 Z 序,不再每 10 秒
    // 为每个窗口 spawn 一个 PowerShell(多格子时这是主要卡顿源)。
    if (process.platform === 'win32') {
      setTimeout(() => scheduleZDesktop(0), 1500);
      setTimeout(() => scheduleZDesktop(0), 5000);
    }

    const refreshArea = () => { syncWindows(); syncCatWindows(); scheduleZDesktop(300); };
    screen.on('display-metrics-changed', refreshArea);
    screen.on('display-added', refreshArea);
    screen.on('display-removed', refreshArea);
  });

  app.on('window-all-closed', () => {
    // 托盘应用:关掉窗口不退出,退出走菜单。
  });

  app.on('before-quit', () => {
    quitting = true;
    aiService?.dispose();
    restoreDesktopShellIcons();
    if (store) writeStore(store);
    if (settings.returnFilesOnExit) cycleBoxFiles(false);
    desktopInput?.kill();

    stopMediaWatcher();
  });
}

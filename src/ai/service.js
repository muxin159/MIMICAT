/**
 * AI 管家的主进程服务:窗口、配置、Agent 生命周期、方案确认与撤销。
 *
 * 渲染层只通过 IPC 调用,拿不到 API Key,也不能绕过"方案确认"直接改文件。
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  BrowserWindow, clipboard, safeStorage, dialog, globalShortcut, ipcMain, screen, shell,
} from 'electron';

import { fileURLToPath } from 'node:url';
import { layoutCatPanel } from '../popup-layout.js';

import { changeCredentials, publicAiConfig, readAiConfig, withLibrary, writeAiConfig } from './config.js';
import { findProvider } from './providers.js';
import { accessScope, categoryOf, covers, fileIdentity, guardPath, isIgnoredName, isInside, isShortcutFile, normalizeRoots, pathKey, previewFolder } from './paths.js';
import { decodeManifest, writeManifest } from './manifest.js';
import { isHandoffRequest, reviewIntent, manifestIntent } from './handoff-intent.js';
import { createFileWorkspace } from './workspace.js';
import { localIntent, runLocal } from './local.js';
import { createToolbox } from './tools.js';
import { libraryIntent } from './library-intent.js';
import { authorizeLibrary } from './library.js';
import { reviewContent } from './content-consent.js';
import { applyPlan, reviewPlan, planStats, undoBatch } from './plans.js';
import { createAgent } from './agent.js';
import { chatCompletion, streamChatCompletion, testConnection } from './provider.js';
import { createMockProvider } from './mock.js';
import { buildClassifyPlan, classifyWithModel, fallbackAssignment, sanitizeRelative } from './classify.js';
import { allRules, BUILTIN_RULES, learnRulesFromGroups, matchRule, normalizeRule, normalizeRules, ruleFromFiles } from './rules.js';
import { createFileIndex } from './index.js';
import { extractText, isExtractable } from './extract.js';
import { createContentCache } from './content.js';

const MOCK = process.env.CAIRN_AI_MOCK === '1';
const HOTKEY = 'CommandOrControl+Shift+Space';
const PANEL_WIDTH = 640;
const PANEL_HEIGHT = 150;
const PANEL_MIN_WIDTH = 520;
const PANEL_MAX_WIDTH = 900;
const PANEL_MIN_HEIGHT = 116;

const escapeHtml = (text) => String(text)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const htmlLines = (text) => `<div>${escapeHtml(text).replace(/\n/g, '</div><div>')}</div>`;

export async function createAiService(host) {
  const { app, loadSurface, webPreferences, getStore, addWidget, patchWidget, openSettingsWindow, isSettingsSender, notify, testMode = false } = host;

  const configFile = () => path.join(app.getPath('userData'), 'ai-config.json');
  const undoFile = () => path.join(app.getPath('userData'), 'ai-undo.json');
  const rulesFile = () => path.join(app.getPath('userData'), 'ai-rules.json');
  const indexFile = () => path.join(app.getPath('userData'), 'ai-index.json');
  const contentFile = () => path.join(app.getPath('userData'), 'ai-content.json');
  const sessionsFile = () => path.join(app.getPath('userData'), 'ai-sessions.json');
  const commonFolders = new Map();
  const formerDefaults = [];
  for (const [id, label] of [['desktop', '桌面'], ['downloads', '下载'], ['documents', '文档']]) {
    try {
      const folder = app.getPath(id);
      formerDefaults.push(folder);
      if (path.isAbsolute(folder) && path.basename(folder) && pathKey(folder) !== pathKey(app.getPath('home')) &&
          ![...commonFolders.values()].some(item => pathKey(item.path) === pathKey(folder))) {
        commonFolders.set(id, { id, label, path: folder });
      }
    } catch { /* 系统未提供此位置 */ }
  }
  let config = await readAiConfig(configFile(), safeStorage, formerDefaults);
  if (host.demoDesktop) config = withLibrary(config, fs.realpathSync.native(app.getPath('desktop')), false);
  let win = null;
  let agent = null;
  let sessions = loadSessions();
  let currentSessionId = newSessionId();
  let undoState = loadUndo();
  let learnedRules = loadRules();
  let fileIndex = createFileIndex(indexFile());
  let contentCache = createContentCache(contentFile());
  let ocrScriptPath = '';
  let lastError = '';
  let applying = false;
  let classifying = false;
  let lastClassify = null;
  let hotkeyOk = false;
  let panelAnchor = null;
  // 混合 DPI 下 getBounds() 可能比目标值大 1 个逻辑像素，不能把误差累加到下次定位。
  let panelWidth = PANEL_WIDTH;
  let clipboardArmed = false;
  let indexTimer = null;
  let policyVersion = 0;
  let policyKey = '';
  let classificationController;
  let localController;
  let workspaceTask;
  const workspace = createFileWorkspace({
    file: path.join(app.getPath('userData'), 'ai-workspace.json'),
    roots: access, config: () => config,
    widgets: () => getStore().widgets, ensureWidget, patchWidget,
    // 绕开短摘要缓存，比较和提取都需要尽可能完整的正文。
    read: async (target) => {
      if (!canRead(target) || !guardPath(access(), target).ok) return { error: '未授权正文或图片文字识别' };
      return extractText(target, { maxChars: 20000, ocr: config.ocrImages, scriptPath: ocrScriptPath });
    },
    search: async (query, signal, { namesOnly = false } = {}) => {
      const tools = buildToolbox({ local: true });
      const indexed = searchAllowed(query, { limit: 60 }, !namesOnly).matches;
      const found = await tools.run('search_files', { query, content: !namesOnly && config.readContent, limit: 60, projectPaths: !namesOnly, signal });
      signal.throwIfAborted();
      return [...indexed, ...(found.matches || [])];
    },
    authorizeAnalysis: (mode, sources, signal) => askForExcerpts(sources.map(source => ({
      path: source, scope: { compare: '版本差异', actions: '最多 6000 字符', project: '文件名和最多 260 字符' }[mode],
    })), signal),
    chat: (messages, signal) => {
      if (!(config.apiKey || MOCK) || !config.readContent || signal.aborted) throw new Error('模型不可用');
      return makeProvider().chat({ config, messages, tools: [], signal, timeoutMs: 18000, maxTokens: 2000 });
    },
  });

  function updateReferences(changes) {
    try { workspace.moved(changes); }
    catch { notify('文件位置已改变，项目引用更新失败，请重新关联'); }
  }
  const imageFile = (target) => /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(target);
  const canRead = (target) => config.enabled && config.readContent && (config.ocrImages || !imageFile(target));

  function syncPolicy(preserveSelection = false) {
    const allowed = access();
    const key = createHash('sha256').update(JSON.stringify([
      allowed.directories, config.managedFiles, config.enabled, config.readContent,
      config.shareContent, config.ocrImages, config.baseUrl, config.libraryRoot,
    ])).digest('hex');
    if (policyKey === key) return;
    const previous = policyKey;
    // 旧工具消息必须保留原权限标记，不能随设置切换获得新授权。
    if (previous) saveCurrentSession();
    policyKey = key;
    policyVersion++;
    workspaceTask?.abort();
    workspace.invalidate();
    localController?.abort();
    classificationController?.abort();
    if (previous) {
      agent?.abort();
      agent = null;
      currentSessionId = newSessionId();
      lastClassify = null;
      sendEvent({ type: 'reset', preserveSelection });
      sendEvent({ type: 'pulse', pulse: null });
    }
    fileIndex.restrict(allowed, canRead);
    contentCache.restrict((target) => canRead(target) && covers(allowed, target));
    // 历史对话仍可本地查看。旧权限下的工具结果和模型回答不再放回请求。
    let dirty = false;
    for (const session of sessions) {
      if (session.policyKey !== key && session.messages?.length) {
        session.messages = [];
        dirty = true;
      }
    }
    if (dirty) saveSessions();
    if (previous) sendPulse();
  }

  /** 上次整理的逆操作落盘:重启 MIMICAT 之后仍然可以撤销。 */
  function loadUndo() {
    try {
      const raw = JSON.parse(fs.readFileSync(undoFile(), 'utf8'));
      const entries = Array.isArray(raw?.entries) ? raw.entries.filter((entry) => entry && (
        (entry.kind === 'move' && typeof entry.from === 'string' && typeof entry.to === 'string')
        || (entry.kind === 'mkdir' && typeof entry.path === 'string')
      )) : [];
      if (!entries.length) return null;
      return {
        entries,
        id: raw.id || `legacy-${raw.at || 0}`,
        title: String(raw.title || '上一次整理'),
        count: Number(raw.count) || 0,
        at: Number(raw.at) || Date.now(),
      };
    } catch { return null; }
  }

  function saveUndo() {
    try {
      if (!undoState?.entries?.length) {
        fs.rmSync(undoFile(), { force: true });
        return;
      }
      fs.writeFileSync(undoFile(), JSON.stringify(undoState), 'utf8');
    } catch { /* 忽略 */ }
  }

  /* ---------------------------------------------------------------- 规则 / 资料库 / 索引 */

  function loadRules() {
    try {
      const raw = JSON.parse(fs.readFileSync(rulesFile(), 'utf8'));
      return normalizeRules(raw?.rules || raw);
    } catch { return []; }
  }

  function saveRules() {
    try {
      fs.writeFileSync(rulesFile(), JSON.stringify({ rules: learnedRules }, null, 2), 'utf8');
    } catch { /* 忽略 */ }
  }

  function libraryRoot() {
    return config.libraryRoot && roots().find(root => pathKey(root) === pathKey(config.libraryRoot)) || '';
  }

  function libraryRelative(target) {
    const lib = libraryRoot();
    if (!lib) return null;
    const rel = path.relative(lib, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  }

  function saveLibrary(picked, primary) {
    if (applying) return { ok: false, error: '正在执行整理，请稍后再试' };
    const [real] = normalizeRoots([picked], { pinned: true });
    if (!real || isIgnoredName(path.basename(real))) {
      return { ok: false, error: '请选择可访问的普通文件夹，避开链接、隐藏目录和磁盘根目录' };
    }
    try {
      const keepSelection = !primary || !config.libraryRoot;
      const next = withLibrary(config, real, primary);
      if (next.roots.length > 12) return { ok: false, error: '最多授权 12 个文件夹，请先移除一个库' };
      config = writeAiConfig(configFile(), next);
      broadcastConfig(keepSelection);
      restartIndexScan();
      return { ok: true, config: publicAiConfig(config), roots: roots(), library: libraryRoot(), path: real };
    } catch (error) { return { ok: false, error: error.message }; }
  }

  let requestingLibrary = false;
  async function createRequestedLibrary(intent, text) {
    const { target, primary } = intent;
    const previous = config;
    const kind = primary ? '主库' : '补充库';
    if (!target) return { ok: false, error: '请说清一个盘符或完整目录，例如「在 D 盘建立主库」或「把 E:\\项目 设为主库」。' };
    if (withLibrary(config, target, primary).roots.length > 12) return { ok: false, error: '最多授权 12 个文件夹，请先移除一个库' };
    if (!win?.isVisible()) return { ok: false, canceled: true };
    requestingLibrary = true;
    try {
      const result = await authorizeLibrary(target, {
        confirm: async () => {
          const replace = primary && previous.libraryRoot && pathKey(previous.libraryRoot) !== pathKey(target);
          const answer = await dialog.showMessageBox(win, {
            type: 'question', title: '文件库权限', message: '允许建立或使用这个' + kind + '吗？',
            detail: target + '\n\n文件夹不存在时会创建。仅授权此目录和子目录，按设置在本机索引。' +
              (primary ? '今后的归档方案会以它为目标。' : '') +
              (replace ? '\n旧主库将从授权列表中移除：' + previous.libraryRoot : '') +
              '\n不会移动已有文件，也不会更改正文分享权限。',
            buttons: ['取消', '授权并设为' + kind], defaultId: 0, cancelId: 0,
          });
          return answer.response === 1;
        },
        current: () => previous === config && win?.isVisible(),
        save: picked => saveLibrary(picked, primary),
      });
      if (result.ok) {
        const instance = ensureAgent();
        instance.record({ role: 'user', text });
        instance.record({ role: 'assistant', text: '已设置' + kind + '「' + result.path + '」。原文件留在原处。' });
        saveCurrentSession();
      }
      return result;
    } catch (error) { return { ok: false, error: error.message }; }
    finally { requestingLibrary = false; }
  }

  async function confirmFolder(owner, target, primary) {
    const answer = await dialog.showMessageBox(owner, {
      type: 'question', title: '文件库权限',
      message: primary ? '将该文件夹设为主库和归档目标？' : '将该文件夹添加为补充库？',
      detail: target + '\n允许持续搜索此目录及子目录，按设置在本机索引。可在文件库设置中移除。',
      buttons: ['取消', '授权并添加'], defaultId: 0, cancelId: 0,
    });
    return answer.response === 1;
  }

  // 只接收系统目录标识，不允许渲染进程通过此入口指定任意路径。
  async function commonFolderAction(event, action, ids) {
    if (!isSettingsSender?.(event.sender) || !config.enabled) return { ok: false, error: '文件工作台未启用' };
    if (action === 'list') return { ok: true, folders: [...commonFolders.values()].map(folder => ({
      ...folder, managed: covers(config.roots, folder.path),
    })) };
    if (!Array.isArray(ids) || !ids.length || ids.length > 3 || ids.some(id => !commonFolders.has(id))) {
      return { ok: false, error: '请选择常用文件夹' };
    }
    const selected = [...new Set(ids)].map(id => commonFolders.get(id));
    const previous = config;
    const cancelled = () => event.sender.isDestroyed() || previous !== config;
    if (action === 'preview') {
      const results = await Promise.all(selected.map(async ({ id, path }) => {
        try { return { id, ...await previewFolder(path, cancelled) }; }
        catch (error) { return { id, error: error.message }; }
      }));
      return { ok: true, results };
    }
    if (action !== 'add') return { ok: false };
    const pending = selected.filter(folder => !covers(config.roots, folder.path));
    if (!pending.length) return { ok: false, error: '所选文件夹已在授权范围内' };
    const answer = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
      type: 'question', title: '持续管理', message: '将所选文件夹加入补充库？',
      detail: pending.map(item => item.path).join('\n') +
        '\n\n今后可搜索这些文件夹及子目录，并按设置在本机建立索引。' +
        (config.readContent ? '当前已启用本机正文读取。' : '当前仅索引文件信息。') +
        '可在「设置 → 文件库」移除授权。',
      buttons: ['取消', '加入补充库'], defaultId: 0, cancelId: 0,
    });
    if (answer.response !== 1) return { canceled: true };
    if (cancelled() || applying) return { ok: false, error: '设置或任务已变化，请重试' };
    let next = config;
    for (const folder of pending) {
      const [real] = normalizeRoots([folder.path], { pinned: true });
      if (!real || isIgnoredName(path.basename(real))) return { ok: false, error: folder.label + '不可用，请取消勾选后重试' };
      next = withLibrary(next, real, false);
    }
    config = writeAiConfig(configFile(), next);
    broadcastConfig(true);
    restartIndexScan();
    return { ok: true };
  }

  async function pickScope() {
    const result = await dialog.showOpenDialog(win, { title: '选择本地搜索范围', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    const target = result.filePaths[0];
    const check = guardPath(access(), target);
    if (check.ok && check.stat.isDirectory()) return { ok: true, path: check.path };
    if (!check.outside) return { error: check.error || '文件夹不可用' };
    const primary = !config.libraryRoot;
    const previous = config;
    if (!await confirmFolder(win, target, primary)) return { canceled: true };
    if (previous !== config) return { error: '设置已更新，请重新选择' };
    return saveLibrary(target, primary);
  }

  async function pickLibrary(event, primary) {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: primary ? '选择主库 · 允许搜索子目录并作为归档目标' : '添加补充库 · 允许搜索此文件夹及子目录',
      buttonLabel: primary ? '授权并设为主库' : '授权并添加', properties: ['openDirectory', 'createDirectory'],
    };
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    return saveLibrary(result.filePaths[0], primary);
  }

  // 只在自动化测试与截图的临时用户目录内创建示例库。
  function approveLibrary() {
    if (!testMode) return { ok: false };
    const lib = path.join(app.getPath('documents'), 'MIMICAT 资料库');
    fs.mkdirSync(lib, { recursive: true });
    return saveLibrary(fs.realpathSync.native(lib), true);
  }

  /** 只读的资料库结构:给设置页看目录,不展示文件列表、不做文件浏览器。 */
  function libraryTree() {
    const lib = libraryRoot();
    const empty = { ok: true, root: lib, exists: false, folders: [], files: 0 };
    if (!lib) return empty;
    const countFiles = (target) => {
      try {
        return fs.readdirSync(target, { withFileTypes: true })
          .filter((entry) => entry.isFile() && !isIgnoredName(entry.name)).length;
      } catch { return 0; }
    };
    const folders = [];
    let total = 0;
    try {
      for (const entry of fs.readdirSync(lib, { withFileTypes: true })) {
        if (!entry.isDirectory() || isIgnoredName(entry.name)) continue;
        const folderPath = path.join(lib, entry.name);
        const files = countFiles(folderPath);
        total += files;
        const children = [];
        try {
          for (const child of fs.readdirSync(folderPath, { withFileTypes: true })) {
            if (!child.isDirectory() || isIgnoredName(child.name)) continue;
            children.push({ name: child.name, files: countFiles(path.join(folderPath, child.name)) });
            if (children.length >= 12) break;
          }
        } catch { /* 忽略 */ }
        folders.push({ name: entry.name, path: folderPath, files, folders: children });
        if (folders.length >= 40) break;
      }
    } catch { /* 忽略 */ }
    return { ok: true, root: lib, exists: true, files: total, folders: folders.sort((a, b) => a.name.localeCompare(b.name, 'zh')) };
  }

  function restartIndexScan() {
    clearTimeout(indexTimer);
    indexTimer = setTimeout(() => {
      if (!config.enabled) return;
      const rootsNow = access();
      const stale = Date.now() - fileIndex.updatedAt > 2 * 3600 * 1000
        || fileIndex.roots.join('|') !== rootsNow.directories.join('|') || rootsNow.files.size > 0;
      if (!stale) { void enrichContentIndex(); return; }
      void fileIndex.scan(rootsNow, { maxFiles: 20000, budgetMs: 9000 }).then(() => enrichContentIndex());
    }, 2200);
  }

  function syncIndexApplied(result) {
    for (const item of result?.applied || []) {
      if (item.op === 'move' || item.op === 'rename') {
        const cached = contentCache.get(item.from);
        fileIndex.remove(item.from);
        if (item.to) {
          fileIndex.upsertPath(item.to);
          if (cached?.text) fileIndex.upsertSnippet(item.to, cached.text);
        }
      } else if (item.op === 'trash') {
        fileIndex.remove(item.path);
      }
    }
  }

  function syncIndexUndo(entries) {
    for (const entry of entries || []) {
      if (entry.kind === 'move') {
        const cached = entry.to ? contentCache.get(entry.to) : null;
        if (entry.to) fileIndex.remove(entry.to);
        if (entry.from) {
          fileIndex.upsertPath(entry.from);
          if (cached?.text) fileIndex.upsertSnippet(entry.from, cached.text);
        }
      }
    }
  }

  function learnFromTargets(groups, mode = 'hybrid') {
    if (config.learnRules === false) return [];
    const created = learnRulesFromGroups(groups, allRules(learnedRules), { mode });
    if (created.length) {
      learnedRules = normalizeRules([...created, ...learnedRules]);
      saveRules();
    }
    return created;
  }

  /* ---------------------------------------------------------------- 正文提取 */

  function prepareOcrScript() {
    if (process.platform !== 'win32') return '';
    try {
      const source = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ocr.ps1');
      const target = path.join(app.getPath('userData'), 'ai-ocr.ps1');
      fs.copyFileSync(source, target);
      return target;
    } catch { return ''; }
  }

  async function extractContent(target, options = {}) {
    const version = policyVersion;
    const denied = { ok: false, text: '', method: 'none', error: '正文解析已关闭或文件不在授权范围内' };
    if (!canRead(target) || !guardPath(access(), target).ok) return denied;
    let stat;
    try { stat = fs.statSync(target); } catch (error) {
      return { ok: false, text: '', method: 'none', error: String(error?.message || error) };
    }
    const cached = contentCache.get(target, stat);
    if (cached) {
      if (cached.text) {
        fileIndex.upsertPath(target);
        fileIndex.upsertSnippet(target, cached.text);
      }
      return { ok: cached.ok, text: cached.text, method: cached.method, cached: true };
    }
    const result = await extractText(target, {
      maxChars: options.maxChars || 4000,
      ocr: options.ocr !== false && config.ocrImages !== false,
      scriptPath: ocrScriptPath,
    });
    if (version !== policyVersion || !guardPath(access(), target).ok) return denied;
    // OCR 失败(引擎/语言包)不写缓存,下次还能重试;其他结果缓存下来避免反复解析。
    if (result.ok || result.method !== 'ocr') contentCache.set(target, stat, result);
    if (result.text) {
      fileIndex.upsertPath(target);
      fileIndex.upsertSnippet(target, result.text);
    }
    return result;
  }

  let enriching = false;
  async function enrichContentIndex() {
    if (enriching || config.readContent === false) return;
    enriching = true;
    try {
      const candidates = fileIndex.listMissingSnippets(100)
        .filter((entry) => isExtractable(entry.name) && entry.size > 0 && entry.size < 8 * 1024 * 1024)
        .filter((entry) => !/\.(png|jpe?g|webp|bmp|tiff?)$/i.test(entry.name))
        .slice(0, 50);
      const deadline = Date.now() + 9000;
      for (const entry of candidates) {
        if (Date.now() > deadline) break;
        if (!guardPath(access(), entry.path).ok) continue;
        await extractContent(entry.path, { maxChars: 1200, ocr: false });
      }
    } finally {
      enriching = false;
    }
  }

  function roots() {
    // 保存的是选择时的真实路径，不跟随之后替换的 junction。
    return normalizeRoots(config.roots, { pinned: true });
  }

  function access() {
    return accessScope(roots(), config.managedFiles);
  }

  function broadcastConfig(preserveSelection = false) {
    syncPolicy(preserveSelection);
    const payload = { ...publicAiConfig(config), libraryReady: Boolean(libraryRoot()) };
    for (const target of BrowserWindow.getAllWindows()) {
      if (!target.isDestroyed() && (target === win || isSettingsSender?.(target.webContents))) {
        target.webContents.send('cairn:ai-config', payload);
      }
    }
  }

  function sendEvent(event) {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('cairn:ai-event', event); } catch { /* 窗口正在关 */ }
    }
  }

  /* ---------------------------------------------------------------- 工具回调 */

  function findWidget(type) {
    const store = getStore();
    return (store?.widgets || []).find((widget) => widget.type === type) || null;
  }

  function ensureWidget(type) {
    const existing = findWidget(type);
    if (existing) return existing;
    const id = addWidget(type);
    return getStore()?.widgets?.find((widget) => widget.id === id) || null;
  }

  function noteHtml(widget, text, append) {
    let current = typeof widget?.data?.html === 'string' ? widget.data.html : '';
    if (!current && typeof widget?.data?.text === 'string' && widget.data.text) {
      current = htmlLines(widget.data.text);
    }
    const block = htmlLines(text);
    return append ? `${current}${block}` : block;
  }

  const callbacks = {
    searchIndex(query, options) {
      return searchAllowed(query, options, config.shareContent);
    },
    extractContent: (target, options) => extractContent(target, options),
    rememberRule({ target, extensions = [], nameContains = '', label = '' }) {
      const rule = normalizeRule({
        label: label || `${nameContains || extensions.join('/')} → ${sanitizeRelative(target, '收件箱')}`,
        match: {
          ...(extensions.length ? { ext: extensions } : {}),
          ...(nameContains ? { nameAny: [nameContains] } : {}),
        },
        target: sanitizeRelative(target, '收件箱'),
        source: 'manual',
        modes: ['format', 'topic', 'hybrid'],
        createdAt: Date.now(),
      });
      if (!rule) return { ok: false, error: '规则条件无效' };
      learnedRules = normalizeRules([rule, ...learnedRules]);
      saveRules();
      return { ok: true, rule, total: learnedRules.length };
    },
    async readClipboard(maxChars = 4000) {
      if (!clipboardArmed) {
        return { ok: false, error: '用户没有提到剪贴板,先不要读;需要时请让用户说“读一下剪贴板”' };
      }
      clipboardArmed = false;
      if (!(testMode && MOCK)) {
        const version = policyVersion;
        const answer = await dialog.showMessageBox(win, {
          type: 'question', title: '分享剪贴板文字', message: '允许读取剪贴板文字并发送给模型？',
          detail: '接收地址为 ' + config.baseUrl + '。文字会进入本地对话记录，请确认其中没有密码或验证码。',
          buttons: ['取消', '本次允许'], defaultId: 0, cancelId: 0,
        });
        if (answer.response !== 1 || version !== policyVersion) return { ok: false, error: '未允许读取剪贴板' };
      }
      // Electron 45 起 clipboard.readText() 是 Promise;也兼容旧版同步返回值。
      let raw = '';
      try { raw = testMode && MOCK && process.env.CAIRN_TEST_CLIPBOARD !== undefined
        ? process.env.CAIRN_TEST_CLIPBOARD : await clipboard.readText(); } catch { raw = ''; }
      if (typeof raw !== 'string') raw = String(raw ?? '');
      const text = raw.slice(0, Math.max(100, Math.min(Number(maxChars) || 4000, 12000)));
      return { ok: true, chars: text.length, text, note: text ? '' : '剪贴板里没有文字' };
    },
    addNote(text, append) {
      const widget = ensureWidget('note');
      if (!widget) return { ok: false, error: '便签创建失败' };
      const data = widget.data || {};
      const nextText = append && data.text ? `${data.text}\n${text}` : text;
      patchWidget(widget.id, {
        data: {
          ...data,
          html: noteHtml(widget, text, append !== false),
          text: nextText,
          rev: (Number(data.rev) || 0) + 1,
        },
      });
      return { ok: true, widget: widget.name || '便签', text: text.slice(0, 80) };
    },
    addReminder({ text, at }) {
      const widget = ensureWidget('note');
      if (!widget) return { ok: false, error: '便签创建失败' };
      const data = widget.data || {};
      const reminders = Array.isArray(data.reminders) ? data.reminders : [];
      patchWidget(widget.id, {
        data: {
          ...data,
          reminders: [...reminders, {
            id: `r${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`,
            at, text, done: false,
          }],
          rev: (Number(data.rev) || 0) + 1,
        },
      });
      const when = new Date(at);
      const label = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
      return { ok: true, at, when: label, text };
    },
    addCalendarEvent({ date, time, text }) {
      const widget = ensureWidget('calendar');
      if (!widget) return { ok: false, error: '日历创建失败' };
      const data = widget.data || {};
      const events = data.events && typeof data.events === 'object' ? data.events : {};
      const list = Array.isArray(events[date]) ? events[date] : [];
      patchWidget(widget.id, {
        data: {
          ...data,
          events: {
            ...events,
            [date]: [...list, {
              id: `e${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`,
              time: time || '', text, done: false,
            }],
          },
        },
      });
      return { ok: true, date, time: time || '', text };
    },
    arrangeWidgets(items) {
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const margin = 24;
      const gap = 12;
      const counters = new Map();
      const placed = [];
      for (const item of items) {
        if (!['calendar', 'note', 'music'].includes(item?.type)) continue;
        let widget = findWidget(item.type);
        if (!widget) {
          const id = addWidget(item.type);
          widget = getStore()?.widgets?.find((entry) => entry.id === id) || null;
        }
        if (!widget) continue;
        const anchor = /^(left|right|center)-(top|center|bottom)$/.test(item.anchor) ? item.anchor : 'right-top';
        const index = counters.get(anchor) || 0;
        counters.set(anchor, index + 1);
        const w = Math.max(200, Number(widget.w) || 300);
        const h = Math.max(120, Number(widget.h) || 260);
        const left = anchor.startsWith('left') ? area.x + margin
          : anchor.startsWith('right') ? area.x + area.width - w - margin
            : Math.round(area.x + (area.width - w) / 2);
        const top = anchor.endsWith('top') ? area.y + margin + index * (h + gap)
          : anchor.endsWith('bottom') ? area.y + area.height - h - margin - index * (h + gap)
            : Math.round(area.y + (area.height - h) / 2) + index * (h + gap);
        const x = Math.max(area.x + 8, Math.min(left, area.x + area.width - w - 8));
        const y = Math.max(area.y + 8, Math.min(top, area.y + area.height - h - 8));
        patchWidget(widget.id, { x: Math.round(x), y: Math.round(y) });
        placed.push({ type: item.type, name: widget.name, anchor, x: Math.round(x), y: Math.round(y) });
      }
      return placed.length
        ? { ok: true, placed, note: '只调整了组件位置,没有动任何文件' }
        : { ok: false, error: '没有可摆的组件' };
    },
    async openPath(target, reveal) {
      if (reveal) { shell.showItemInFolder(target); return true; }
      const error = await shell.openPath(target);
      return !error;
    },
  };

  function searchAllowed(query, options, content) {
    const allowed = options?.scope || access();
    const result = fileIndex.search(query, { ...options, scope: allowed, content: config.readContent && content });
    result.matches = result.matches.filter((file) => {
      const check = guardPath(allowed, file.path);
      return check.ok && check.stat.size === file.size && check.stat.mtimeMs === file.mtime;
    });
    return result;
  }

  async function askForExcerpts(rows, signal) {
    if (!win?.isVisible() || signal.aborted) return false;
    const previous = config;
    const lines = rows.map(row => row.path + '（' + (row.scope || row.chars + ' 字符') + '）');
    const answer = await dialog.showMessageBox(win, {
      type: 'question', title: '正文发送授权',
      message: '仅本次任务允许发送这 ' + rows.length + ' 份文件的正文片段吗？',
      detail: '接收方：' + config.model + ' · ' + config.baseUrl + '\n\n' + lines.join('\n') +
        '\n\n同一任务的后续步骤可能重复使用这些片段。回复可能引用正文并保留在本机记录中。不会开启长期分享。',
      buttons: ['不发送', '仅本次允许'], defaultId: 0, cancelId: 0,
    });
    return answer.response === 1 && previous === config && win?.isVisible() && !signal.aborted;
  }

  function buildToolbox({ local = false, directory = '' } = {}) {
    const revision = policyVersion;
    const cancelled = () => revision !== policyVersion;
    const scope = () => {
      if (!directory) return access();
      const check = guardPath(access(), directory);
      return accessScope(check.ok && check.stat.isDirectory() ? [directory] : []);
    };
    const tools = createToolbox({
      roots: scope, callbacks: local ? {
        ...callbacks, cancelled, searchIndex: (query, options) => searchAllowed(query, { ...options, scope: scope() }, true),
      } : {
        ...callbacks, cancelled,
        requestLibrary: () => libraryRoot() ? { ok: false, error: '已设置主库' } : { ok: true, pending: true },
        searchIndex: (query, options) => searchAllowed(query, options, true),
        async requestAccess(target) {
          target = path.resolve(target);
          if (cancelled() || !win?.isVisible() || isIgnoredName(path.basename(target))) return null;
          const answer = await dialog.showMessageBox(win, {
            type: 'question', title: '库外访问', message: '允许模型本次读取该路径？',
            detail: target + '\n若为文件夹，本次可搜索其子目录。文件名、路径、属性' +
              (config.shareContent && config.readContent ? '及正文片段' : '') +
              '可能发给当前模型并保存在对话中。不会加入文件库或后台索引。',
            buttons: ['拒绝', '仅允许本次读取'], defaultId: 0, cancelId: 0,
          });
          if (answer.response !== 1 || cancelled() || !agent?.running) return null;
          const real = fs.realpathSync.native(target);
          if (pathKey(real) !== pathKey(target)) return null;
          const stat = fs.lstatSync(real);
          if (!stat.isFile() && !stat.isDirectory()) return null;
          const temporary = stat.isDirectory() ? accessScope([real]) :
            accessScope([], [{ path: real, identity: fileIdentity(stat) }]);
          return { ...guardPath(temporary, real), temporary };
        },
        openPath: async (target, reveal) => {
          if (!reveal) {
            const version = policyVersion;
            const answer = await dialog.showMessageBox(win, {
              type: 'question', title: '打开原件', message: '允许模型调用系统应用打开这个文件或目录？',
              detail: target, buttons: ['取消', '打开'], defaultId: 0, cancelId: 0,
            });
            if (answer.response !== 1 || version !== policyVersion || !guardPath(access(), target).ok) return false;
          }
          return callbacks.openPath(target, reveal);
        },
        extractContent(target, options, temporary) {
          if (cancelled()) return { ok: false, error: '任务已取消' };
          if (!isExtractable(target)) return { ok: false, error: '暂不支持提取该格式的正文' };
          if (!canRead(target)) return { ok: false, error: '本机读取或图片识别已关闭，可在设置 → 文件库中开启' };
          if (!temporary) return extractContent(target, options);
          if (!guardPath(temporary, target).ok) return { ok: false, error: '临时读取路径已失效' };
          // 一次读取绕过持久索引和摘录缓存。
          return extractText(target, { ...options, ocr: config.ocrImages && options.ocr !== false, scriptPath: ocrScriptPath });
        },
      },
    });
    if (local) return tools;
    // Agent data must pass this boundary before it enters a model request or history.
    return { ...tools, async run(name, args, task) {
      const result = await tools.run(name, args);
      if (cancelled() || !task || task.signal.aborted) return { ok: false, error: '任务已取消' };
      if (config.shareContent && config.readContent) return result;
      return reviewContent(name, result, task, rows => askForExcerpts(rows, task.signal));
    } };
  }

  /** 概览只统计主库或首个可用补充库的第一层。 */
  async function libraryPulse() {
    const version = policyVersion;
    if (!config.enabled) return null;
    const primary = libraryRoot();
    const real = primary || roots()[0];
    if (!real) return null;
    const scan = async (dir) => {
      const stats = { files: 0, images: 0, installers: 0, stale: 0, bytes: 0, screenshots: 0, oldestDays: 0 };
      const names = await fs.promises.readdir(dir, { withFileTypes: true });
      const now = Date.now();
      for (const entry of names) {
        if (version !== policyVersion) return null;
        if (isIgnoredName(entry.name) || !entry.isFile()) continue;
        const full = path.join(dir, entry.name);
        let stat;
        try { stat = await fs.promises.lstat(full); } catch { continue; }
        stats.files += 1;
        stats.bytes += stat.size;
        const category = categoryOf(entry.name);
        if (category === 'image') stats.images += 1;
        if (category === 'installer' || category === 'archive') stats.installers += 1;
        const days = Math.floor((now - stat.mtimeMs) / 86400000);
        if (days > 90) stats.stale += 1;
        if (days > stats.oldestDays) stats.oldestDays = days;
        if (/截图|screenshot|screen[\s-]?shot/i.test(entry.name)) stats.screenshots += 1;
      }
      return stats;
    };

    try {
      const stats = await scan(real);
      if (version !== policyVersion || !stats) return null;
      const parts = [(primary ? '主库' : path.basename(real)) + ' · 顶层 ' + stats.files + ' 个文件'];
      if (stats.stale) parts.push(stats.stale + ' 个超过 90 天未改动');
      return {
        path: real, ...stats,
        text: parts.join(' · '),
        at: Date.now(),
      };
    } catch {
      return null;
    }
  }

  function sendPulse() {
    void libraryPulse().then((pulse) => {
      if (pulse) sendEvent({ type: 'pulse', pulse });
    });
  }

  /* ---------------------------------------------------------------- 归档预览 */

  function fileRecords(paths) {
    const scope = access();
    const out = [];
    const rejected = [];
    const seen = new Set();
    for (const raw of paths.slice(0, 40)) {
      const value = String(raw || '');
      const guard = guardPath(scope, value, { mustExist: true, allowRoot: true });
      if (!guard.ok || seen.has(guard.path)) {
        if (!guard.ok) rejected.push(value);
        continue;
      }
      seen.add(guard.path);
      const stat = guard.stat;
      out.push({
        path: guard.path,
        name: path.basename(guard.path),
        size: stat.size,
        mtime: stat.mtimeMs,
        dir: stat.isDirectory(),
        category: categoryOf(path.basename(guard.path)),
      });
    }
    return { files: out, rejected };
  }

  function fallbackAssignments(files, mode) {
    return files.map((file) => fallbackAssignment(file, mode));
  }

  function groupsFromPlan(plan) {
    const map = new Map();
    for (const op of plan?.operations || []) {
      if (op.op !== 'move') continue;
      const relative = libraryRelative(op.toDir);
      if (!relative) continue;
      const entry = map.get(relative) || { target: relative, files: [] };
      entry.files.push({ name: op.name || path.basename(op.from), path: op.from });
      map.set(relative, entry);
    }
    return [...map.values()];
  }

  /** 显式归档只生成预览，与聊天共用确认、执行和撤销。 */
  async function classifyPaths(inputPaths) {
    if (agent?.pending || agent?.running || applying || localController) return { ok: false, error: '请先完成当前任务' };
    if (inputPaths?.length > 40) return { ok: false, error: '一次最多预览 40 项，请分批处理' };
    if (classifying) return { ok: false, error: '正在归类,稍等' };
    if (!config.enabled) return { ok: false, error: 'AI 管家还没启用' };
    const { files: allFiles, rejected } = fileRecords(Array.isArray(inputPaths) ? inputPaths : []);
    const files = allFiles.filter((file) => !isShortcutFile(file.name));
    const shortcuts = allFiles.length - files.length;
    if (!files.length) {
      return {
        ok: false,
        error: rejected.length
          ? `这些文件不在受管文件夹里,先在设置里添加:${rejected[0]}`
          : shortcuts
            ? '快捷方式会留在原地,不自动搬动'
            : '没有可归档的文件',
      };
    }

    const lib = libraryRoot();
    if (!lib) {
      sendEvent({
        type: 'permission',
        kind: 'library',
        path: lib,
        message: '请选择主库，授权搜索该目录并用于归档。',
      });
      return { ok: false, needsPermission: true, library: lib };
    }

    classificationController = new AbortController();
    const { signal } = classificationController;
    classifying = true;
    sendEvent({ type: 'classify-start', count: files.length });
    try {
      const assignments = [];
      const remaining = [];
      const rules = allRules(learnedRules);
      for (const file of files) {
        const hit = matchRule(file, rules, config.classifyMode || 'hybrid');
        if (hit) {
          assignments.push({
            file, relative: hit.rule.target,
            reason: `规则「${hit.rule.label}」`, source: 'rule', ruleId: hit.rule.id,
          });
        } else {
          remaining.push(file);
        }
      }

      const mode = config.classifyMode || 'hybrid';
      let shareForPlan = config.readContent && config.shareContent;
      let rest = [...remaining];
      if (rest.length) {
        if (mode === 'format' || (!config.apiKey && !MOCK)) {
          assignments.push(...fallbackAssignments(rest, mode));
          rest = [];
        } else {
          // 真正按内容:先本地提取正文(文本 / PDF / Office / 图片 OCR),再交给模型分组。
          if (config.readContent) {
            const deadline = Date.now() + 7000;
            let ocrUsed = 0;
            for (const file of rest.slice(0, 12)) {
              signal.throwIfAborted();
              if (Date.now() > deadline) break;
              if (file.dir || !isExtractable(file.name) || (file.size || 0) > 20 * 1024 * 1024) continue;
              const image = /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(file.name);
              if (image && ocrUsed >= 3) continue;
              if (image) ocrUsed += 1;
              const extracted = await extractContent(file.path, { maxChars: 1200, ocr: image });
              if (extracted.text) file.contentText = extracted.text.slice(0, 600);
            }
            const excerpts = rest.filter(file => file.contentText);
            signal.throwIfAborted();
            if (!shareForPlan && excerpts.length) {
              shareForPlan = await askForExcerpts(excerpts.map(file => ({
                path: file.path, chars: file.contentText.length,
              })), signal);
            }
            if (!shareForPlan) for (const file of excerpts) delete file.contentText;
          }
          signal.throwIfAborted();
          const modeled = await classifyWithModel({
            signal,
            files: rest,
            mode,
            libraryRoot: lib,
            provider: makeProvider(),
            config: { ...config, shareContent: shareForPlan },
          });
          if (modeled.ok) {
            assignments.push(...modeled.assignments);
            rest = modeled.unassigned || [];
          }
        }
      }
      signal.throwIfAborted();
      if (rest.length) assignments.push(...fallbackAssignments(rest, mode));

      const built = buildClassifyPlan({ assignments, libraryRoot: lib, roots: access(), mode });
      if (!built.ok) {
        const error = built.error || '没有可归档的文件';
        lastClassify = { ok: false, error, at: Date.now() };
        sendEvent({ type: 'classify-error', error });
        return { ok: false, error };
      }

      const operations = built.plan.operations.filter((op) => op.op === 'move').map((op) => ({
        ...op, relative: libraryRelative(op.toDir),
      }));
      const warnings = [...built.plan.warnings, ...built.plan.errors];
      const skipped = inputPaths.length - operations.length;
      if (skipped) warnings.push(`${skipped} 项已跳过（重复、已归位、快捷方式或未授权）`);
      const fallback = assignments.filter((entry) => entry.source === 'format').length;
      if (mode !== 'format' && fallback) warnings.push(`${fallback} 项仅按格式建议，确认前可更改目录或取消勾选`);
      const plan = {
        ...built.plan, operations, stats: planStats(operations), warnings, library: lib,
        summary: `归档至 ${lib}，可编辑下方相对目录。未勾选的文件保留原位。`,
      };
      if (!shareForPlan && assignments.some((item) => item.source === 'model')) {
        plan.warnings.push('模型仅使用文件名、路径等信息，未发送正文');
      }
      lastClassify = { ok: true, skipped, count: operations.length };
      const instance = ensureAgent();
      instance.record({ role: 'user', text: `预览归档 ${inputPaths.length} 项` });
      instance.preview(plan);
      sendEvent({ type: 'classify-done', result: lastClassify });
      return { ...lastClassify, plan };
    } catch (error) {
      const message = String(error?.message || error);
      lastClassify = { ok: false, error: message, at: Date.now() };
      sendEvent({ type: 'classify-error', error: message });
      return { ok: false, error: message };
    } finally {
      classificationController = null;
      classifying = false;
    }
  }

  function makeProvider() {
    if (MOCK) return createMockProvider();
    return {
      chat: (args) => chatCompletion(args),
      stream: (args) => streamChatCompletion(args),
    };
  }

  function newSessionId() {
    return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  function loadSessions() {
    try {
      const raw = JSON.parse(fs.readFileSync(sessionsFile(), 'utf8'));
      return Array.isArray(raw) ? raw.filter((item) => item && typeof item.id === 'string').slice(0, 30) : [];
    } catch { return []; }
  }

  function saveSessions() {
    try {
      const tmp = `${sessionsFile()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(sessions, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, sessionsFile());
      return true;
    } catch { return false; }
  }

  function sessionTitle(transcript) {
    const first = (transcript || []).find((item) => item.role === 'user' && item.text);
    return String(first?.text || '未命名对话').replace(/\s+/g, ' ').slice(0, 36);
  }

  function saveCurrentSession() {
    if (!agent) return;
    const transcript = agent.transcript;
    if (!transcript.some((item) => item.role === 'user')) return;
    const entry = {
      id: currentSessionId,
      title: sessionTitle(transcript),
      at: Date.now(),
      policyKey,
      messages: agent.history.map((message) => ({ ...message })),
      transcript: transcript.map((item) => ({ ...item })),
    };
    sessions = [entry, ...sessions.filter((item) => item.id !== currentSessionId)].slice(0, 30);
    saveSessions();
  }

  function sessionSummaries() {
    return sessions.map((item) => ({
      id: item.id,
      title: item.title || '未命名对话',
      at: item.at || 0,
      count: Array.isArray(item.transcript) ? item.transcript.filter((entry) => entry.role === 'user').length : 0,
      current: item.id === currentSessionId,
    })).sort((a, b) => Number(b.at) - Number(a.at));
  }

  function newChat() {
    if (busy()) return { ok: false, error: '请先完成当前任务' };
    saveCurrentSession();
    agent?.reset();
    workspace.invalidate();
    currentSessionId = newSessionId();
    lastError = '';
    return { ok: true, sessionId: currentSessionId };
  }

  function loadSession(id) {
    if (busy()) return { ok: false, error: '请先完成当前任务' };
    saveCurrentSession();
    const session = sessions.find((item) => item.id === id);
    if (!session) return { ok: false, error: '找不到这段对话' };
    const instance = ensureAgent();
    const transcript = session.transcript?.map((item) => {
      if (!item.files) return item;
      const allowed = access();
      const files = item.files.filter((file) => guardPath(allowed, file.path).ok && (!file.from || guardPath(allowed, file.from, { mustExist: false }).ok))
        .map((file) => canRead(file.path) ? file : { ...file, snippet: undefined });
      return { ...item, files };
    });
    instance.restore({ messages: session.policyKey === policyKey ? session.messages : [], transcript });
    workspace.invalidate();
    currentSessionId = session.id;
    lastError = '';
    return { ok: true, snapshot: snapshot() };
  }

  function ensureAgent() {
    if (agent) return agent;
    const version = policyVersion;
    agent = createAgent({
      provider: makeProvider(),
      toolbox: buildToolbox(),
      getRoots: () => roots(),
      getConfig: () => config,
      getLibrary: () => libraryRoot(),
      config,
      onEvent: (event) => {
        if (version !== policyVersion) return;
        if (event.type === 'error') lastError = event.message;
        if (event.type === 'plan') notify('整理方案好了,确认一下?');
        if (event.type === 'item' && event.item?.role === 'result') notify(event.item.text || '整理好了');
        sendEvent(event);
      },
    });
    return agent;
  }

  /* ---------------------------------------------------------------- 窗口 */

  function panelBounds(area, size, origin) {
    const width = Math.max(PANEL_MIN_WIDTH, Math.min(Math.round(size.width), PANEL_MAX_WIDTH, area.width - 40));
    const height = Math.max(PANEL_MIN_HEIGHT, Math.min(Math.round(size.height), area.height - 40));
    const point = panelAnchor ? layoutCatPanel(area, panelAnchor.cat, width, height) : origin;
    const x = point?.x ?? Math.round(area.x + (area.width - width) / 2);
    const y = point?.y ?? Math.round(area.y + Math.min(190, area.height * 0.17));
    return {
      x: Math.max(area.x, Math.min(x, area.x + area.width - width - 4)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - height - 4)),
      width, height,
    };
  }

  function fitPanel(area, size, origin) {
    const next = panelBounds(area, size, origin);
    const bounds = win.getBounds();
    if (Object.keys(next).some(key => Math.abs(next[key] - bounds[key]) > (key === 'height' ? 0 : 1))) win.setBounds(next, false);
  }

  let pendingFiles = [];
  let pendingDirectory = '';
  let panelReady = false;

  function selectFiles(files) {
    open();
    if (!config.enabled) return;
    if (busy()) { notify('请先完成当前任务，再拖入文件'); return; }
    const scope = access();
    const valid = files.filter(file => guardPath(scope, file).ok);
    if (panelReady) sendEvent({ type: 'selection', files: valid });
    else pendingFiles.push(...valid);
  }

  async function manageDrop(paths, fromPanel) {
    if (!config.enabled) { notify('请先启用文件管理'); return; }
    if (busy()) { notify('请先完成当前任务，再拖入文件'); return; }
    if (!fromPanel) open();
    const previous = config;
    let next = config;
    const files = access().files;
    const selected = [];
    let directory = '';
    let skipped = 0;
    let filesChanged = false;
    for (const target of new Set(paths)) {
      try {
        if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error();
        const real = fs.realpathSync.native(target);
        if (pathKey(real) !== pathKey(target) || isIgnoredName(path.basename(real))) throw new Error();
        const stat = fs.lstatSync(real);
        const inside = next.roots.some(root => isInside(root, real));
        if (inside && !guardPath(accessScope(next.roots), real).ok) throw new Error();
        if (stat.isDirectory()) {
          if (!inside) {
            if (next.roots.length >= 12) throw new Error();
            const primary = !next.libraryRoot;
            if (!await confirmFolder(win, real, primary)) continue;
            next = withLibrary(next, real, primary);
          }
          directory = real;
          continue;
        }
        if (!stat.isFile()) throw new Error();
        if (!inside && files.get(pathKey(real))?.identity !== fileIdentity(stat)) {
          files.set(pathKey(real), { path: real, identity: fileIdentity(stat) });
          filesChanged = true;
        }
        selected.push(real);
      } catch { skipped++; }
    }
    if (config !== previous || busy()) { notify('设置或任务已变化，请重新拖入'); return; }
    if (next !== config || filesChanged) {
      config = writeAiConfig(configFile(), { ...next, managedFiles: [...files.values()] });
      broadcastConfig(true);
      restartIndexScan();
    }
    const scope = access();
    for (const target of selected) {
      if (guardPath(scope, target).ok) fileIndex.upsertPath(target);
    }
    if (selected.length) selectFiles(selected);
    else if (directory && paths.length === 1) {
      if (panelReady) sendEvent({ type: 'directory', directory });
      else pendingDirectory = directory;
    }
    if (skipped) notify('已跳过 ' + skipped + ' 个不可访问、受保护或超出库数量限制的项目');
  }

  function open(prefill = '') {
    panelAnchor = host.getCatAnchor?.() ?? null;
    const area = panelAnchor?.area ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      fitPanel(area, { width: panelWidth, height: win.getBounds().height });
      win.show();
      win.focus();
      sendPulse();
      sendEvent({ type: 'focus' });
      if (prefill) sendEvent({ type: 'prefill', text: prefill });
      return win;
    }
    win = new BrowserWindow({
      ...panelBounds(area, { width: panelWidth, height: PANEL_HEIGHT }),
      minWidth: PANEL_MIN_WIDTH,
      maxWidth: PANEL_MAX_WIDTH,
      minHeight: PANEL_MIN_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: true,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      focusable: true,
      title: 'MIMICAT · 文件工作台',
      webPreferences,
    });
    win.setAlwaysOnTop(true, 'floating');
    win.once('ready-to-show', () => {
      try { win.show(); win.focus(); } catch { /* 忽略 */ }
      sendPulse();
      sendEvent({ type: 'focus' });
      if (prefill) sendEvent({ type: 'prefill', text: prefill });
    });
    // 用户主动挪动窗口后，后续内容变化只更新尺寸，下次唤起再靠近悬浮猫。
    win.on('will-move', () => { panelAnchor = null; });
    win.on('closed', () => {
      panelReady = false;
      pendingFiles = [];
      pendingDirectory = '';
      win = null;
      agent?.abort();
    });
    win.webContents.on('render-process-gone', () => {
      try { win?.destroy(); } catch { /* 忽略 */ }
    });
    loadSurface(win, { surface: 'ai' }).catch(() => win?.destroy());
    return win;
  }

  function close() {
    // 只收起,不销毁:对话、方案和撤销状态都还在,快捷键可以马上再叫出来。
    try { win?.hide(); } catch { /* 忽略 */ }
  }

  /* ---------------------------------------------------------------- 发送 */

  function busy() {
    return Boolean(requestingLibrary || applying || classifying || workspaceTask || localController || agent?.running || agent?.pending);
  }

  // 只引用本机仍能验证的历史结果，既不把旧路径送模，也不把同名替换件当成原文件。
  function findChanges(query) {
    const allowed = access();
    const found = new Map();
    const results = sessions.flatMap((session) => session.transcript || [])
      .filter((item) => item.role === 'result' && item.files?.length)
      .sort((a, b) => b.at - a.at);
    for (const { files } of results) {
      for (const file of files) {
        if (found.size >= 40) break;
        if (found.has(file.path) || !file.from || ![file.from, file.path].some((p) => p.toLowerCase().includes(query))) continue;
        if (!guardPath(allowed, file.from, { mustExist: false }).ok) continue;
        const check = guardPath(allowed, file.path);
        if (check.ok && check.stat.mtimeMs === file.mtime && check.stat.size === file.size) found.set(file.path, file);
      }
    }
    return { label: `最近 30 段会话 · 可核对的移动和改名记录 ${found.size} 项（最多 40 项）`, files: [...found.values()] };
  }

  async function startLocal(task, message) {
    const instance = ensureAgent();
    const controller = new AbortController();
    localController = controller;
    instance.record({ role: 'user', text: message });
    sendEvent({ type: 'state', running: true });
    sendEvent({ type: 'status', text: '正在本机查找…' });
    try {
      if (!roots().length && !config.managedFiles.length) throw new Error('请先选择文件库或拖入文件');
      const result = task.type === 'history' ? findChanges(task.query) : await runLocal(task, buildToolbox({ local: true, directory: task.directory }), controller.signal, config.readContent);
      if (!controller.signal.aborted) instance.record({ role: 'tool', name: task.type, ...result });
    } catch (error) {
      if (!controller.signal.aborted) instance.record({ role: 'error', text: error.message });
    } finally {
      if (localController === controller) {
        localController = null;
        sendEvent({ type: 'status', text: '' });
        sendEvent({ type: 'state', running: false });
        if (instance === agent) saveCurrentSession();
      }
    }
  }

  function startRun(text, attachments = [], directory = '') {
    let message = String(text ?? '').trim();
    if (!message) return { ok: false, error: '说点什么吧' };
    if (!config.enabled) {
      sendEvent({ type: 'error', message: 'AI 管家还没启用,去设置里打开', needsSetup: true });
      return { ok: false, error: 'disabled' };
    }
    if (busy()) return { ok: false, error: '请先完成当前任务' };
    const request = libraryIntent(message);
    if (request) return createRequestedLibrary(request, message);
    if (!libraryRoot() && /(?:整理|查找|搜索|查看|管理|清理).{0,6}主库|主库.{0,6}(?:整理|查找|搜索|查看|管理|清理)|(?:帮我|请|^)(?:把.*)?(?:归档|收进资料库)/.test(message)) {
      return { ok: false, needsLibrary: true, error: '还没有主库。请选择文件夹，或发消息「在 D 盘建立主库」。' };
    }
    if (Array.isArray(attachments) && attachments.some(p=>typeof p==='string' && /\.edl$/i.test(p))) {
      return {ok:false,error:'带 EDL 的请求请使用本机「影视取材」入口'};
    }
    if (attachments?.length && manifestIntent(message)) return {ok:false,error:'请使用本机交接清单入口'};
    const userIntent = message;
    const intent = reviewIntent(userIntent);
    const options = {};
    if (!Array.isArray(attachments) || attachments.length > 20) return { ok: false, error: '附件数量无效' };
    if (attachments.length) {
      if (!config.apiKey && !MOCK) return { ok: false, error: '附件问答需先配置模型' };
      const { files } = fileRecords(attachments);
      if (files.length !== attachments.length) return { ok: false, error: '有附件不存在或未经授权，请检查文件和受管目录' };
      if (isHandoffRequest(userIntent)) {
        if (files.some(f=>f.dir)) return {ok:false,error:'交接核对请选文件，不能直接核对文件夹'};
        if (!config.readContent) return {ok:false,error:'交接核对需要开启本机正文读取'};
      }
      if (!files.some(f=>f.dir)) {
        const paths = files.map(f=>f.path);
        options.reviewOnly = intent.active;
        options.exactFocus = intent.focus;
        options.review = (focus,signal) => workspace.run('handoff',{paths,focus:intent.focus || focus,tasks:intent.tasks},signal);
      }
      if (options.reviewOnly) message += '\n本次共选中 ' + files.length + ' 份文件';
      else message += '\n\n我拖进来这些文件:\n' + files.map((file) => '- ' + file.path).join('\n');
      if (message.length > 4000) return { ok: false, error: '路径过长，请减少本次附件数量' };
    }
    const task = !attachments.length && localIntent(message, !config.apiKey && !MOCK);
    if (directory && !attachments.length && task?.type !== 'history') {
      const check = guardPath(access(), directory);
      if (!check.ok || !check.stat.isDirectory()) return { ok: false, error: '所选文件库不可用，请重新选择范围' };
      const scoped = task || localIntent(message, true);
      void startLocal({ ...scoped, directory }, message + ' · ' + directory);
      return { ok: true, local: true };
    }
    if (task) {
      void startLocal(task, message);
      return { ok: true, local: true };
    }
    if (intent.local) return {ok:false,error:'请使用本机功能，未发起模型请求'};
    lastError = '';
    clipboardArmed = /剪贴板|clipboard|剪贴/i.test(userIntent);
    const instance = ensureAgent();
    void instance.run(message, options).finally(() => saveCurrentSession());
    return { ok: true };
  }

  function snapshot() {
    return {
      config: publicAiConfig(config),
      roots: roots(),
      library: libraryRoot(),
      libraryReady: Boolean(libraryRoot()),
      messages: agent?.transcript || [],
      sessions: sessionSummaries(),
      sessionId: currentSessionId,
      running: Boolean(agent?.running || localController),
      classifying,
      plan: agent?.pending?.plan || null,
      classify: lastClassify,
      undo: undoState ? {
        id: undoState.id, title: undoState.title, count: undoState.count, at: undoState.at, undoable: undoState.entries.length > 0,
      } : null,
      index: { size: fileIndex.size, updatedAt: fileIndex.updatedAt, contentCount: fileIndex.contentCount },
      rules: learnedRules.length,
      mock: MOCK,
      hotkey: hotkeyOk,
      error: lastError,
    };
  }

  /* ---------------------------------------------------------------- 方案 */

  async function applyPending(selection) {
    if (applying) return { ok: false, error: '正在执行,稍等' };
    const instance = agent;
    if (!config.enabled || !instance?.pending) return { ok: false, error: '没有待确认的方案' };
    const checked = reviewPlan(instance.pending.plan, selection, access());
    if (!checked.ok) return checked;
    const { plan } = checked;
    applying = true;
    try {
      const result = await applyPlan(plan, {
        roots: access(),
        trashItem: (target) => shell.trashItem(target),
        onProgress: (progress) => sendEvent({ type: 'progress', ...progress }),
      });
      syncIndexApplied(result);
      updateReferences(result.applied);
      learnFromTargets(groupsFromPlan(plan));
      if (result.undo.length) {
        const files = result.summary.moved + result.summary.renamed;
        undoState = {
          id: plan.id, entries: result.undo, title: plan.title, count: files, at: Date.now(),
        };
        saveUndo();
      }
      const allowed = access();
      const files = result.applied.filter((item) => item.to).map(({ from, to }) => {
        const stat = guardPath(allowed, to).stat;
        return {
          name: path.basename(to), path: to, from, size: stat?.size, mtime: stat?.mtimeMs,
          why: `原名 ${path.basename(from)}`, modified: new Date().toISOString(),
        };
      });
      instance.resolvePlan({
        status: 'applied', ok: result.ok, summary: result.summary,
        failures: result.failures.slice(0, 5), undoable: result.undo.length > 0,
      }, files);
      saveCurrentSession();
      const summary = result.summary;
      notify(`整理完成:${summary.moved} 个移动${summary.renamed ? `、${summary.renamed} 个改名` : ''}${summary.trashed ? `、${summary.trashed} 个回收` : ''}`);
      sendPulse();
      return { ok: true, result, undo: Boolean(result.undo.length) };
    } finally {
      applying = false;
    }
  }

  async function undoLast(id) {
    if (busy()) return { ok: false, error: '请先完成当前任务' };
    if (!config.enabled || !id || id !== undoState?.id) return { ok: false, error: '已不是最近一批，未撤销任何文件' };
    if (!roots().length) return { ok: false, error: '尚未授权文件夹' };
    if (!undoState?.entries?.length) return { ok: false, error: '没有可撤销的整理' };
    applying = true;
    try {
      const entries = undoState.entries;
      const result = await undoBatch(entries, { roots: access() });
      const restored = entries.filter((entry) => result.restored.includes(entry.from));
      syncIndexUndo(restored);
      updateReferences(restored.map((item) => ({ from: item.to, to: item.from })));
      const title = undoState.title;
      const remaining = entries.filter((entry) => result.failures.some((failure) => failure.path === (entry.from || entry.path)));
      undoState = remaining.length ? { ...undoState, entries: remaining, count: remaining.length } : null;
      saveUndo();
      const firstError = result.failures[0]?.error;
      agent?.record({
        role: 'result',
        title: '撤销完成',
        text: result.failures.length
          ? `已撤回 ${result.restored.length} 个,${result.failures.length} 个没能还原${firstError ? `:${firstError}` : ''}`
          : `已把 ${result.restored.length} 个文件放回原处`,
        undoable: false,
      });
      notify(result.failures.length ? `撤销完成,${result.failures.length} 个没还原` : '已撤销上一次整理');
      sendPulse();
      return { ok: true, result, title };
    } finally {
      applying = false;
    }
  }

  /* ---------------------------------------------------------------- IPC */

  function registerIpc() {
    const fromAi = (event) => Boolean(win && !win.isDestroyed() && event.sender === win.webContents);
    const canConfig = (event) => fromAi(event) || (typeof isSettingsSender === 'function' && isSettingsSender(event.sender));

    ipcMain.on('cairn:manage-drop', (event, paths) => {
      if ((!fromAi(event) && !host.canDropOnCat?.(event.sender)) || !Array.isArray(paths)) return;
      void manageDrop(paths, fromAi(event)).catch(error => notify('添加失败，' + error.message));
    });
    ipcMain.handle('cairn:ai-workspace', async (event, kind, args = {}) => {
      if (!fromAi(event)) return { ok: false };
      if (kind === 'cancel') {
        workspaceTask?.abort();
        return { ok: true };
      }
      if (busy()) return { ok: false, error: '请先完成当前任务' };
      const controller = new AbortController();
      workspaceTask = controller;
      try {
        if (kind==='exportManifest') {
          const manifest=decodeManifest(args.manifest);
          const save=await dialog.showSaveDialog(win,{title:'保存交接清单（仅新文件）',defaultPath:'MIMICAT-handoff.json',filters:[{name:'JSON',extensions:['json']}]});
          controller.signal.throwIfAborted();
          if (save.canceled || !save.filePath) return {ok:true,value:{saved:false}};
          writeManifest(save.filePath,manifest);
          return {ok:true,value:{saved:true}};
        }
        const value = await workspace.run(kind, args, controller.signal);
        controller.signal.throwIfAborted();
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error: controller.signal.aborted ? '任务已取消' : error.message };
      } finally { workspaceTask = null; }
    });
    ipcMain.handle('cairn:ai-source', async (event, id) => {
      if (!host.isWidgetSender?.(event.sender)) return { ok: false };
      try {
        const file = workspace.source(id);
        const opened = await callbacks.openPath(file, false);
        return { ok: opened };
      } catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('cairn:ai-state', (event) => {
      if (!fromAi(event)) return { ok: false };
      panelReady = true;
      const directory = pendingDirectory;
      pendingDirectory = '';
      return { ...snapshot(), selection: pendingFiles.splice(0), directory };
    });
    ipcMain.handle('cairn:ai-open-file', (event, target, reveal, identity) => {
      if (!fromAi(event) || !config.enabled) return { ok: false };
      if (identity) {
        try { workspace.verify({ path: target, identity }); }
        catch (error) { return { ok: false, error: error.message }; }
      }
      return buildToolbox({ local: true }).run(reveal ? 'reveal_path' : 'open_path', { path: target });
    });
    ipcMain.handle('cairn:ai-pulse', (event) => (fromAi(event) ? libraryPulse() : null));
    ipcMain.handle('cairn:ai-classify', (event, paths) => (fromAi(event) ? classifyPaths(paths) : { ok: false }));
    ipcMain.handle('cairn:ai-approve-library', (event) => (canConfig(event) ? approveLibrary() : { ok: false }));
    ipcMain.handle('cairn:ai-library-tree', (event) => (canConfig(event) ? libraryTree() : { ok: false }));
    ipcMain.handle('cairn:ai-open-library', async (event) => {
      if (!canConfig(event)) return { ok: false };
      const lib = libraryRoot();
      if (!lib || !guardPath(access(), lib).ok) return { ok: false, error: '请先允许访问资料库' };
      const error = await shell.openPath(lib);
      return error ? { ok: false, error } : { ok: true, path: lib };
    });
    ipcMain.handle('cairn:ai-rules-get', (event) => (canConfig(event) ? {
      ok: true, learned: learnedRules, builtin: BUILTIN_RULES, count: learnedRules.length,
    } : { ok: false }));
    ipcMain.handle('cairn:ai-rule-delete', (event, id) => {
      if (!canConfig(event)) return { ok: false };
      learnedRules = learnedRules.filter((rule) => rule.id !== id);
      saveRules();
      return { ok: true, learned: learnedRules };
    });
    ipcMain.handle('cairn:ai-rule-add', (event, payload) => {
      if (!canConfig(event) || !payload || !Array.isArray(payload.paths) || !payload.target) return { ok: false };
      const files = payload.paths.map((target) => ({ name: path.basename(String(target || '')), path: String(target || '') }));
      const rule = ruleFromFiles(files, sanitizeRelative(payload.target, '收件箱'), payload.label);
      if (!rule) return { ok: false, error: '这组文件没有可学习的扩展名' };
      learnedRules = normalizeRules([rule, ...learnedRules]);
      saveRules();
      return { ok: true, rule, learned: learnedRules };
    });
    ipcMain.handle('cairn:common-folders', async (event, action, ids) => {
      try { return await commonFolderAction(event, action, ids); }
      catch (error) { return { ok: false, error: error.message }; }
    });
    ipcMain.handle('cairn:ai-pick-scope', event => fromAi(event) && config.enabled ? pickScope() : { ok: false });
    ipcMain.handle('cairn:ai-pick-library', event => canConfig(event) ? pickLibrary(event, true) : { ok: false });
    ipcMain.handle('cairn:ai-pick-root', event => canConfig(event) ? pickLibrary(event, false) : { ok: false });
    ipcMain.handle('cairn:ai-index', (event) => (canConfig(event) ? {
      ok: true, size: fileIndex.size, updatedAt: fileIndex.updatedAt, contentCount: fileIndex.contentCount, roots: fileIndex.roots,
    } : { ok: false }));
    ipcMain.handle('cairn:ai-index-scan', async (event) => {
      if (!canConfig(event) || !config.enabled) return { ok: false };
      const result = await fileIndex.scan(access(), { maxFiles: 20000, budgetMs: 15000 });
      void enrichContentIndex();
      return {
        ok: true, ...result,
        size: fileIndex.size, contentCount: fileIndex.contentCount, updatedAt: fileIndex.updatedAt,
      };
    });
    ipcMain.on('cairn:ai-resize', (event, payload) => {
      if (!fromAi(event) || !win || win.isDestroyed()) return;
      const bounds = win.getBounds();
      if (payload?.manual) panelAnchor = null;
      const area = panelAnchor?.area ?? screen.getDisplayMatching(bounds).workArea;
      const wantedHeight = typeof payload === 'object' && payload ? payload.height : payload;
      if (Number.isFinite(payload?.width)) {
        panelWidth = Math.max(PANEL_MIN_WIDTH, Math.min(Math.round(payload.width), PANEL_MAX_WIDTH));
      }
      fitPanel(area, {
        width: panelWidth,
        height: Number(wantedHeight) || PANEL_HEIGHT,
      }, bounds);
    });
    ipcMain.handle('cairn:ai-send', (event, text, files, directory) => (fromAi(event) ? startRun(text, files, directory) : { ok: false }));
    ipcMain.handle('cairn:ai-cancel', (event) => {
      if (!fromAi(event)) return false;
      agent?.abort();
      localController?.abort();
      return true;
    });
    ipcMain.handle('cairn:ai-plan-apply', (event, selection) => (fromAi(event) ? applyPending(selection) : { ok: false }));
    ipcMain.handle('cairn:ai-plan-cancel', (event) => {
      if (!fromAi(event) || applying) return { ok: false };
      agent?.resolvePlan({ status: 'cancelled', ok: false });
      agent?.record({ role: 'assistant', text: '好,那先不动。要调整的话,直接跟我说新的想法。' });
      return { ok: true };
    });
    ipcMain.handle('cairn:ai-undo', (event, id) => (fromAi(event) ? undoLast(id) : { ok: false }));
    ipcMain.handle('cairn:ai-clear', (event) => {
      if (!fromAi(event)) return false;
      return newChat();
    });
    ipcMain.handle('cairn:ai-delete-sessions', (event) => {
      if (!canConfig(event) || busy()) return { ok: false, error: '请先结束当前任务或取消待确认的方案' };
      const previous = sessions;
      sessions = [];
      if (!saveSessions()) {
        sessions = previous;
        return { ok: false, error: '无法清空记录，请检查配置目录权限' };
      }
      agent = null;
      workspace.invalidate();
      currentSessionId = newSessionId();
      lastError = '';
      sendEvent({ type: 'sessions-deleted' });
      return { ok: true };
    });
    ipcMain.handle('cairn:ai-sessions', (event) => (fromAi(event) ? sessionSummaries() : []));
    ipcMain.handle('cairn:ai-session-load', (event, id) => (fromAi(event) ? loadSession(id) : { ok: false }));
    ipcMain.handle('cairn:ai-close', (event) => {
      if (!fromAi(event)) return false;
      close();
      return true;
    });

    ipcMain.handle('cairn:ai-config-get', (event) => (canConfig(event) ? {
      config: publicAiConfig(config),
      roots: roots(),
      managedFiles: config.managedFiles.map(file => file.path),
      hotkey: hotkeyOk,
      library: libraryRoot(),
      libraryReady: Boolean(libraryRoot()),
      index: { size: fileIndex.size, updatedAt: fileIndex.updatedAt, contentCount: fileIndex.contentCount },
      rules: learnedRules.length,
    } : { ok: false }));
    ipcMain.handle('cairn:ai-config-set', async (event, patch) => {
      if (!canConfig(event) || !patch || typeof patch !== 'object') return { ok: false };
      const next = { ...config };
      if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
      if (typeof patch.hotkey === 'boolean') next.hotkey = patch.hotkey;
      if (typeof patch.stream === 'boolean') next.stream = patch.stream;
      if (typeof patch.autoClassify === 'boolean') next.autoClassify = patch.autoClassify;
      if (typeof patch.learnRules === 'boolean') next.learnRules = patch.learnRules;
      if (applying) return { ok: false, error: '正在整理，完成后再更改设置' };
      if (typeof patch.shareContent === 'boolean') next.shareContent = patch.shareContent;
      if (typeof patch.readContent === 'boolean') next.readContent = patch.readContent;
      if (!next.readContent) next.shareContent = false;
      if (typeof patch.ocrImages === 'boolean') next.ocrImages = patch.ocrImages;
      if (['format', 'topic', 'hybrid'].includes(patch.classifyMode)) next.classifyMode = patch.classifyMode;
      if (typeof patch.apiKey === 'string' && patch.expectedUrl && patch.expectedUrl !== config.baseUrl) {
        return { ok: false, error: '服务地址已变化，请核对后重新输入密钥' };
      }
      const previous = config;
      try {
        Object.assign(next, await changeCredentials(previous, patch, safeStorage));
      } catch (error) { return { ok: false, error: error.message }; }
      if (config !== previous || applying) return { ok: false, error: '设置已更改，请重试' };
      if (typeof patch.provider === 'string') next.provider = patch.provider;
      if (typeof patch.model === 'string') next.model = patch.model;
      // 通用设置 IPC 只能撤销路径权限。新增路径经系统选择器、拖放确认或建库确认。
      if (Array.isArray(patch.roots)) {
        next.roots = config.roots.filter(root => patch.roots.includes(root));
        next.rootsConfigured = true;
        if (!next.roots.includes(config.libraryRoot)) next.libraryRoot = '';
      }
      if (typeof patch.removeFile === 'string') {
        next.managedFiles = config.managedFiles.filter(file => file.path !== patch.removeFile);
      }
      if (patch.clearFiles === true) next.managedFiles = [];
      if (Number.isFinite(Number(patch.maxSteps))) next.maxSteps = Number(patch.maxSteps);
      try { config = writeAiConfig(configFile(), next); }
      catch (error) { return { ok: false, error: error.message }; }
      // 正在跑的对话保留创建时的配置;下一次 run 会通过 getConfig() 读到新的。
      registerHotkey();
      broadcastConfig();
      restartIndexScan();
      return {
        ok: true, config: publicAiConfig(config), roots: roots(), hotkey: hotkeyOk,
        library: libraryRoot(), libraryReady: Boolean(libraryRoot()),
      };
    });
    ipcMain.handle('cairn:ai-test', async (event) => {
      if (!canConfig(event)) return { ok: false, message: '没有权限' };
      if (MOCK) return { ok: true, message: '演示模式:本地假模型,不联网', model: 'mock', latencyMs: 3 };
      if (!config.apiKey) return { ok: false, message: '还没有填 API Key' };
      try {
        const result = await testConnection({ config });
        return { ok: true, message: `连接成功 · ${result.model} · ${result.latencyMs}ms`, ...result };
      } catch (error) {
        return { ok: false, message: String(error?.message || error) };
      }
    });
    ipcMain.handle('cairn:ai-provider-help', async (event, id, kind) => {
      if (!canConfig(event)) return { ok: false };
      const provider = findProvider(id);
      if (!provider) return { ok: false, error: '未知服务商' };
      const url = kind === 'docs' ? provider.docsUrl : provider.keyUrl;
      if (!url) return { ok: false, error: '这个服务商没有配置帮助链接' };
      try {
        await shell.openExternal(url);
        return { ok: true, url };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    });
  }

  function registerHotkey() {
    try { globalShortcut.unregister(HOTKEY); } catch { /* 忽略 */ }
    hotkeyOk = false;
    if (!config.enabled || config.hotkey === false) return;
    try {
      hotkeyOk = globalShortcut.register(HOTKEY, () => open());
    } catch { hotkeyOk = false; }
  }

  function dispose() {
    try { globalShortcut.unregister(HOTKEY); } catch { /* 忽略 */ }
    try { saveCurrentSession(); } catch { /* 忽略 */ }
    agent?.abort();
    workspaceTask?.abort();
    try { fileIndex.flush(); } catch { /* 忽略 */ }
    try { contentCache.flush(); } catch { /* 忽略 */ }
    try { win?.destroy(); } catch { /* 忽略 */ }
  }

  syncPolicy();
  ocrScriptPath = prepareOcrScript();
  restartIndexScan();

  return {
    open,
    selectFiles,
    close,
    registerIpc,
    registerHotkey,
    dispose,
    snapshot,
    getConfig: () => config,
    getRoots: roots,
    startRun,
    applyPending,
    undoLast,
    classify: classifyPaths,
    approveLibrary,
    getRules: () => learnedRules,
    getLibrary: libraryRoot,
    searchIndex: (query, options) => searchAllowed(query, options, true),
    isMock: MOCK,
  };
}

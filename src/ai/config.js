/**
 * AI 管家的配置。
 *
 * 和桌面布局的 store 分开存:密钥只在主进程使用，持久化时由系统密钥库保护,
 * 不参与 cairn:store 广播,也不下发到任何渲染层。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathKey } from './paths.js';

export const DEFAULT_AI_CONFIG = {
  enabled: true,
  provider: '',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-flash',
  apiKey: '',
  scopeVersion: 1,
  managedFiles: [],
  rootsConfigured: false,
  shareContent: false,
  roots: [],
  maxSteps: 8,
  temperature: 0.3,
  hotkey: true,
  stream: true,
  autoClassify: false,
  classifyMode: 'hybrid',
  libraryRoot: '',
  learnRules: false,
  readContent: true,
  ocrImages: true,
  window: null,
};

const MAX_ROOTS = 12;
const clip = (value, max) => String(value ?? '').trim().slice(0, max);

export function endpoint(input) {
  const value = String(input ?? '').trim();
  if (!value || value.length > 300 || /[?#\\\s]/.test(value)) return '';
  try {
    const url = new URL(value);
    if (url.username || url.password) return '';
    const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return '';
    return url.href.replace(/\/+$/, '');
  } catch { return ''; }
}

export function normalizeAiConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const next = { ...DEFAULT_AI_CONFIG };

  if (typeof source.enabled === 'boolean') next.enabled = source.enabled;
  if (typeof source.hotkey === 'boolean') next.hotkey = source.hotkey;
  if (typeof source.stream === 'boolean') next.stream = source.stream;
  if (typeof source.learnRules === 'boolean') next.learnRules = source.learnRules;
  if (typeof source.readContent === 'boolean') next.readContent = source.readContent;
  if (typeof source.ocrImages === 'boolean') next.ocrImages = source.ocrImages;
  if (['format', 'topic', 'hybrid'].includes(source.classifyMode)) next.classifyMode = source.classifyMode;
  if (typeof source.libraryRoot === 'string' && path.isAbsolute(source.libraryRoot.trim())) {
    next.libraryRoot = path.resolve(source.libraryRoot.trim());
  }

  if (source.baseUrl !== undefined) next.baseUrl = endpoint(source.baseUrl);
  if (typeof source.provider === 'string') next.provider = clip(source.provider, 40);
  const model = clip(source.model, 120);
  if (model) next.model = model;
  if (typeof source.apiKey === 'string') next.apiKey = source.apiKey.trim().slice(0, 400);

  next.rootsConfigured = source.rootsConfigured === true || Boolean(source.roots?.length);
  next.shareContent = source.shareContent === true;
  if (Array.isArray(source.roots)) {
    next.roots = [...new Set(source.roots
      .filter((root) => typeof root === 'string' && path.isAbsolute(root.trim()))
      .map((root) => path.resolve(root.trim())))]
      .slice(0, MAX_ROOTS);
  }

  if (Array.isArray(source.managedFiles)) {
    next.managedFiles = source.managedFiles.filter(item => typeof item?.path === 'string' &&
      path.isAbsolute(item.path) && typeof item.identity === 'string').map(({ path, identity }) => ({ path, identity }));
  }
  const steps = Number(source.maxSteps);
  if (Number.isFinite(steps)) next.maxSteps = Math.max(3, Math.min(12, Math.round(steps)));
  const temperature = Number(source.temperature);
  if (Number.isFinite(temperature)) next.temperature = Math.max(0, Math.min(1.2, temperature));

  // 拖入保存本机引用，归档需要单独确认。
  next.autoClassify = false;
  next.stream = true;
  next.learnRules = false;

  if (source.window && typeof source.window === 'object') {
    const { x, y, width, height } = source.window;
    if ([x, y, width, height].every((value) => Number.isFinite(Number(value)))) {
      next.window = {
        x: Math.round(Number(x)),
        y: Math.round(Number(y)),
        width: Math.round(Number(width)),
        height: Math.round(Number(height)),
      };
    }
  }
  return next;
}

// 同一个密钥只对显式保存时的地址有效。切换端点还需重新允许分享正文。
export async function changeCredentials(config, patch, storage) {
  const custom = patch.provider === 'custom' && patch.baseUrl === undefined;
  const baseUrl = custom ? '' : Object.hasOwn(patch, 'baseUrl') ? endpoint(patch.baseUrl) : config.baseUrl;
  const changed = baseUrl !== config.baseUrl || (patch.provider !== undefined && patch.provider !== config.provider);
  if (!baseUrl && (patch.baseUrl !== undefined || patch.apiKey)) throw new Error('请输入有效的 HTTPS 地址，本机服务可使用 HTTP。请移除账号、参数和片段。');
  if (!changed && typeof patch.apiKey !== 'string') return {};
  const apiKey = typeof patch.apiKey === 'string' ? patch.apiKey.trim() : '';
  if (apiKey.length > 400 || /\s/.test(apiKey)) throw new Error('请检查密钥长度和空白字符');
  const result = { apiKey, baseUrl, encryptedKey: '', keyStatus: '', ...(changed ? { shareContent: false } : {}) };
  if (!apiKey) return result;
  try {
    if (await storage.isAsyncEncryptionAvailable() && storage.getSelectedStorageBackend?.() !== 'basic_text') {
      const encrypted = await storage.encryptStringAsync(JSON.stringify({ baseUrl, apiKey }));
      result.encryptedKey = encrypted.toString('base64');
    }
  } catch { /* 系统密钥库不可用时仅保留内存副本 */ }
  result.keyStatus = result.encryptedKey ? 'protected' : 'session';
  return result;
}

// 旧版本首次添加目录时会连同三个默认位置一起保存，无法区分是否由用户选中。
export function migrateLibraries(raw, formerDefaults) {
  if (raw.scopeVersion === 1) return raw;
  const defaults = new Set(formerDefaults.filter(Boolean).map(pathKey));
  const { roots, libraryRoot } = normalizeAiConfig(raw);
  const kept = roots.filter(root => !defaults.has(pathKey(root)) ||
    (libraryRoot && pathKey(root) === pathKey(libraryRoot)));
  return { ...raw, roots: kept, managedFiles: [],
    libraryRoot: libraryRoot && kept.some(root => pathKey(root) === pathKey(libraryRoot)) ? libraryRoot : '' };
}

export function shouldOfferFolders(config, settings) {
  return config.enabled && !settings.commonFoldersShown && !config.rootsConfigured &&
    !config.roots.length && !config.managedFiles.length && !config.libraryRoot;
}

export function withLibrary(config, picked, primary) {
  const roots = config.roots.filter(root => pathKey(root) !== pathKey(picked) &&
    !(primary && config.libraryRoot && pathKey(root) === pathKey(config.libraryRoot)));
  return { ...config, rootsConfigured: true, roots: primary ? [picked, ...roots] : [...roots, picked],
    libraryRoot: primary ? picked : config.libraryRoot };
}

export async function readAiConfig(file, storage, formerDefaults = []) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    return normalizeAiConfig(error.code === 'ENOENT' ? {} : { enabled: false, rootsConfigured: true });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return normalizeAiConfig({ enabled: false, rootsConfigured: true });
  const next = normalizeAiConfig(migrateLibraries(raw, formerDefaults));
  if (raw?.encryptedKey) {
    next.encryptedKey = raw.encryptedKey;
    next.apiKey = '';
    next.keyStatus = 'locked';
    try {
      const { result } = await storage.decryptStringAsync(Buffer.from(raw.encryptedKey, 'base64'));
      const stored = JSON.parse(result);
      if (next.baseUrl && stored.baseUrl === next.baseUrl && typeof stored.apiKey === 'string') {
        next.apiKey = stored.apiKey;
        next.keyStatus = 'protected';
      }
    } catch { /* 保留无法解密的密文，允许用户解锁后重启或主动清除 */ }
  } else if (next.apiKey) {
    if (!next.baseUrl) return { ...next, apiKey: '', keyStatus: 'invalid' };
    try {
      Object.assign(next, await changeCredentials(next, { apiKey: next.apiKey }, storage));
      if (next.encryptedKey) return writeAiConfig(file, next);
      next.keyStatus = 'legacy';
    } catch { next.keyStatus = 'legacy'; }
  }
  return next;
}

export function writeAiConfig(file, data) {
  if (data.roots?.length > MAX_ROOTS) throw new Error('最多授权 12 个目录，请先移除不再使用的目录');
  const next = normalizeAiConfig(data);
  const { apiKey, ...disk } = next;
  if (data.encryptedKey) disk.encryptedKey = data.encryptedKey;
  const tmp = file + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* Windows */ }
  } catch { throw new Error('无法写入 AI 设置，请检查磁盘空间和目录权限'); }
  return { ...next, encryptedKey: data.encryptedKey || '', keyStatus: data.encryptedKey ? data.keyStatus : apiKey ? 'session' : '' };
}

/** 给渲染层看的配置:永不包含 apiKey 明文。 */
export function publicAiConfig(config) {
  const key = String(config.apiKey || '');
  return {
    enabled: config.enabled !== false,
    provider: config.provider || '',
    baseUrl: config.baseUrl,
    model: config.model,
    hasKey: key.length > 0,
    keyHint: key.length > 8 ? `••••${key.slice(-4)}` : key ? '••••' : '',
    keyStatus: config.keyStatus || '',
    roots: [...config.roots],
    managedCount: config.managedFiles?.length || 0,
    maxSteps: config.maxSteps,
    hotkey: config.hotkey !== false,
    stream: config.stream !== false,
    autoClassify: config.autoClassify !== false,
    classifyMode: config.classifyMode,
    libraryRoot: config.libraryRoot,
    learnRules: config.learnRules !== false,
    shareContent: config.shareContent === true,
    readContent: config.readContent !== false,
    ocrImages: config.ocrImages !== false,
  };
}

/** 把窗口位置限制在可见区域内,避免拔掉显示器后窗口跑到屏幕外。 */
export function clampBounds(bounds, workArea) {
  const width = Math.max(560, Math.min(Number(bounds.width) || 760, workArea.width));
  const height = Math.max(420, Math.min(Number(bounds.height) || 600, workArea.height));
  const x = Math.min(Math.max(Number(bounds.x) || 0, workArea.x), workArea.x + workArea.width - width);
  const y = Math.min(Math.max(Number(bounds.y) || 0, workArea.y), workArea.y + workArea.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/**
 * 文件访问的唯一入口:所有 AI 工具都先过这里。
 *
 * 规则:
 *   - 只认绝对路径;
 *   - 只允许用户指定的库和单独拖入的文件;
 *   - 符号链接 / junction 指向根目录外的,一律拒绝;
 *   - 隐藏文件、系统文件、垃圾桶、node_modules、.git 不参与扫描和整理。
 */
import fs from 'node:fs';
import path from 'node:path';

const CASE_INSENSITIVE = process.platform === 'win32';

export const DEFAULT_CATEGORIES = {
  image: { label: '图片', exts: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.heic', '.ico', '.psd', '.ai', '.raw'] },
  document: { label: '文档', exts: ['.doc', '.docx', '.odt', '.rtf', '.md', '.txt', '.tex', '.pages'] },
  pdf: { label: 'PDF', exts: ['.pdf'] },
  sheet: { label: '表格', exts: ['.xls', '.xlsx', '.csv', '.ods', '.numbers'] },
  slide: { label: '演示', exts: ['.ppt', '.pptx', '.odp', '.key'] },
  video: { label: '视频', exts: ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.flv', '.wmv', '.m4v'] },
  audio: { label: '音频', exts: ['.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac', '.opus', '.wma'] },
  archive: { label: '压缩包', exts: ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz'] },
  installer: { label: '安装包', exts: ['.exe', '.msi', '.msix', '.dmg', '.pkg', '.deb', '.rpm', '.appimage', '.apk'] },
  code: { label: '代码', exts: ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.cpp', '.h', '.hpp', '.cs', '.go', '.rs', '.sh', '.ps1', '.bat', '.sql', '.php', '.rb', '.swift', '.kt'] },
  shortcut: { label: '快捷方式', exts: ['.lnk', '.url', '.webloc', '.desktop'] },
  font: { label: '字体', exts: ['.ttf', '.otf', '.woff', '.woff2'] },
};

const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss',
  '.html', '.htm', '.xml', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.csv', '.tsv', '.log', '.py',
  '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.go', '.rs', '.sh', '.ps1', '.bat', '.sql', '.srt', '.lrc',
  '.gitignore', '.env', '.properties', '.gradle', '.makefile',
]);

const IGNORED_NAMES = new Set([
  'desktop.ini', 'thumbs.db', '.ds_store', 'icon\r', '$recycle.bin', 'system volume information',
  'node_modules', '.git', '.svn', '.hg', '.idea', '.vscode', '__pycache__', '.cache', '.pnpm-store',
  'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp',
]);

const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const lower = (value) => (CASE_INSENSITIVE ? value.toLowerCase() : value);

export function isIgnoredName(name) {
  const base = String(name || '').trim();
  if (!base) return true;
  if (IGNORED_NAMES.has(base.toLowerCase())) return true;
  if (base.startsWith('.')) return true;
  if (/^(?:ai-(?:config|content|index|sessions|rules|undo|workspace)|mimicat|credentials?|secrets?|service[-_]account)\.json$|^(?:id_rsa|id_ed25519|id_ecdsa)$|\.(?:pem|pfx|p12|key|kdbx|jks)$/i.test(base)) return true;
  if (base.startsWith('~$')) return true; // Office 临时文件
  if (base.endsWith('.tmp') || base.endsWith('.crdownload') || base.endsWith('.part')) return true;
  return false;
}

export function isTextFile(name) {
  const lowerName = String(name || '').toLowerCase();
  const ext = path.extname(lowerName);
  if (TEXT_EXTS.has(ext)) return true;
  return ['makefile', 'readme', 'license', 'dockerfile'].includes(lowerName);
}

/** 快捷方式默认不搬:搬走桌面 .lnk 容易让用户以为快捷方式坏了。 */
export function isShortcutFile(name) {
  return /\.(lnk|url|webloc|desktop)$/i.test(String(name || ''));
}

export function categoryOf(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  for (const [key, value] of Object.entries(DEFAULT_CATEGORIES)) {
    if (value.exts.includes(ext)) return key;
  }
  return 'other';
}

export function categoryLabel(key) {
  return DEFAULT_CATEGORIES[key]?.label ?? '其他';
}

export function humanSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[index]}`.replace('.0 ', ' ');
}

export function ageInDays(mtime, now = Date.now()) {
  const time = Number(mtime);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.floor((now - time) / 86400000));
}

export function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

/** 最近的存在祖先的 realpath + 剩余段:目标可能还不存在(比如要新建的文件夹)。 */
export function realPathLoose(target) {
  let cursor = path.resolve(target);
  const rest = [];
  for (let i = 0; i < 64; i += 1) {
    try {
      const real = fs.realpathSync.native(cursor);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch (error) {
      if (error.code !== 'ENOENT') return null;
      // 悬空链接不是可安全创建的路径。
      try { fs.lstatSync(cursor); return null; } catch (err) { if (err.code !== 'ENOENT') return null; }
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      rest.push(path.basename(cursor));
      cursor = parent;
    }
  }
  return null;
}

export const pathKey = (target) => lower(path.resolve(target));
export const fileIdentity = (stat) => [stat.dev, stat.ino, stat.birthtimeMs].join('/');

export function accessScope(directories, files = []) {
  return { directories, files: new Map(files.map(file => [pathKey(file.path), file])) };
}

export function covers(scope, target) {
  const dirs = Array.isArray(scope) ? scope : scope.directories;
  return Boolean(scope.files?.has(pathKey(target))) || dirs.some(root => isInside(root, target));
}

// 先做纯字符串判断，库外路径在授权前不调用 stat / realpath。
export function guardPath(scope, target, options = {}) {
  const { mustExist = true, allowRoot = true, restore = false } = options;
  if (typeof target !== 'string' || !target.trim()) return { ok: false, error: '路径为空' };
  if (target.includes('\0') || !path.isAbsolute(target)) return { ok: false, error: '需要合法的绝对路径' };
  const resolved = path.resolve(target);
  // 旧调用方传目录数组时，兼容 Windows 系统临时目录的 8.3 别名。
  const legacy = Array.isArray(scope);
  const dirs = legacy ? scope.map(realPathLoose).filter(Boolean) : scope?.directories || [];
  const exact = scope?.files?.get(pathKey(resolved));
  const alias = legacy && dirs.length && realPathLoose(resolved);
  if (!exact && !dirs.some(root => isInside(root, alias || resolved))) {
    return { ok: false, outside: true, error: '不在允许的文件夹内，请先授权' };
  }
  const real = alias || realPathLoose(resolved);
  if (!real || (!legacy && pathKey(real) !== pathKey(resolved))) return { ok: false, error: '无法核验路径或链接指向其他位置' };
  const inLibrary = dirs.some(root => isInside(root, real) &&
    (!path.relative(root, real) || !path.relative(root, real).split(path.sep).some(isIgnoredName)));
  if (!inLibrary && (!exact || isIgnoredName(path.basename(real)))) {
    return { ok: false, error: '已排除隐藏目录、密钥或私有配置文件' };
  }
  if (!allowRoot && dirs.some(root => isInside(real, root))) {
    return { ok: false, error: '不能改动库目录或其上级目录' };
  }

  let stat = null;
  try { stat = fs.statSync(resolved); } catch { stat = null; }
  if (!inLibrary) {
    if (restore && !stat) {
      // 撤销仅允许恢复到原路径，不能顺带创建未授权的父目录。
      if (!fs.existsSync(path.dirname(real))) return { ok: false, error: '原文件夹已不存在，请先恢复原文件夹' };
    } else if (!stat?.isFile() || fileIdentity(stat) !== exact.identity) {
      return { ok: false, error: '单独授权的文件已失效，请重新拖入' };
    }
  }
  if (mustExist && !stat) return { ok: false, error: `找不到这个文件或文件夹:${resolved}` };

  return { ok: true, path: resolved, real, stat, exists: Boolean(stat), individual: !inLibrary };
}

export function individualFiles(scope) {
  const result = [];
  for (const file of scope.files?.values() || []) {
    const check = guardPath(scope, file.path);
    if (check.ok && check.stat.isFile()) result.push({
      name: path.basename(file.path), path: file.path, dir: false,
      size: check.stat.size, mtime: check.stat.mtimeMs,
    });
  }
  return result;
}

/** 让 roots 变成真实路径并去重;不存在的根目录直接丢掉。 */
export function normalizeRoots(roots, { pinned = false } = {}) {
  const out = [];
  for (const root of Array.isArray(roots) ? roots : []) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) continue;
    let real;
    try { real = fs.realpathSync.native(root); } catch { continue; }
    if (pinned && pathKey(real) !== pathKey(root)) continue;
    let stat;
    try { stat = fs.statSync(real); } catch { continue; }
    if (!stat.isDirectory()) continue;
    if (out.some((entry) => lower(entry) === lower(real))) continue;
    out.push(real);
  }
  return out;
}

export function validateFileName(name, { current = '' } = {}) {
  const value = String(name ?? '').trim();
  if (!value) return { ok: false, error: '新文件名为空' };
  if (value.length > 120) return { ok: false, error: '文件名过长(最多 120 字)' };
  if (/[\\/:*?"<>|\x00-\x1f]/.test(value)) return { ok: false, error: '文件名不能包含 \\ / : * ? " < > |' };
  if (value === '.' || value === '..') return { ok: false, error: '文件名非法' };
  if (WIN_RESERVED.test(value)) return { ok: false, error: '这是 Windows 保留文件名' };
  if (current && lower(value) === lower(current)) return { ok: false, error: '新名字和原名一样' };
  return { ok: true, name: value };
}

export function uniquePath(dir, name) {
  const target = path.join(dir, name);
  if (!fs.existsSync(target)) return target;
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

/**
 * 广度遍历:限制深度、数量、耗时,绝不跟符号链接目录,默认跳过隐藏/系统项。
 * 返回 { name, path, dir, size, mtime }。
 */
export async function collectFiles(root, options = {}) {
  const {
    maxDepth = 4, maxFiles = 4000, deadline = Date.now() + 3000, includeDirs = false,
  } = options;
  const out = [];
  let scanned = 0;
  const base = realPathLoose(root);
  if (!base || (options.pinned && pathKey(base) !== pathKey(root))) return { files: [], scanned: 0 };
  let queue = [{ dir: root, depth: 0 }];
  while (queue.length && out.length < maxFiles && Date.now() < deadline) {
    const next = [];
    for (const item of queue) {
      if (out.length >= maxFiles || Date.now() >= deadline) break;
      if (options.cancelled?.()) return { files: [], scanned: 0 };
      const real = realPathLoose(item.dir);
      if (!real || pathKey(real) !== pathKey(path.join(base, path.relative(root, item.dir)))) continue;
      let entries;
      try { entries = await fs.promises.readdir(item.dir, { withFileTypes: true }); }
      catch {
        if (!item.depth && options.requireRoot) throw new Error('无法读取文件夹');
        continue;
      }
      for (const entry of entries) {
        if (out.length >= maxFiles || Date.now() >= deadline) break;
        if (options.cancelled?.()) return { files: [], scanned: 0 };
        if (isIgnoredName(entry.name)) continue;
        const full = path.join(item.dir, entry.name);
        let stat = null;
        try { stat = await fs.promises.lstat(full); } catch { continue; }
        if (stat.isSymbolicLink()) continue;
        scanned += 1;
        if (stat.isDirectory()) {
          if (includeDirs) out.push({ name: entry.name, path: full, dir: true, size: 0, mtime: stat.mtimeMs });
          if (item.depth + 1 <= maxDepth) next.push({ dir: full, depth: item.depth + 1 });
        } else if (stat.isFile()) {
          out.push({ name: entry.name, path: full, dir: false, size: stat.size, mtime: stat.mtimeMs });
        }
      }
    }
    queue = next;
  }
  return { files: out, scanned };
}

// 仅在用户点击扫描后调用。只返回汇总数字，不向索引、正文缓存或会话写入。
export async function previewFolder(root, cancelled = () => false) {
  const [real] = normalizeRoots([root], { pinned: true });
  if (!real || isIgnoredName(path.basename(real))) throw new Error('目录不可用或指向其他位置');
  const deadline = Date.now() + 3000;
  const { files } = await collectFiles(real, {
    maxDepth: 3, maxFiles: 2000, deadline, pinned: true, requireRoot: true, cancelled,
  });
  if (cancelled()) throw new Error('已取消');
  const categories = new Map();
  let bytes = 0;
  for (const file of files) {
    bytes += file.size;
    const type = categoryLabel(categoryOf(file.name));
    categories.set(type, (categories.get(type) || 0) + 1);
  }
  return {
    count: files.length, size: humanSize(bytes),
    limited: files.length >= 2000 || Date.now() >= deadline,
    top: [...categories].sort((a,b) => b[1] - a[1]).slice(0, 2),
  };
}

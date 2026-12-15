/**
 * 本地文件索引:分类之后文件有家了,搜索就不该每次全盘扫。
 *
 * - 启动后在后台扫一遍受管目录(有上限),之后按 mtime/size 增量更新;
 * - 分类/整理/撤销后主动更新,保证刚归档的文件马上搜得到;
 * - 索引只是「快速候选」,内容搜索仍然走真实文件扫描。
 */
import fs from 'node:fs';
import path from 'node:path';
import { categoryOf, collectFiles, covers, humanSize, individualFiles } from './paths.js';

const VERSION = 1;
const MAX_ENTRIES = 30000;

function keyOf(target) {
  return process.platform === 'win32' ? String(target).toLowerCase() : String(target);
}

function normalizeEntry(raw) {
  if (!raw || typeof raw.path !== 'string' || !raw.path) return null;
  return {
    path: raw.path,
    name: String(raw.name || path.basename(raw.path)),
    root: String(raw.root || ''),
    size: Number(raw.size) || 0,
    mtime: Number(raw.mtime) || 0,
    category: String(raw.category || categoryOf(raw.name)),
    indexedAt: Number(raw.indexedAt) || Date.now(),
    ...(raw.snippet ? { snippet: String(raw.snippet).slice(0, 300) } : {}),
    ...(raw.textChars ? { textChars: Number(raw.textChars) } : {}),
  };
}

export function createFileIndex(file) {
  let data = { version: VERSION, updatedAt: 0, roots: [], entries: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.version === VERSION && parsed.entries && typeof parsed.entries === 'object') {
      data = {
        version: VERSION,
        updatedAt: Number(parsed.updatedAt) || 0,
        roots: Array.isArray(parsed.roots) ? parsed.roots.filter((root) => typeof root === 'string') : [],
        entries: parsed.entries,
      };
    }
  } catch { /* 首次运行 / 文件损坏 */ }

  let generation = 0;
  let saveTimer = null;

  function restrict(roots, canRead) {
    generation++;
    const directories = roots.directories || roots;
    const retained = data.roots.filter(root => directories.includes(root));
    let changed = retained.length !== data.roots.length;
    if (changed) { data.roots = retained; data.updatedAt = 0; }
    for (const [key, entry] of Object.entries(data.entries)) {
      if (!covers(roots, entry.path)) {
        delete data.entries[key];
        changed = true;
      } else if (entry.snippet && !canRead(entry.path)) {
        delete entry.snippet;
        delete entry.textChars;
        changed = true;
      }
    }
    if (changed) flush();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 700);
  }

  function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const entries = Object.entries(data.entries).slice(-MAX_ENTRIES);
      const payload = { version: VERSION, updatedAt: data.updatedAt, roots: data.roots, entries: Object.fromEntries(entries) };
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* 索引坏了不影响主流程 */ }
  }

  function upsert(entry) {
    const normalized = normalizeEntry(entry);
    if (!normalized) return;
    data.entries[keyOf(normalized.path)] = { ...normalized, indexedAt: Date.now() };
    scheduleSave();
  }

  function upsertPath(target, root = '') {
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile()) return null;
      const current = data.entries[keyOf(target)];
      if (current && current.size === stat.size && current.mtime === stat.mtimeMs) return current;
      const entry = {
        path: target,
        name: path.basename(target),
        root,
        size: stat.size,
        mtime: stat.mtimeMs,
        category: categoryOf(path.basename(target)),
      };
      upsert(entry);
      return entry;
    } catch { return null; }
  }

  function remove(target) {
    const key = keyOf(target);
    if (!data.entries[key]) return false;
    delete data.entries[key];
    scheduleSave();
    return true;
  }

  function upsertSnippet(target, text) {
    const entry = data.entries[keyOf(target)];
    if (!entry || !text) return false;
    entry.snippet = String(text).slice(0, 300);
    entry.textChars = String(text).length;
    scheduleSave();
    return true;
  }

  function listMissingSnippets(limit = 60) {
    const out = [];
    for (const entry of Object.values(data.entries)) {
      if (entry.snippet) continue;
      out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  function has(target) {
    return Boolean(data.entries[keyOf(target)]);
  }

  function search(query, options = {}) {
    const text = String(query || '').trim().toLowerCase();
    if (!text) return { matches: [], total: 0 };
    const limit = Math.max(1, Math.min(Number(options.limit) || 40, 80));
    const tokens = text.split(/\s+/).filter(Boolean).slice(0, 6);
    const extensions = Array.isArray(options.extensions)
      ? options.extensions.map((ext) => String(ext).toLowerCase()).map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
      : [];
    const since = Number(options.sinceDays) > 0 ? Date.now() - Number(options.sinceDays) * 86400000 : 0;
    const scored = [];
    let total = 0;

    for (const entry of Object.values(data.entries)) {
      if (options.scope && !covers(options.scope, entry.path)) continue;
      const name = String(entry.name || '').toLowerCase();
      const fullPath = String(entry.path || '').toLowerCase();
      const snippet = options.content === false ? '' : String(entry.snippet || '').toLowerCase();
      if (!tokens.every((token) => name.includes(token) || fullPath.includes(token) || snippet.includes(token))) continue;
      if (extensions.length && !extensions.includes(path.extname(name))) continue;
      if (since && entry.mtime < since) continue;
      let score = 0;
      if (name === text) score = 120;
      else if (name.startsWith(text)) score = 90;
      else if (name.includes(text)) score = 60;
      else score = 20;
      for (const token of tokens) {
        const at = name.indexOf(token);
        if (at === 0) score += 8;
        else if (at > 0) score += 4;
        else if (snippet.includes(token)) score += 6;
        else if (fullPath.includes(token)) score += 1;
      }
      const contentHit = Boolean(snippet) && tokens.some((token) => snippet.includes(token));
      total += 1;
      scored.push({ entry, score, contentHit });
    }

    scored.sort((a, b) => b.score - a.score || b.entry.mtime - a.entry.mtime);
    return {
      total,
      updatedAt: data.updatedAt,
      matches: scored.slice(0, limit).map(({ entry, contentHit }) => ({
        name: entry.name,
        path: entry.path,
        size: entry.size,
        sizeText: humanSize(entry.size),
        mtime: entry.mtime,
        category: entry.category,
        root: entry.root,
        why: contentHit ? '内容' : tokens.every((token) => entry.name.toLowerCase().includes(token)) ? '文件名' : '路径',
        ...(contentHit ? { snippet: entry.snippet } : {}),
      })),
    };
  }

  async function scan(roots, options = {}) {
    const revision = ++generation;
    const started = Date.now();
    const startedAt = started;
    const allowed = [...new Set(roots.directories || roots)];
    const entries = {};
    let scanned = 0;
    const deadline = started + (Number(options.budgetMs) || 9000);
    const maxFiles = Number(options.maxFiles) || 20000;
    for (const file of individualFiles(roots)) {
      const old = data.entries[keyOf(file.path)];
      entries[keyOf(file.path)] = old && old.size === file.size && old.mtime === file.mtime ? old : normalizeEntry(file);
      scanned++;
    }
    for (const root of allowed) {
      if (revision !== generation) return { cancelled: true };
      if (Date.now() >= deadline) break;
      const collected = await collectFiles(root, {
        maxDepth: 6, pinned: !Array.isArray(roots), cancelled: () => revision !== generation,
        maxFiles: Math.max(100, maxFiles - Object.keys(entries).length),
        deadline: Math.min(deadline, Date.now() + 5000),
      });
      for (const file of collected.files) {
        if (file.dir) continue;
        const entry = normalizeEntry({
          path: file.path,
          name: file.name,
          root,
          size: file.size,
          mtime: file.mtime,
          category: categoryOf(file.name),
        });
        if (!entry) continue;
        const old = data.entries[keyOf(entry.path)];
        if (old?.snippet && old.size === entry.size && old.mtime === entry.mtime) {
          entry.snippet = old.snippet;
          entry.textChars = old.textChars;
        }
        entries[keyOf(entry.path)] = entry;
        scanned += 1;
        if (scanned >= maxFiles) break;
      }
      if (scanned >= maxFiles) break;
    }
    if (revision !== generation) return { cancelled: true };
    // 只保留本轮仍授权且扫描期间新增或更新的文件。
    for (const [key, entry] of Object.entries(data.entries)) {
      if (entry.indexedAt >= startedAt && covers(roots, entry.path)) entries[key] = entry;
    }
    data.entries = entries;
    data.updatedAt = Date.now();
    data.roots = allowed;
    flush();
    return { scanned, entries: Object.keys(data.entries).length, ms: Date.now() - started };
  }

  return {
    restrict,
    upsert,
    upsertPath,
    upsertSnippet,
    listMissingSnippets,
    remove,
    has,
    search,
    scan,
    flush,
    get size() { return Object.keys(data.entries).length; },
    get contentCount() { return Object.values(data.entries).filter((entry) => entry.snippet).length; },
    get updatedAt() { return data.updatedAt; },
    get roots() { return [...data.roots]; },
  };
}

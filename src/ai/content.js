/**
 * 正文缓存:按 path + mtime + size 缓存提取结果,重复分类/搜索不再重新解析。
 * 文本最多保留 4000 字,条目最多 4000 个,文件落在 userData。
 */
import fs from 'node:fs';
import path from 'node:path';

const VERSION = 1;
const MAX_ENTRIES = 4000;
const MAX_TEXT = 4000;

const keyOf = (target) => (process.platform === 'win32' ? String(target).toLowerCase() : String(target));

export function createContentCache(file) {
  let data = { version: VERSION, entries: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version === VERSION && parsed.entries && typeof parsed.entries === 'object') data = parsed;
  } catch { /* 首次 */ }

  let timer = null;
  function flush() {
    clearTimeout(timer);
    timer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const keys = Object.keys(data.entries);
      if (keys.length > MAX_ENTRIES) {
        for (const key of keys.slice(0, keys.length - MAX_ENTRIES)) delete data.entries[key];
      }
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* 忽略 */ }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(flush, 900);
  }

  return {
    get(target, stat) {
      const entry = data.entries[keyOf(target)];
      if (!entry) return null;
      if (stat && (entry.mtime !== stat.mtimeMs || entry.size !== stat.size)) return null;
      return { ...entry };
    },
    set(target, stat, result) {
      if (!stat || !result) return;
      const text = String(result.text || '').slice(0, MAX_TEXT);
      data.entries[keyOf(target)] = {
        mtime: stat.mtimeMs,
        size: stat.size,
        text,
        method: String(result.method || ''),
        ok: Boolean(result.ok && text),
        at: Date.now(),
      };
      schedule();
    },
    restrict(allowed) {
      let changed = false;
      for (const key of Object.keys(data.entries)) {
        if (!allowed(key)) { delete data.entries[key]; changed = true; }
      }
      if (changed) flush();
    },
    flush,
    get size() { return Object.keys(data.entries).length; },
  };
}

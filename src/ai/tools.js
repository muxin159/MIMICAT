/**
 * AI 能用的工具。全部是"读 + 提方案 + 安全写入",
 * 真正的文件移动只发生在用户确认方案之后(plans.js)。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ageInDays, categoryLabel, categoryOf, collectFiles, guardPath, individualFiles, humanSize, isIgnoredName, isTextFile,
} from './paths.js';
import { validatePlan } from './plans.js';
import { isExtractable } from './extract.js';

const iso = (ms) => new Date(Number(ms) || Date.now()).toISOString();

const planOpSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    op: { type: 'string', enum: ['move', 'rename', 'mkdir', 'trash'] },
    from: { type: 'string', description: 'move 的源文件绝对路径' },
    toDir: { type: 'string', description: 'move 的目标文件夹绝对路径' },
    path: { type: 'string', description: 'rename/trash 的源路径,mkdir 的新文件夹绝对路径' },
    name: { type: 'string', description: 'rename 的新文件名(不含路径)' },
    reason: { type: 'string', description: '这一项为什么这样处理,一句话' },
  },
  required: ['op'],
};

export const TOOL_SPECS = [
  {
    type: 'function',
    function: {
      name: 'request_library',
      description: '主库未设置且用户需要归档或管理主库时，暂停并请求用户指定主库。不能替用户选择盘符或授权路径。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'folder_overview',
      description: '扫描一个文件夹(默认仅已授权的文件库)的构成:文件数、类型分布、最新/最大文件、久未使用的安装包、疑似重复。整理或清理前先调用它。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '要扫描的绝对路径;省略时扫描所有允许目录' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_directory',
      description: '列出文件夹第一层的文件和子文件夹。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '文件夹绝对路径' },
          limit: { type: 'number', description: '最多返回多少项,默认 80' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_index',
      description: '在本地文件索引里快速找文件(分类/整理后即时更新)。找文件的第一个工具;索引没结果或要搜正文再用 search_files。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词,空格分隔多个词' },
          extensions: { type: 'array', items: { type: 'string' }, description: '只要这些扩展名' },
          sinceDays: { type: 'number', description: '只要最近 N 天修改过的' },
          limit: { type: 'number', description: '最多返回多少条,默认 30' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: '按文件名关键词在允许目录里找文件,可按扩展名、修改时间过滤;文件名找不到时可以用 content=true 搜正文(支持 PDF / docx / pptx / xlsx / 图片 OCR,较慢)。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词,空格分隔多个词(需同时匹配)' },
          path: { type: 'string', description: '从哪个绝对路径开始找;省略时找所有允许目录' },
          extensions: { type: 'array', items: { type: 'string' }, description: '只要这些扩展名,如 [".pdf",".docx"]' },
          sinceDays: { type: 'number', description: '只要最近 N 天修改过的' },
          content: { type: 'boolean', description: '是否搜索文本文件内容(较慢),默认 false' },
          limit: { type: 'number', description: '最多返回多少条,默认 30' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_text_file',
      description: '读取一个文件的正文:文本 / PDF / docx / pptx / xlsx / 图片 OCR。用来判断内容。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '文件绝对路径' },
          maxChars: { type: 'number', description: '最多读取多少字符,默认 3000,上限 12000' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_info',
      description: '一次查看多个文件/文件夹的名称、大小、类型、修改时间;文本文件还会附带开头。用户拖进文件或点名几个文件时先用它。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          paths: { type: 'array', items: { type: 'string' }, description: '最多 20 个绝对路径' },
          preview: { type: 'boolean', description: '是否读取文本文件开头,默认 true' },
        },
        required: ['paths'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_clipboard',
      description: '读取当前剪贴板里的文字(最多 12000 字)。用户说“剪贴板”时用它;不要主动读与任务无关的剪贴板内容。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          maxChars: { type: 'number', description: '最多读多少字符,默认 4000' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_duplicates',
      description: '找出同一文件夹里疑似内容相同的文件(按大小 + 内容哈希),返回重复组和可节省的空间。大于 64MB 的文件不参与,避免误判。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '要检查的绝对路径;省略时检查所有允许目录' },
          minSizeMb: { type: 'number', description: '只检查大于这个大小的文件,默认 1MB' },
          limit: { type: 'number', description: '最多返回几组,默认 8' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_plan',
      description: [
        '提交一个文件整理方案给用户确认。这是唯一能改动文件的方式,不会立即执行。',
        '规则:',
        '1. 每个文件最多出现在一个操作里;from/path 必须是工具查到的真实绝对路径。',
        '2. 按内容/项目分组优先于按扩展名;文件夹数量尽量 ≤ 5,名字要具体(如「2026 报价单」)。',
        '3. 默认只 move/rename/mkdir。trash 只用于明显垃圾(如半年前的安装包、重复的下载副本),并在 reason 里说明。',
        '4. 不要动隐藏文件、系统文件、正在使用的项目文件;拿不准就放进「待确认」文件夹或不解。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', description: '方案标题,如「桌面整理:按项目归 3 组」' },
          summary: { type: 'string', description: '给用户看的两三句话:打算怎么分、为什么' },
          operations: { type: 'array', items: planOpSchema, description: '具体操作列表' },
        },
        required: ['title', 'summary', 'operations'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember_rule',
      description: '记住一条分类规则:以后命中的文件直接放进资料库的某个文件夹。用户说“以后这类都放…”时用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          target: { type: 'string', description: '资料库内的相对目录,如 财务/发票' },
          extensions: { type: 'array', items: { type: 'string' }, description: '扩展名,如 [".pdf"]' },
          nameContains: { type: 'string', description: '文件名里包含的词,如“发票”' },
          label: { type: 'string', description: '给用户看的规则名' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'arrange_widgets',
      description: '把 MIMICAT 自己的桌面小组件(日历/便签/音乐)摆到屏幕某一侧。只动猫的组件,不碰用户文件、不碰别的软件窗口。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          items: {
            type: 'array',
            description: '要摆的组件,最多 6 个',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                type: { type: 'string', enum: ['calendar', 'note', 'music'] },
                anchor: {
                  type: 'string',
                  enum: ['left-top', 'left-center', 'left-bottom', 'right-top', 'right-center', 'right-bottom', 'center'],
                  description: '放在屏幕哪个位置,默认 right-top',
                },
              },
              required: ['type'],
            },
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_path',
      description: '用系统默认程序打开一个文件或文件夹。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { path: { type: 'string', description: '绝对路径' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reveal_path',
      description: '在文件管理器里定位并选中一个文件。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { path: { type: 'string', description: '文件绝对路径' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_note',
      description: '把内容写进桌面便签(没有便签会自动新建一个)。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: '要写入的纯文本,可以多行' },
          append: { type: 'boolean', description: 'true 追加到便签末尾,false 覆盖便签正文;默认追加' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_structured_note',
      description: '把一段可能无序的文字整理成桌面便签:待办、提醒、其他必须分开,不要混成一张清单。待办是要做的事;提醒必须有明确时间;其他是信息、想法、备注。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          todos: { type: 'array', items: { type: 'string' }, description: '要做的事,只放真正的行动项' },
          reminders: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                text: { type: 'string', description: '提醒内容' },
                when: { type: 'string', description: '提醒时间,必须是 ISO 8601 且带时区,例如 2026-12-13T15:00:00+08:00' },
              },
              required: ['text', 'when'],
            },
            description: '有明确日期/时间的提醒;时间不明确的不要放这里',
          },
          others: { type: 'array', items: { type: 'string' }, description: '不属于待办/提醒的信息、想法、备注' },
        },
        required: ['todos', 'reminders', 'others'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_reminder',
      description: '给桌面便签加一条到点提醒(会弹系统通知、猫也会冒泡)。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: '提醒内容' },
          inMinutes: { type: 'number', description: '多少分钟后提醒,1 到 43200' },
        },
        required: ['text', 'inMinutes'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_calendar_event',
      description: '在桌面日历上添加一个日程。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          date: { type: 'string', description: '日期 YYYY-MM-DD' },
          time: { type: 'string', description: '时间 HH:MM,可省略' },
          text: { type: 'string', description: '日程内容' },
        },
        required: ['date', 'text'],
      },
    },
  },
];

const clipText = (value, max = 400) => {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

function errorOf(error) {
  return clipText(error?.message ?? error ?? '未知错误', 300);
}

async function readTextHead(file, maxChars) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const buffer = Buffer.alloc(Math.max(1, maxChars) * 2);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** 近似内容哈希:先比大小,再比首段,最后整文件。 */
async function hashFile(file, limitBytes) {
  const hash = crypto.createHash('sha1');
  const handle = await fs.promises.open(file, 'r');
  try {
    const buffer = Buffer.alloc(256 * 1024);
    let readBytes = 0;
    while (readBytes < limitBytes) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, limitBytes - readBytes), readBytes);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      readBytes += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

export function createToolbox({ roots = [], callbacks = {}, now = () => Date.now() } = {}) {
  const rootList = () => (typeof roots === 'function' ? roots() : roots);

  // 仅显式指向路径的读取工具可请求一次访问。提案、写入和后台扫描不扩大范围。
  async function explore(target) {
    const checked = guardPath(rootList(), target);
    if (!checked.outside || !callbacks.requestAccess) return checked;
    return await callbacks.requestAccess(target) || checked;
  }

  async function folderOverview(args = {}) {
    const targets = [];
    if (args.path) {
      const guard = await explore(args.path);
      if (!guard.ok) return { ok: false, error: guard.error };
      if (!guard.stat?.isDirectory()) return { ok: false, error: '不是文件夹' };
      targets.push({ path: guard.path, root: guard.path });
    } else {
      const scope = rootList();
      for (const root of scope.directories || scope) targets.push({ path: root, root });
    }
    if (!targets.length) return { ok: false, error: '没有可扫描的文件夹,请先在设置里添加' };

    const summary = [];
    const allFiles = [];
    let scanned = 0;
    for (const target of targets) {
      let names = [];
      try { names = await fs.promises.readdir(target.path, { withFileTypes: true }); } catch { continue; }
      let dirs = 0;
      let files = 0;
      let bytes = 0;
      const top = [];
      for (const entry of names) {
        if (isIgnoredName(entry.name)) continue;
        const full = path.join(target.path, entry.name);
        if (entry.isDirectory()) {
          dirs += 1;
          top.push({ name: entry.name, path: full, dir: true, category: '文件夹' });
          continue;
        }
        if (!entry.isFile()) continue;
        let stat = null;
        try { stat = await fs.promises.lstat(full); } catch { continue; }
        files += 1;
        bytes += stat.size;
        top.push({
          name: entry.name, path: full, dir: false,
          category: categoryLabel(categoryOf(entry.name)),
          sizeText: humanSize(stat.size), ageDays: ageInDays(stat.mtimeMs, now()),
        });
      }
      const collected = await collectFiles(target.path, { pinned: !Array.isArray(rootList()), cancelled: callbacks.cancelled, maxDepth: 3, maxFiles: 1200, deadline: now() + 2500 });
      scanned += collected.scanned;
      for (const file of collected.files) allFiles.push({ ...file, root: target.path });
      summary.push({
        path: target.path, files, folders: dirs, bytes, readableBytes: humanSize(bytes),
        // 整理要以第一层全部条目为准(含已有文件夹),不能只给「最新的 12 个」。
        entries: top.slice(0, 120),
        entriesTruncated: top.length > 120,
      });
    }

    const categories = {};
    const newest = [...allFiles].sort((a, b) => b.mtime - a.mtime).slice(0, 12);
    const largest = [...allFiles].filter((entry) => !entry.dir).sort((a, b) => b.size - a.size).slice(0, 10);
    const staleCut = now() - 90 * 86400000;
    const oldInstallers = [];
    const stale = [];
    let staleCount = 0;
    for (const file of allFiles) {
      if (file.dir) continue;
      const category = categoryOf(file.name);
      categories[category] = (categories[category] || 0) + 1;
      if (file.mtime < staleCut) {
        staleCount += 1;
        if (stale.length < 5) stale.push({ name: file.name, path: file.path, ageDays: ageInDays(file.mtime, now()) });
        if (['installer', 'archive'].includes(category) && oldInstallers.length < 8) {
          oldInstallers.push({
            name: file.name, path: file.path, size: file.size, sizeText: humanSize(file.size), ageDays: ageInDays(file.mtime, now()),
          });
        }
      }
    }

    const bySize = new Map();
    for (const file of allFiles) {
      if (file.dir || file.size < 1024 * 1024) continue;
      const list = bySize.get(file.size) || [];
      list.push(file);
      bySize.set(file.size, list);
    }
    const duplicateCandidates = [...bySize.values()]
      .filter((list) => list.length > 1)
      .sort((a, b) => b[0].size * b.length - a[0].size * a.length)
      .slice(0, 4)
      .map((list) => ({ size: list[0].size, sizeText: humanSize(list[0].size), names: list.slice(0, 4).map((file) => file.name) }));

    return {
      ok: true,
      scannedFiles: allFiles.length,
      scannedDirs: scanned,
      roots: summary,
      categories: Object.fromEntries(Object.entries(categories).map(([key, count]) => [categoryLabel(key), count])),
      newest: newest.map((file) => ({
        name: file.name, path: file.path, sizeText: humanSize(file.size), category: categoryLabel(categoryOf(file.name)),
        modified: iso(file.mtime), ageDays: ageInDays(file.mtime, now()),
      })),
      largest: largest.map((file) => ({ name: file.name, path: file.path, sizeText: humanSize(file.size), ageDays: ageInDays(file.mtime, now()) })),
      stale: { count: staleCount, examples: stale },
      oldInstallers,
      duplicateCandidates,
      note: 'roots[].entries 是每个目录第一层全部条目(文件 + 已有文件夹,最多 120 个),整理时以它为准;这些只是扫描结果,整理或清理要先调用 propose_plan 让用户确认。',
    };
  }

  async function listDirectory(args = {}) {
    const guard = await explore(args.path);
    if (!guard.ok) return { ok: false, error: guard.error };
    if (!guard.stat?.isDirectory()) return { ok: false, error: '不是文件夹' };
    const limit = Math.max(1, Math.min(Number(args.limit) || 80, 200));
    let entries = [];
    try { entries = await fs.promises.readdir(guard.path, { withFileTypes: true }); } catch (error) { return { ok: false, error: errorOf(error) }; }
    const out = [];
    for (const entry of entries) {
      if (out.length >= limit) break;
      if (isIgnoredName(entry.name)) continue;
      const full = path.join(guard.path, entry.name);
      let stat = null;
      try { stat = await fs.promises.lstat(full); } catch { continue; }
      if (stat.isSymbolicLink()) continue;
      out.push({
        name: entry.name, path: full, dir: stat.isDirectory(), size: stat.size, sizeText: stat.isDirectory() ? '' : humanSize(stat.size),
        modified: iso(stat.mtimeMs), ageDays: ageInDays(stat.mtimeMs, now()), category: stat.isDirectory() ? '文件夹' : categoryLabel(categoryOf(entry.name)),
      });
    }
    return { ok: true, path: guard.path, total: entries.length, entries: out, truncated: entries.length > out.length };
  }

  async function searchIndex(args = {}) {
    const query = String(args.query ?? '').trim();
    if (!query) return { ok: false, error: '请输入搜索关键词' };
    if (typeof callbacks.searchIndex !== 'function') return { ok: false, error: '索引不可用' };
    try {
      const result = await callbacks.searchIndex(query, {
        limit: Number(args.limit) || 30,
        extensions: args.extensions,
        sinceDays: args.sinceDays,
      });
      if (!result || !Array.isArray(result.matches)) return { ok: false, error: '索引没有返回结果' };
      return {
        ok: true,
        query,
        source: 'index',
        total: result.total,
        updatedAt: result.updatedAt,
        matches: result.matches.map((file) => ({
          ...file,
          sizeText: humanSize(file.size),
          modified: iso(file.mtime),
          ageDays: ageInDays(file.mtime, now()),
        })),
        note: result.matches.length ? '' : '索引里没有,试试 search_files(可以搜正文)。',
      };
    } catch (error) {
      return { ok: false, error: errorOf(error) };
    }
  }

  async function searchFiles(args = {}) {
    const query = String(args.query ?? '').trim();
    if (!query) return { ok: false, error: '请输入搜索关键词' };
    if (query.length > 80) return { ok: false, error: '关键词太长' };
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    const limit = Math.max(1, Math.min(Number(args.limit) || 30, 60));
    const extensions = Array.isArray(args.extensions)
      ? args.extensions.map((ext) => String(ext).trim().toLowerCase()).filter(Boolean).map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
      : [];
    const sinceMs = Number(args.sinceDays) > 0 ? now() - Number(args.sinceDays) * 86400000 : 0;

    const scope = rootList();
    let starts = scope.directories || scope;
    let temporary;
    if (args.path) {
      const guard = await explore(args.path);
      if (!guard.ok) return { ok: false, error: guard.error };
      if (!guard.stat.isDirectory()) return { ok: false, error: '请选择文件夹' };
      temporary = guard.temporary;
      starts = [guard.path];
    }
    const singles = args.path ? [] : individualFiles(scope);
    if (singles.length) starts = [null, ...starts];
    if (!starts.length) return { ok: false, error: '还没有允许访问的文件夹' };

    const matches = [];
    const seen = new Set();
    let scanned = 0;
    let contentScanned = 0;
    const deadline = now() + 6000;

    const accept = (file, why, snippet = '') => {
      if (seen.has(file.path)) return;
      seen.add(file.path);
      matches.push({
        name: file.name, path: file.path, size: file.size, sizeText: humanSize(file.size),
        modified: iso(file.mtime), ageDays: ageInDays(file.mtime, now()),
        category: categoryLabel(categoryOf(file.name)), why, ...(snippet ? { snippet } : {}),
      });
    };

    // 优先检索各个目录的文件名，避免首个目录的图片识别耗尽全部时间。
    const batches = [];
    for (const start of starts) {
      args.signal?.throwIfAborted();
      if (matches.length >= limit || now() >= deadline) break;
      const collected = start === null ? { files: singles, scanned: singles.length } : await collectFiles(start, {
        pinned: !Array.isArray(rootList()), cancelled: () => args.signal?.aborted || callbacks.cancelled?.(),
        maxDepth: 5, maxFiles: 3000, deadline: Math.min(deadline, now() + 2500),
      });
      scanned += collected.scanned;
      for (const file of collected.files) {
        if (matches.length >= limit || now() >= deadline) break;
        if (extensions.length && !extensions.includes(path.extname(file.name).toLowerCase())) continue;
        if (sinceMs && file.mtime < sinceMs) continue;
        const name = file.name.toLowerCase();
        if (tokens.every((token) => name.includes(token))) accept(file, '文件名');
        else if (args.projectPaths && tokens.every((token) => file.path.toLowerCase().includes(token))) accept(file, '路径');
      }
      if (args.content) batches.push(collected);
    }
    for (const collected of batches) {
      if (matches.length < limit && now() < deadline) {
        let ocrBudget = 2;
        for (const file of collected.files) {
          args.signal?.throwIfAborted();
          if (matches.length >= limit || now() >= deadline) break;
          if (seen.has(file.path)) continue;
          const extractor = typeof callbacks.extractContent === 'function';
          if (!extractor && !isTextFile(file.name)) continue;
          if (extractor && !isExtractable(file.name)) continue;
          if (file.size > 30 * 1024 * 1024) continue;
          if (sinceMs && file.mtime < sinceMs) continue;
          if (extensions.length && !extensions.includes(path.extname(file.name).toLowerCase())) continue;
          const image = /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(file.name);
          if (image && ocrBudget <= 0) continue;
          contentScanned += 1;
          try {
            let text = '';
            if (extractor) {
              if (image) ocrBudget -= 1;
              const result = await callbacks.extractContent(file.path, { maxChars: 6000, ocr: image }, temporary);
              if (!result?.ok || !result.text) continue;
              text = result.text;
            } else {
              if (file.size > 2 * 1024 * 1024) continue;
              text = await readTextHead(file.path, 32000);
            }
            const lower = text.toLowerCase();
            if (!tokens.every((item) => lower.includes(item) || file.path.toLowerCase().includes(item))) continue;
            const token = tokens.find((item) => lower.includes(item));
            if (!token) continue;
            const at = lower.indexOf(token);
            accept(file, '内容', clipText(text.slice(Math.max(0, at - 60), at + 120), 180));
          } catch { /* 忽略不可读文件 */ }
        }
      }
    }

    return {
      ok: true,
      query,
      scanned,
      contentScanned,
      matches,
      truncated: matches.length >= limit,
      note: matches.length ? '' : '没有匹配。可以换关键词、放宽扩展名/时间,或把 content 设为 true 搜正文。',
    };
  }

  async function readTextFile(args = {}) {
    const guard = await explore(args.path);
    if (!guard.ok) return { ok: false, error: guard.error };
    if (!guard.stat?.isFile()) return { ok: false, error: '不是文件' };
    if (/\.psd$/i.test(guard.path)) return { ok: false, error: 'PSD 暂不支持提取图层文字。可导出 PNG 后使用图片文字识别。' };
    const maxChars = Math.max(200, Math.min(Number(args.maxChars) || 3000, 12000));
    if (typeof callbacks.extractContent === 'function') {
      if (guard.stat.size > 30 * 1024 * 1024) return { ok: false, error: '文件超过 30MB,不读取' };
      const result = await callbacks.extractContent(guard.path, { maxChars }, guard.temporary);
      if (!result?.ok || !result.text) return { ok: false, error: result?.error || '没有提取到正文' };
      return {
        ok: true,
        path: guard.path,
        method: result.method || 'native',
        chars: Math.min(result.text.length, maxChars),
        content: result.text.slice(0, maxChars),
      };
    }
    if (!isTextFile(guard.path)) return { ok: false, error: '这不是文本文件,不能读取' };
    if (guard.stat.size > 4 * 1024 * 1024) return { ok: false, error: '文件超过 4MB,不读取' };
    try {
      const text = await readTextHead(guard.path, maxChars);
      return { ok: true, path: guard.path, chars: text.length, content: text };
    } catch (error) { return { ok: false, error: errorOf(error) }; }
  }

  async function fileInfo(args = {}) {
    const paths = Array.isArray(args.paths) ? args.paths.slice(0, 20) : [];
    if (!paths.length) return { ok: false, error: '没有文件路径' };
    const entries = [];
    for (const raw of paths) {
      const guard = await explore(raw);
      if (!guard.ok) { entries.push({ path: String(raw), error: guard.error }); continue; }
      const stat = guard.stat;
      const entry = {
        name: path.basename(guard.path), path: guard.path, dir: stat.isDirectory(),
        size: stat.size, sizeText: stat.isDirectory() ? '' : humanSize(stat.size),
        modified: iso(stat.mtimeMs), ageDays: ageInDays(stat.mtimeMs, now()),
        category: stat.isDirectory() ? '文件夹' : categoryLabel(categoryOf(path.basename(guard.path))),
      };
      if (!stat.isDirectory() && args.preview !== false) {
        if (typeof callbacks.extractContent === 'function' && stat.size <= 20 * 1024 * 1024) {
          try {
            const extracted = await callbacks.extractContent(guard.path, { maxChars: 900, ocr: false }, guard.temporary);
            if (extracted?.text) entry.preview = clipText(extracted.text, 500);
          } catch { /* 忽略 */ }
        } else if (isTextFile(guard.path) && stat.size <= 512 * 1024) {
          try { entry.preview = clipText(await readTextHead(guard.path, 1200), 600); } catch { /* 忽略 */ }
        }
      }
      entries.push(entry);
    }
    return { ok: true, entries };
  }

  async function readClipboard(args = {}) {
    if (typeof callbacks.readClipboard !== 'function') return { ok: false, error: '剪贴板不可用' };
    return callbacks.readClipboard(Number(args.maxChars) || 4000);
  }

  async function findDuplicates(args = {}) {
    const rawMin = Number(args.minSizeMb);
    const minSize = (Number.isFinite(rawMin) && rawMin >= 0 ? rawMin : 1) * 1024 * 1024;
    const limit = Math.max(1, Math.min(Number(args.limit) || 8, 20));
    const starts = [];
    if (args.path) {
      const guard = await explore(args.path);
      if (!guard.ok) return { ok: false, error: guard.error };
      starts.push(guard.path);
    } else {
      const scope = rootList();
      starts.push(...(scope.directories || scope));
    }

    const files = args.path ? [] : individualFiles(rootList()).filter(file => file.size >= minSize && file.size <= 64 * 1024 * 1024);
    for (const start of starts) {
      const collected = await collectFiles(start, { pinned: !Array.isArray(rootList()), cancelled: callbacks.cancelled, maxDepth: 5, maxFiles: 2500, deadline: now() + 4000 });
      files.push(...collected.files.filter((file) => !file.dir && file.size >= minSize && file.size <= 64 * 1024 * 1024));
    }
    const bySize = new Map();
    const seenFiles = new Set();
    for (const file of files) {
      if (seenFiles.has(file.path)) continue;
      seenFiles.add(file.path);
      const list = bySize.get(file.size) || [];
      list.push(file);
      bySize.set(file.size, list);
    }
    const groups = [];
    for (const list of bySize.values()) {
      if (list.length < 2 || list.length > 40) continue;
      const byHash = new Map();
      for (const file of list) {
        if (callbacks.cancelled?.()) throw new Error('任务已取消');
        let hash = '';
        try { hash = await hashFile(file.path, file.size); } catch { continue; }
        const same = byHash.get(hash) || [];
        same.push(file);
        byHash.set(hash, same);
      }
      for (const same of byHash.values()) {
        if (same.length < 2) continue;
        groups.push({
          size: same[0].size,
          sizeText: humanSize(same[0].size),
          wastedText: humanSize(same[0].size * (same.length - 1)),
          files: same.map((file) => ({ name: file.name, path: file.path, modified: iso(file.mtime) })),
        });
      }
    }
    groups.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1));
    return {
      ok: true,
      checked: files.length,
      groups: groups.slice(0, limit),
      totalGroups: groups.length,
      note: groups.length ? '这些是内容哈希一致的疑似重复,也只是建议,不要自动删除;需要删除时放进 trash 并在 reason 里说明。' : '没有找到内容相同的文件。',
    };
  }

  async function proposePlan(args = {}) {
    const result = validatePlan(args, rootList());
    if (!result.ok) return { ok: false, error: result.error };
    return {
      ok: true,
      status: 'awaiting_user_confirmation',
      plan: {
        id: result.plan.id,
        title: result.plan.title,
        summary: result.plan.summary,
        operations: result.plan.operations.map((entry) => ({
          op: entry.op,
          mtime: entry.mtime,
          size: entry.size,
          from: entry.from,
          toDir: entry.toDir,
          path: entry.path,
          name: entry.name,
          reason: entry.reason,
          sizeText: entry.size ? humanSize(entry.size) : '',
          display: entry.op === 'move' ? `${entry.name} → ${path.basename(entry.toDir)}`
            : entry.op === 'rename' ? `${entry.name} → ${entry.name && entry.name !== path.basename(entry.path) ? entry.name : ''}`
              : entry.op === 'mkdir' ? `新建 ${path.basename(entry.path)}`
                : `回收 ${entry.name}`,
        })),
        warnings: [...result.plan.warnings, ...result.plan.errors],
        stats: result.plan.stats,
      },
      next: '方案已展示给用户。停下,不要再调用工具,用一句话请用户确认。',
    };
  }

  async function addNote(args = {}) {
    const text = String(args.text ?? '').trim();
    if (!text) return { ok: false, error: '便签内容是空的' };
    if (typeof callbacks.addNote !== 'function') return { ok: false, error: '便签不可用' };
    return callbacks.addNote(text.slice(0, 4000), args.append !== false);
  }

  async function addStructuredNote(args = {}) {
    const clean = (list) => (Array.isArray(list) ? list : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean)
      .slice(0, 20);
    const todos = clean(args.todos);
    const others = clean(args.others);
    const reminders = (Array.isArray(args.reminders) ? args.reminders : [])
      .map((item) => ({
        text: String(item?.text ?? '').trim().slice(0, 200),
        when: String(item?.when ?? '').trim(),
      }))
      .filter((item) => item.text)
      .slice(0, 12);
    if (!todos.length && !reminders.length && !others.length) return { ok: false, error: '便签内容是空的' };
    if (typeof callbacks.addNote !== 'function') return { ok: false, error: '便签不可用' };

    const lines = [];
    if (todos.length) {
      lines.push('待办');
      for (const item of todos) lines.push(`□ ${item}`);
    }
    if (reminders.length) {
      lines.push('提醒');
      for (const item of reminders) lines.push(`⏰ ${item.text}`);
    }
    if (others.length) {
      lines.push('其他');
      for (const item of others) lines.push(`• ${item}`);
    }
    const note = await callbacks.addNote(lines.join('\n'), true);
    if (note?.ok === false) return note;

    const created = [];
    for (const item of reminders) {
      const at = Date.parse(item.when);
      if (!Number.isFinite(at) || at < Date.now() - 60000 || typeof callbacks.addReminder !== 'function') continue;
      const reminder = await callbacks.addReminder({ text: item.text, at });
      if (reminder?.ok !== false) created.push({ text: item.text, when: item.when });
    }
    return {
      ok: true,
      widget: note?.widget || '便签',
      sections: { todos: todos.length, reminders: created.length, others: others.length },
      reminders: created,
      text: lines.join('\n').slice(0, 300),
    };
  }

  async function addReminder(args = {}) {
    const text = String(args.text ?? '').trim();
    const minutes = Number(args.inMinutes);
    if (!text) return { ok: false, error: '提醒内容是空的' };
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 43200) return { ok: false, error: '提醒时间需要在 1 分钟到 30 天之间' };
    if (typeof callbacks.addReminder !== 'function') return { ok: false, error: '提醒不可用' };
    return callbacks.addReminder({ text: text.slice(0, 200), at: now() + Math.round(minutes * 60000) });
  }

  async function addCalendarEvent(args = {}) {
    const date = String(args.date ?? '').trim();
    const time = String(args.time ?? '').trim();
    const text = String(args.text ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: '日期格式要是 YYYY-MM-DD' };
    if (time && !/^\d{2}:\d{2}$/.test(time)) return { ok: false, error: '时间格式要是 HH:MM' };
    if (!text) return { ok: false, error: '日程内容是空的' };
    if (typeof callbacks.addCalendarEvent !== 'function') return { ok: false, error: '日历不可用' };
    return callbacks.addCalendarEvent({ date, time, text: text.slice(0, 200) });
  }

  async function rememberRule(args = {}) {
    const target = String(args.target || '').trim();
    if (!target) return { ok: false, error: '缺少目标文件夹' };
    const extensions = Array.isArray(args.extensions) ? args.extensions : [];
    const nameContains = String(args.nameContains || '').trim();
    if (!extensions.length && !nameContains) return { ok: false, error: '至少给一个扩展名或文件名关键词' };
    if (typeof callbacks.rememberRule !== 'function') return { ok: false, error: '规则记忆不可用' };
    return callbacks.rememberRule({
      target,
      extensions,
      nameContains,
      label: String(args.label || '').trim(),
    });
  }

  async function arrangeWidgets(args = {}) {
    const items = Array.isArray(args.items) ? args.items.slice(0, 6) : [];
    if (!items.length) return { ok: false, error: '没有要摆的组件' };
    if (typeof callbacks.arrangeWidgets !== 'function') return { ok: false, error: '组件操作不可用' };
    return callbacks.arrangeWidgets(items.map((item) => ({
      type: String(item?.type || ''),
      anchor: String(item?.anchor || 'right-top'),
    })));
  }

  async function openPathFor(args = {}, reveal = false) {
    const guard = guardPath(rootList(), args.path);
    if (!guard.ok) return { ok: false, error: guard.error };
    if (typeof callbacks.openPath !== 'function') return { ok: false, error: '打开功能不可用' };
    const result = await callbacks.openPath(guard.path, reveal);
    return result === false ? { ok: false, error: '系统没有打开这个路径' } : { ok: true, path: guard.path, revealed: reveal };
  }

  const handlers = {
    request_library: () => callbacks.requestLibrary?.() || { ok: false, error: '请在工作台选择主库' },
    folder_overview: folderOverview,
    list_directory: listDirectory,
    search_files: searchFiles,
    search_index: searchIndex,
    read_text_file: readTextFile,
    file_info: fileInfo,
    read_clipboard: readClipboard,
    find_duplicates: findDuplicates,
    propose_plan: proposePlan,
    open_path: (args) => openPathFor(args, false),
    reveal_path: (args) => openPathFor(args, true),
    add_note: addNote,
    add_structured_note: addStructuredNote,
    add_reminder: addReminder,
    add_calendar_event: addCalendarEvent,
    remember_rule: rememberRule,
    arrange_widgets: arrangeWidgets,
  };

  return {
    specs: TOOL_SPECS,
    names: Object.keys(handlers),
    async run(name, args) {
      const handler = handlers[String(name || '')];
      if (!handler) return { ok: false, error: `没有这个工具:${name}` };
      try {
        const result = await handler(args && typeof args === 'object' ? args : {});
        return result && typeof result === 'object' ? result : { ok: true, result };
      } catch (error) {
        return { ok: false, error: errorOf(error) };
      }
    },
  };
}

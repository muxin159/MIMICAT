/**
 * 文件分类 skill。
 *
 * 三种模式:
 *   - format:按扩展名/类型分(最快、可预测);
 *   - topic :按项目/主题/用途分(需要模型,符合真实文件树里 80% 是项目文件夹的习惯);
 *   - hybrid:强规则 + 内容优先 + 格式兜底(默认)。
 *
 * 规则层永远是第一道;命中就不调用模型。所有目标都在资料库根目录下面,
 * 最终仍由 plans.validatePlan 做路径/冲突/上限校验。
 */
import fs from 'node:fs';
import path from 'node:path';
import { categoryLabel, categoryOf, humanSize, ageInDays } from './paths.js';
import { planStats, validatePlan } from './plans.js';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_GROUPS = 8;
const MAX_FILES = 40;

export const MODE_LABELS = {
  format: '按格式',
  topic: '按内容',
  hybrid: '内容优先',
};

const FORMAT_TARGETS = {
  image: '图片',
  document: '文档',
  pdf: '文档/PDF',
  sheet: '文档/表格',
  slide: '文档/演示',
  video: '媒体/视频',
  audio: '媒体/音频',
  archive: '压缩包',
  installer: '软件/安装包',
  code: '代码',
  font: '素材/字体',
  shortcut: '其他/快捷方式',
  other: '其他',
};

export function sanitizeRelative(input, fallback = '收件箱') {
  const segments = String(input || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.replace(/[<>:"|?*\u0000-\u001f]/g, '').trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .map((segment) => (WINDOWS_RESERVED.test(segment.replace(/\.[^.]+$/, '')) ? `_${segment}` : segment).slice(0, 40))
    .filter(Boolean)
    .slice(0, 3);
  return segments.length ? segments.join('/') : fallback;
}

/** 格式模式的目标(相对资料库根目录)。 */
export function formatTarget(file, mode = 'format') {
  if (file.dir) return mode === 'format' ? '文件夹' : '资料/文件夹';
  const category = categoryOf(file.name);
  const base = FORMAT_TARGETS[category] || '其他';
  return mode === 'format' ? base : `资料/${base}`;
}

// 仅在模型未分配时使用文件名中的强线索。内置规则和用户明确设置的规则优先。
export function fallbackAssignment(file, mode) {
  const result = (relative, reason) => ({ file, relative: sanitizeRelative(relative), reason, source: 'rule' });
  if (mode !== 'format' && !file.dir) {
    const category = categoryOf(file.name);
    const stem = path.parse(file.name).name.normalize('NFKC');
    const project = stem.match(/^(客户[\p{L}\d]{1,16}|[\p{L}\d]{2,18}(?:项目|工程|展会|活动))[-_·\s]+(?=\S)/u);
    if (project && ['document','pdf','sheet','slide','image'].includes(category)) {
      return result('项目/' + project[1], '文件名中的客户或项目标识');
    }
    if (category === 'image' && /海报|宣传图|易拉宝|poster\b/i.test(stem)) return result('设计素材/海报', '宣传海报类图片');
    if (category === 'archive' && /驱动|driver/i.test(stem) && /备份|backup/i.test(stem)) return result('系统/驱动备份', '驱动备份压缩包');
    if (category === 'document' && /^(?:随手记|随笔|速记|临时笔记|未命名|untitled)[\s_\d-]*$/i.test(stem)) {
      return result('收件箱', '临时笔记，待确认项目');
    }
  }
  return { file, relative: formatTarget(file, mode), reason: '按格式归类', source: 'format' };
}

/** 给模型看的文件信息:只发必要字段;能本地解析正文的,带一小段正文。 */
export function describeFiles(files, { now = Date.now(), previewChars = 600, includeContent = true } = {}) {
  return files.slice(0, MAX_FILES).map((file) => {
    const entry = {
      path: file.path,
      name: file.name,
      category: file.dir ? '文件夹' : categoryLabel(categoryOf(file.name)),
      size: humanSize(file.size || 0),
      ageDays: ageInDays(file.mtime, now),
    };
    if (!includeContent) return entry;
    if (file.contentText) {
      entry.content = String(file.contentText).replace(/\s+/g, ' ').trim().slice(0, previewChars);
    }
    return entry;
  });
}

function classificationPrompt({ mode, libraryRoot, files }) {
  const modeHint = mode === 'topic'
    ? '只按项目/主题/人物/用途分组,不要用扩展名当文件夹名。'
    : '优先按项目/主题/人物/用途分组;只有在完全看不出主题时,才用类型名(图片/文档/压缩包)。不要把明显不相干的东西硬塞进一个"杂项"。';
  return [
    '你是 MIMICAT 的文件归档器。把给定文件分到资料库的文件夹里。',
    `资料库根目录:${libraryRoot}`,
    `模式:${MODE_LABELS[mode] || mode}。${modeHint}`,
    '',
    '只输出严格 JSON,不要解释,不要 markdown 代码围栏:',
    '{"groups":[{"folder":"项目/客户A","reason":"同一客户的合同和报价","files":["C:\\\\完整\\\\路径.pdf"]}]}',
    '',
    '硬规则:',
    '- files 必须原样使用输入里的绝对路径;每个文件最多出现一次;不能编造路径。',
    '- folder 是资料库内的相对目录,1-2 层,不能包含 .. 或 : * ? " < > |;尽量具体、短。',
    `- 最多 ${MAX_GROUPS} 组;组名用中文;不要用日期当唯一层级。`,
    '- 每个文件可能带 content 字段(本地提取的正文);按正文判断主题和用途,不要只看扩展名。',
    '- 文件名本身有明确主题词(客户名、海报、驱动、合同、发票、项目名)时,优先按这个主题分组;正文读不到不代表没有主题。',
    '- 看不出主题的文件放进 "收件箱",不要硬猜。',
    '',
    `文件(${files.length} 个):`,
    JSON.stringify(files),
  ].join('\n');
}

function parseJsonObject(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

/**
 * 一次模型调用完成内容分组。失败由调用方回退到格式模式。
 * @returns {{ok:boolean, groups?:Array, assignments?:Array, error?:string}}
 */
export async function classifyWithModel({ files, mode, libraryRoot, provider, config, signal }) {
  if (!files.length) return { ok: true, groups: [], assignments: [] };
  const described = describeFiles(files, { includeContent: config?.readContent !== false && config?.shareContent === true });
  const allowed = new Map(files.map((file) => [file.path, file]));
  const prompt = classificationPrompt({ mode, libraryRoot, files: described });

  let response;
  try {
    response = await provider.chat({
      config: { ...config, temperature: 0.15 },
      messages: [
        { role: 'system', content: '你是一个只输出 JSON 的本地文件归档器。' },
        { role: 'user', content: prompt },
      ],
      tools: [],
      signal,
    });
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }

  const payload = parseJsonObject(response?.message?.content);
  if (!payload || !Array.isArray(payload.groups)) return { ok: false, error: '模型没有返回可用的分组 JSON' };

  const seen = new Set();
  const groups = [];
  for (const raw of payload.groups.slice(0, MAX_GROUPS)) {
    const target = sanitizeRelative(raw?.folder, '收件箱');
    const paths = Array.isArray(raw?.files) ? raw.files : [];
    const picked = [];
    for (const value of paths) {
      const file = allowed.get(String(value));
      if (!file || seen.has(file.path)) continue;
      seen.add(file.path);
      picked.push(file);
    }
    if (!picked.length) continue;
    groups.push({ target, reason: String(raw?.reason || '').slice(0, 120), files: picked });
  }

  const assignments = [];
  for (const group of groups) {
    for (const file of group.files) {
      assignments.push({
        file, relative: group.target, reason: group.reason || `按内容归到「${path.posix.basename(group.target)}」`, source: 'model',
      });
    }
  }
  const unassigned = files.filter((file) => !seen.has(file.path));
  return { ok: true, groups, assignments, unassigned, usage: response.usage || null };
}

/** 把 [文件 → 相对目录] 变成可校验、可执行的方案。 */
export function buildClassifyPlan({ assignments, libraryRoot, roots, mode = 'hybrid' }) {
  const byTarget = new Map();
  const seen = new Set();
  for (const assignment of assignments || []) {
    if (!assignment?.file?.path || seen.has(assignment.file.path)) continue;
    seen.add(assignment.file.path);
    const relative = sanitizeRelative(assignment.relative, '收件箱');
    const target = path.join(libraryRoot, ...relative.split('/'));
    const entry = byTarget.get(target) || {
      target, relative, reason: assignment.reason || '', source: assignment.source || 'format', files: [], sources: new Set(),
    };
    entry.sources.add(assignment.source || 'format');
    entry.files.push(assignment.file);
    byTarget.set(target, entry);
  }
  if (!byTarget.size) return { ok: false, error: '没有可归档的文件' };

  const operations = [];
  for (const entry of byTarget.values()) {
    if (!fs.existsSync(entry.target)) operations.push({ op: 'mkdir', path: entry.target, reason: `建立「${entry.relative}」` });
    for (const file of entry.files) {
      // 已经在目标文件夹里的,不要假装移动。
      if (path.dirname(file.path) === entry.target) continue;
      operations.push({ op: 'move', from: file.path, toDir: entry.target, reason: entry.reason || `归到「${entry.relative}」` });
    }
  }
  if (!operations.some((operation) => operation.op === 'move')) {
    return { ok: false, error: '这些文件已经在资料库里了' };
  }

  const folders = [...byTarget.values()].map((entry) => entry.relative);
  const title = `归档预览 · ${seen.size} 项`;
  const summary = `按${MODE_LABELS[mode] || '内容'}收进资料库:${folders.slice(0, 5).map((folder) => `「${folder}」`).join('、')}${folders.length > 5 ? ` 等 ${folders.length} 组` : ''}。原名保留,可以撤销。`;

  const validated = validatePlan({ title, summary, operations }, roots);
  if (!validated.ok) return { ok: false, error: validated.error };
  validated.plan.stats = planStats(validated.plan.operations);
  return {
    ok: true,
    plan: validated.plan,
    groups: [...byTarget.values()].map((entry) => ({
      target: entry.relative,
      reason: entry.reason,
      sources: [...entry.sources],
      files: entry.files.map((file) => ({ name: file.name, path: file.path })),
    })),
    folderCount: byTarget.size,
  };
}

export { MAX_FILES, MAX_GROUPS };

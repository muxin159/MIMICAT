/**
 * 归档规则:先查规则(本地、0 token),命中就不问模型。
 *
 * 内置规则只收「强信号」:截图、发票、合同、简历、安装包。
 * 学习规则来自两处:
 *   - 用户点「记住这次分类」(显式);
 *   - 一次分类里同组文件共享足够的扩展名/名字特征(隐式、保守,见 learnRulesFromGroups)。
 */
import crypto from 'node:crypto';
import path from 'node:path';

const MAX_RULES = 200;

/** 内置规则不能删,只读。 */
export const BUILTIN_RULES = [
  {
    id: 'builtin-screenshot',
    label: '截图',
    match: { nameAny: ['截图', '屏幕截图', 'screenshot', 'screen shot', 'snipaste'] },
    target: '资料/图片/截图',
    source: 'builtin',
    modes: ['hybrid', 'topic'],
    hits: 0,
  },
  {
    id: 'builtin-invoice',
    label: '发票 / 收据',
    match: { nameAny: ['发票', '收据', 'invoice', 'receipt'] },
    target: '财务/发票',
    source: 'builtin',
    modes: ['hybrid', 'topic'],
    hits: 0,
  },
  {
    id: 'builtin-contract',
    label: '合同 / 协议',
    match: { nameAny: ['合同', '协议', 'contract', 'agreement'] },
    target: '合同',
    source: 'builtin',
    modes: ['hybrid', 'topic'],
    hits: 0,
  },
  {
    id: 'builtin-resume',
    label: '简历',
    match: { nameAny: ['简历', 'resume', 'curriculum vitae'] },
    target: '求职/简历',
    source: 'builtin',
    modes: ['hybrid', 'topic'],
    hits: 0,
  },
  {
    id: 'builtin-installer',
    label: '安装包',
    match: { ext: ['.exe', '.msi', '.msix', '.dmg', '.pkg', '.deb', '.rpm', '.appimage', '.apk'] },
    target: '软件/安装包',
    source: 'builtin',
    modes: ['hybrid', 'topic', 'format'],
    hits: 0,
  },
];

const clip = (value, max) => String(value ?? '').trim().slice(0, max);

export function normalizeRule(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const match = raw.match && typeof raw.match === 'object' ? raw.match : {};
  const ext = Array.isArray(match.ext)
    ? [...new Set(match.ext.map((value) => String(value).trim().toLowerCase()).filter((value) => /^\.[a-z0-9]{1,12}$/.test(value)))]
    : [];
  const nameAny = Array.isArray(match.nameAny)
    ? [...new Set(match.nameAny.map((value) => clip(value, 40).toLowerCase()).filter(Boolean))]
    : [];
  if (!ext.length && !nameAny.length) return null;
  const target = clip(raw.target, 160).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!target) return null;
  const modes = Array.isArray(raw.modes)
    ? raw.modes.filter((mode) => ['format', 'topic', 'hybrid'].includes(mode))
    : [];
  return {
    id: clip(raw.id, 60) || `r-${crypto.randomUUID()}`,
    label: clip(raw.label, 60) || target.split('/').pop() || '规则',
    match: { ...(ext.length ? { ext } : {}), ...(nameAny.length ? { nameAny } : {}) },
    target,
    source: ['builtin', 'learned', 'manual'].includes(raw.source) ? raw.source : 'learned',
    modes: modes.length ? [...new Set(modes)] : ['format', 'topic', 'hybrid'],
    hits: Math.max(0, Number(raw.hits) || 0),
    createdAt: Number(raw.createdAt) || Date.now(),
  };
}

export function normalizeRules(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const rule = normalizeRule(entry);
    if (!rule) continue;
    const key = `${rule.target}|${(rule.match.ext || []).join(',')}|${(rule.match.nameAny || []).join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rule);
    if (out.length >= MAX_RULES) break;
  }
  return out;
}

export function allRules(learned) {
  return [...normalizeRules(learned), ...BUILTIN_RULES];
}

/** 命中规则时返回 { rule, score };否则 null。 */
export function matchRule(file, rules = [], mode = 'hybrid') {
  if (!file?.name) return null;
  const name = String(file.name).toLowerCase();
  const ext = path.extname(name);
  let best = null;
  for (const rule of rules) {
    if (Array.isArray(rule.modes) && !rule.modes.includes(mode)) continue;
    const ruleExt = rule.match?.ext || [];
    const nameAny = rule.match?.nameAny || [];
    if (ruleExt.length && !ruleExt.includes(ext)) continue;
    if (nameAny.length && !nameAny.some((token) => name.includes(token))) continue;
    if (!ruleExt.length && !nameAny.length) continue;
    const score = (nameAny.length ? 4 : 0) + (ruleExt.length ? 2 : 0) + (rule.source === 'learned' ? 1 : 0);
    if (!best || score > best.score) best = { rule, score };
  }
  return best;
}

function tokensOf(name) {
  const base = String(name || '').replace(/\.[^.]+$/, '').toLowerCase();
  const tokens = new Set();
  for (const match of base.matchAll(/[\u4e00-\u9fa5]{2,}/g)) tokens.add(match[0]);
  for (const match of base.matchAll(/[a-z0-9]{3,}/g)) {
    if (!/^\d+$/.test(match[0])) tokens.add(match[0]);
  }
  return [...tokens];
}

/**
 * 从一次分类结果里学规则:
 *  - 同组 ≥2 个文件、扩展名一致、且名字里有共同 token → 学「ext + token」
 *  - 同组 ≥3 个文件、扩展名一致但没有共同 token → 学「ext」(保守的批处理规则)
 *  - 否则不学,避免把偶然的分组固化成坏规则。
 */
export function learnRulesFromGroups(groups, learned = [], options = {}) {
  const mode = options.mode || 'hybrid';
  const modes = mode === 'format' ? ['format'] : ['topic', 'hybrid'];
  const existing = new Set(normalizeRules(learned).map((rule) => `${rule.target}|${(rule.match.ext || []).join(',')}|${(rule.match.nameAny || []).join(',')}`));
  const created = [];
  for (const group of groups || []) {
    const target = clip(group.target, 160).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const files = Array.isArray(group.files) ? group.files.filter((file) => file?.name) : [];
    if (!target || files.length < 2) continue;
    const exts = [...new Set(files.map((file) => path.extname(String(file.name)).toLowerCase()).filter(Boolean))];
    if (exts.length !== 1) continue;

    const counts = new Map();
    for (const file of files) {
      for (const token of new Set(tokensOf(file.name))) counts.set(token, (counts.get(token) || 0) + 1);
    }
    const common = [...counts.entries()]
      .filter(([, count]) => count >= 2 && count >= Math.ceil(files.length * 0.6))
      .map(([token]) => token)
      .filter((token) => token.length >= 2)
      .sort((a, b) => b.length - a.length)[0];

    let candidate = null;
    if (common) {
      candidate = normalizeRule({
        label: `${common} · ${path.posix.basename(target)}`,
        match: { ext: exts, nameAny: [common] },
        target,
        source: 'learned',
        modes,
        createdAt: Date.now(),
      });
    } else if (files.length >= 3) {
      candidate = normalizeRule({
        label: `${exts[0]} → ${path.posix.basename(target)}`,
        match: { ext: exts },
        target,
        source: 'learned',
        modes,
        createdAt: Date.now(),
      });
    }
    if (!candidate) continue;
    const key = `${candidate.target}|${(candidate.match.ext || []).join(',')}|${(candidate.match.nameAny || []).join(',')}`;
    if (existing.has(key)) continue;
    existing.add(key);
    created.push(candidate);
  }
  return created.slice(0, 12);
}

/** 用户点「记住这次分类」时用:用这组文件的扩展名 + 目标目录建一条规则。 */
export function ruleFromFiles(files, target, label = '') {
  const exts = [...new Set((files || []).map((file) => path.extname(String(file.name || file.path || '')).toLowerCase()).filter(Boolean))];
  if (!exts.length) return null;
  return normalizeRule({
    id: `r-${crypto.randomUUID()}`,
    label: label || `${exts.join('/')} → ${path.posix.basename(target)}`,
    match: { ext: exts },
    target,
    source: 'manual',
    createdAt: Date.now(),
  });
}

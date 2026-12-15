#!/usr/bin/env node
/**
 * 真实文件分类评测(只读,不移动文件)。
 *
 * 用法:
 *   node scripts/ai-eval.mjs --dir "C:\Users\me\Downloads" --limit 30
 *   node scripts/ai-eval.mjs --dir ... --mode topic --json
 *   node scripts/ai-eval.mjs --dir ... --ground-truth docs/eval/example.json
 *
 * 默认离线。仅 --online 且提供密钥时请求模型，--share-content 允许摘录，
 * 用来观察“离线能分到什么程度”。API Key 只从环境变量读,不落盘、不打印。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { collectFiles, isShortcutFile } from '../src/ai/paths.js';
import { allRules, matchRule, normalizeRules } from '../src/ai/rules.js';
import { classifyWithModel, fallbackAssignment, sanitizeRelative } from '../src/ai/classify.js';
import { extractText } from '../src/ai/extract.js';
import { endpoint } from '../src/ai/config.js';
import { chatCompletion } from '../src/ai/provider.js';

const args = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};
const flag = (name) => args.includes(name);

if (flag('--help') || !arg('--dir')) {
  console.log(`MIMICAT 分类评测(只读)

  --dir <path>             要评测的目录(必填)
  --ground-truth <json>    { "文件名.docx": "项目/客户A", ... }
  --mode <format|topic|hybrid>  默认 hybrid
  --limit <n>              最多评测多少个文件,默认 30
  --rules <json>           额外规则(可选,格式同 ai-rules.json)
  --json                   输出 JSON(便于接入 CI)
  --min-accuracy <0-100>   低于这个准确率时退出码为 1
  --min-prefix-accuracy <0-100> 低于目标前缀准确率时退出码为 1(允许落到子目录)
  --online                 允许向模型发送文件名与路径（需配置密钥）
  --share-content          同时发送正文摘录（需 --online）
  --ocr                    包含图片 OCR（需 --share-content）

环境变量:
  MIMICAT_AI_KEY / DEEPSEEK_API_KEY   有 Key 才会调用模型
  MIMICAT_AI_BASE_URL                  默认 https://api.deepseek.com/v1
  MIMICAT_AI_MODEL                     默认 deepseek-flash
`);
  process.exit(0);
}

const dir = path.resolve(arg('--dir'));
const mode = ['format', 'topic', 'hybrid'].includes(arg('--mode', 'hybrid')) ? arg('--mode', 'hybrid') : 'hybrid';
const limit = Math.max(1, Math.min(Number(arg('--limit', '30')) || 30, 500));
const online = flag('--online') && mode !== 'format';
const shareContent = online && flag('--share-content');
const baseUrl = endpoint(process.env.MIMICAT_AI_BASE_URL || 'https://api.deepseek.com/v1');
const apiKey = online ? process.env.MIMICAT_AI_KEY || (baseUrl === 'https://api.deepseek.com/v1' && process.env.DEEPSEEK_API_KEY) || '' : '';
if (online && (!baseUrl || !apiKey)) {
  console.error('在线评测需要有效的 HTTPS 服务地址和对应的 MIMICAT_AI_KEY。');
  process.exit(1);
}
const model = process.env.MIMICAT_AI_MODEL || 'deepseek-flash';
const libraryRoot = path.join(os.tmpdir(), 'mimicat-eval-library');
const started = Date.now();

const groundTruth = (() => {
  const file = arg('--ground-truth');
  if (!file) return null;
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text);
  } catch (error) {
    console.error(`读不到 ground truth:${error.message}`);
    process.exit(2);
  }
})();

let learned = [];
try {
  const file = arg('--rules');
  if (file) {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    learned = normalizeRules(JSON.parse(text)?.rules || []);
  }
} catch { /* 忽略 */ }

const collected = await collectFiles(dir, {
  maxDepth: 4,
  maxFiles: Math.min(5000, limit * 5),
  deadline: Date.now() + 15000,
});
const allFiles = collected.files
  .filter((file) => !file.dir)
  .slice(0, limit)
  .map((file) => ({ ...file, category: '' }));
const files = allFiles.filter((file) => !isShortcutFile(file.name));
const skipped = allFiles.length - files.length;

const rules = allRules(learned);
const assignments = [];
const remaining = [];
for (const file of files) {
  const hit = matchRule(file, rules, mode);
  if (hit) {
    assignments.push({ file, target: sanitizeRelative(hit.rule.target), source: 'rule', rule: hit.rule.label });
  } else {
    remaining.push(file);
  }
}

let modelError = '';
let modelUsage = null;
let contentExtracted = 0;
if (remaining.length) {
  if (mode === 'format' || !apiKey) {
    for (const file of remaining) {
      const fallback = fallbackAssignment(file, mode);
      assignments.push({ file, target: fallback.relative, source: fallback.source, rule: fallback.reason });
    }
    remaining.length = 0;
  } else {
    const deadline = Date.now() + 8000;
    for (const file of remaining.slice(0, shareContent ? 12 : 0)) {
      if (Date.now() > deadline) break;
      const image = /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(file.name);
      if (image && !flag('--ocr')) continue;
      try {
        const extracted = await extractText(file.path, { maxChars: 900, ocr: image && flag('--ocr') });
        if (extracted.text) { file.contentText = extracted.text; contentExtracted += 1; }
      } catch { /* 忽略 */ }
    }
    const result = await classifyWithModel({
      files: remaining,
      mode,
      libraryRoot,
      provider: { chat: (request) => chatCompletion(request) },
      config: { baseUrl, apiKey, model, shareContent, temperature: 0.15 },
    });
    if (result.ok) {
      for (const assignment of result.assignments) {
        assignments.push({ file: assignment.file, target: sanitizeRelative(assignment.relative), source: 'model' });
      }
      for (const file of result.unassigned || []) {
        const fallback = fallbackAssignment(file, mode);
        assignments.push({ file, target: fallback.relative, source: fallback.source, rule: fallback.reason });
      }
      modelUsage = result.usage;
    } else {
      modelError = result.error || '模型分类失败';
      for (const file of remaining) {
        const fallback = fallbackAssignment(file, mode);
        assignments.push({ file, target: fallback.relative, source: fallback.source, rule: fallback.reason });
      }
    }
  }
}

const bySource = { rule: 0, model: 0, format: 0 };
for (const assignment of assignments) bySource[assignment.source] = (bySource[assignment.source] || 0) + 1;
const groups = new Map();
for (const assignment of assignments) {
  const list = groups.get(assignment.target) || [];
  list.push(assignment.file.name);
  groups.set(assignment.target, list);
}

let exact = 0;
let prefix = 0;
let groundCount = 0;
if (groundTruth) {
  for (const assignment of assignments) {
    const expected = groundTruth[assignment.file.name];
    if (!expected) continue;
    groundCount += 1;
    const wants = (Array.isArray(expected) ? expected : [expected])
      .map((value) => sanitizeRelative(value))
      .filter(Boolean);
    if (wants.some((want) => assignment.target === want)) exact += 1;
    if (wants.some((want) => assignment.target === want || assignment.target.startsWith(`${want}/`))) prefix += 1;
  }
}

const report = {
  dir,
  mode,
  provider: apiKey ? { baseUrl, model } : null,
  files: files.length,
  skipped,
  scanned: collected.scanned,
  assignments: assignments.map((assignment) => ({
    name: assignment.file.name,
    path: assignment.file.path,
    target: assignment.target,
    source: assignment.source,
    ...(assignment.rule ? { rule: assignment.rule } : {}),
  })),
  targets: [...groups.entries()].map(([target, names]) => ({ target, count: names.length, names: names.slice(0, 5) })),
  bySource,
  contentExtracted,
  modelUsage,
  modelError,
  latencyMs: Date.now() - started,
  accuracy: groundTruth ? {
    exact: groundCount ? Math.round((exact / groundCount) * 100) : 0,
    prefix: groundCount ? Math.round((prefix / groundCount) * 100) : 0,
    matched: groundCount,
  } : null,
};

if (flag('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nMIMICAT 分类评测 · ${dir}`);
  console.log(`模式 ${mode} · ${apiKey ? `${model} @ ${baseUrl}` : '离线(规则 + 格式)'}`);
  console.log(`文件 ${files.length} · 跳过快捷方式 ${skipped} · 规则 ${bySource.rule} · 模型 ${bySource.model} · 格式 ${bySource.format} · 正文 ${contentExtracted} · ${report.latencyMs}ms`);
  if (modelError) console.log(`模型错误:${modelError}`);
  if (modelUsage) console.log(`tokens: prompt ${modelUsage.prompt_tokens || '?'} / completion ${modelUsage.completion_tokens || '?'}`);
  if (report.accuracy) console.log(`准确率: 完全匹配 ${report.accuracy.exact}% · 目标前缀 ${report.accuracy.prefix}% (${report.accuracy.matched} 个有 ground truth)`);
  console.log('');
  for (const item of report.assignments) {
    console.log(`${item.source === 'rule' ? 'R' : item.source === 'model' ? 'M' : 'F'}  ${item.name}  →  ${item.target}`);
  }
  console.log('\n目标分布:');
  for (const target of report.targets.sort((a, b) => b.count - a.count)) {
    console.log(`  ${target.target}  ${target.count} 个  ${target.names.join('、')}`);
  }
}

const minAccuracy = Number(arg('--min-accuracy', '0')) || 0;
if (report.accuracy && report.accuracy.exact < minAccuracy) process.exit(1);
const minPrefixAccuracy = Number(arg('--min-prefix-accuracy', '0')) || 0;
if (report.accuracy && report.accuracy.prefix < minPrefixAccuracy) process.exit(1);

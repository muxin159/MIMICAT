import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeRoots } from '../src/ai/paths.js';
import { applyPlan, undoBatch } from '../src/ai/plans.js';
import { BUILTIN_RULES, allRules, learnRulesFromGroups, matchRule, normalizeRules, ruleFromFiles } from '../src/ai/rules.js';
import { buildClassifyPlan, classifyWithModel, fallbackAssignment, formatTarget, sanitizeRelative } from '../src/ai/classify.js';
import { createFileIndex } from '../src/ai/index.js';
import { streamChatCompletion } from '../src/ai/provider.js';

const temp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `mimicat-${label}-`));

function write(file, content = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function fileRecord(target) {
  const stat = fs.statSync(target);
  return { path: target, name: path.basename(target), size: stat.size, mtime: stat.mtimeMs, dir: stat.isDirectory() };
}

test('无模型时识别项目线索，类型模式和模糊名称保持按类型分类', () => {
  const target = (name, mode='hybrid') => fallbackAssignment({ name },mode).relative;
  assert.equal(target('星桥项目-预算.xlsx'),'项目/星桥项目');
  assert.equal(target('客户远山_投标书.pdf'),'项目/客户远山');
  assert.equal(target('客户远山_投标书.pdf','format'),'文档/PDF');
  assert.equal(target('投标书.pdf'),'资料/文档/PDF');
  assert.equal(target('会议海报.jpg'),'设计素材/海报');
  assert.equal(target('海报报价.pdf'),'资料/文档/PDF');
  assert.equal(target('driver-backup.7z'),'系统/驱动备份');
  assert.equal(target('驱动更新.zip'),'资料/压缩包');
  assert.equal(target('临时笔记 3.txt'),'收件箱');
});

test('规则:内置强信号、学习规则、按扩展名记住', () => {
  const rules = allRules([]);
  assert.ok(BUILTIN_RULES.length >= 5);
  assert.equal(matchRule({ name: '微信截图_2026.png' }, rules).rule.id, 'builtin-screenshot');
  assert.equal(matchRule({ name: '微信截图_2026.png' }, rules, 'format'), null);
  assert.equal(matchRule({ name: '2026 发票.pdf' }, rules).rule.target, '财务/发票');
  assert.equal(matchRule({ name: 'Setup.exe' }, rules).rule.target, '软件/安装包');
  assert.equal(matchRule({ name: '随便.txt' }, rules), null);

  const learned = normalizeRules([{
    label: '客户A · 报价', match: { ext: ['.pdf'], nameAny: ['客户a'] }, target: '项目/客户A', source: 'learned',
  }]);
  const hit = matchRule({ name: '客户A-报价单.pdf' }, [...learned, ...BUILTIN_RULES]);
  assert.equal(hit.rule.target, '项目/客户A');

  const manual = ruleFromFiles([{ name: 'a.docx' }, { name: 'b.docx' }], '合同', 'Word 合同');
  assert.deepEqual(manual.match.ext, ['.docx']);
  assert.equal(manual.source, 'manual');
});

test('规则学习:同组重复特征才学,避免坏规则', () => {
  const groups = [
    { target: '项目/客户A', files: [{ name: '客户A-合同.docx' }, { name: '客户A-报价.docx' }] },
    { target: '资料/图片', files: [{ name: 'a.png' }, { name: 'b.png' }] },
    { target: '资料/视频', files: [{ name: 'a.mp4' }] },
  ];
  const learned = learnRulesFromGroups(groups, []);
  assert.ok(learned.some((rule) => rule.target === '项目/客户A' && rule.match.nameAny?.includes('客户')));
  assert.ok(!learned.some((rule) => rule.target === '资料/视频'));
});

test('格式目标与相对路径清理', () => {
  assert.equal(formatTarget({ name: 'a.png', dir: false }, 'format'), '图片');
  assert.equal(formatTarget({ name: 'a.pdf', dir: false }, 'hybrid'), '资料/文档/PDF');
  assert.equal(sanitizeRelative('项目/../客户:A?'), '项目/客户A');
  assert.equal(sanitizeRelative('', '收件箱'), '收件箱');
  assert.equal(sanitizeRelative('a/b/c/d'), 'a/b/c');
});

test('分类方案:移动进资料库、冲突与撤销', async () => {
  const root = temp('classify');
  const roots = normalizeRoots([root]);
  const library = path.join(root, 'MIMICAT 资料库');
  const a = path.join(root, '猫咪.png');
  const b = path.join(root, '客户A-报价.pdf');
  const c = path.join(root, '客户A-合同.pdf');
  write(a, 'png');
  write(b, 'pdf');
  write(c, 'pdf');

  const built = buildClassifyPlan({
    libraryRoot: library,
    roots,
    mode: 'hybrid',
    assignments: [
      { file: fileRecord(a), relative: '资料/图片', source: 'format' },
      { file: fileRecord(b), relative: '项目/客户A', source: 'model', reason: '同客户' },
      { file: fileRecord(c), relative: '项目/客户A', source: 'model', reason: '同客户' },
    ],
  });
  assert.equal(built.ok, true);
  assert.equal(built.groups.length, 2);
  assert.ok(built.plan.operations.some((op) => op.op === 'move' && op.toDir === path.join(library, '项目', '客户A')));

  const applied = await applyPlan(built.plan, { roots });
  assert.equal(applied.summary.moved, 3);
  assert.equal(fs.existsSync(path.join(library, '项目', '客户A', '客户A-报价.pdf')), true);
  assert.equal(fs.existsSync(b), false);

  const undone = await undoBatch(applied.undo, { roots });
  assert.equal(undone.failures.length, 0);
  assert.equal(fs.existsSync(b), true);
});

test('分类方案:已在目标目录的文件不会重复移动', () => {
  const root = temp('classify-same');
  const roots = normalizeRoots([root]);
  const library = path.join(root, 'lib');
  const file = path.join(library, '资料', '图片', 'a.png');
  write(file, 'x');
  const built = buildClassifyPlan({
    libraryRoot: library, roots, mode: 'hybrid',
    assignments: [{ file: fileRecord(file), relative: '资料/图片' }],
  });
  assert.equal(built.ok, false);
});

test('模型分类:解析 JSON、忽略不存在的路径、未分配文件保留', async () => {
  const files = [
    { path: 'C:\\a\\客户A-合同.pdf', name: '客户A-合同.pdf', size: 10, mtime: Date.now(), contentText: '客户A 2026 年合同,金额 128000 元' },
    { path: 'C:\\a\\随便.txt', name: '随便.txt', size: 10, mtime: Date.now() },
  ];
  let prompt = '';
  const provider = {
    chat: async ({ messages }) => {
      prompt = messages[messages.length - 1].content;
      return {
        message: {
          role: 'assistant',
          content: '```json\n{"groups":[{"folder":"项目/客户A","reason":"同客户","files":["C:\\\\a\\\\客户A-合同.pdf","C:\\\\不存在.pdf"]}]}\n```',
        },
      };
    },
  };
  const result = await classifyWithModel({
    files, mode: 'topic', libraryRoot: 'C:\\lib', provider, config: { shareContent: true },
  });
  assert.match(prompt, /128000/);
  assert.equal(result.ok, true);
  assert.equal(result.assignments.length, 1);
  assert.equal(result.assignments[0].relative, '项目/客户A');
  assert.equal(result.unassigned.length, 1);
  assert.equal(result.unassigned[0].name, '随便.txt');
});

test('分类请求尊重正文读取与发送开关，包含文本回退和已提取正文', async () => {
  const root = temp('policy');
  const file = path.join(root, 'demo.txt');
  write(file, 'PRIVATE_MARKER');
  for (const config of [{}, { shareContent: true, readContent: false }, { readContent: true, shareContent: false }]) {
    let sent;
    await classifyWithModel({
      files: [fileRecord(file), { name: '附件.pdf', path: path.join(root, '附件.pdf'), contentText: 'PRIVATE_MARKER' }],
      mode: 'topic', libraryRoot: root, config,
      provider: { chat: async ({ messages }) => {
        sent = JSON.stringify(messages);
        return { message: { content: '{"groups":[]}' } };
      } },
    });
    assert.match(sent, /demo.txt/);
    assert.doesNotMatch(sent, /PRIVATE_MARKER/);
  }
});

test('重扫保留未变正文，撤权清除旧索引并阻止在途扫描写回', async () => {
  const root = temp('revoke');
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  const file = path.join(a, 'demo.txt');
  write(file, 'oldPhrase');
  write(path.join(b, 'other.txt'));
  const store = path.join(root, 'index.json');
  const index = createFileIndex(store);
  await index.scan([a, b]);
  index.upsertSnippet(file, 'oldPhrase');
  await index.scan([a, b]);
  assert.equal(index.search('oldPhrase').total, 1);
  assert.equal(index.search('oldPhrase', { content: false }).total, 0);
  await index.scan([b]);
  assert.equal(index.search('oldPhrase').total, 0);
  await index.scan([a, b]);
  index.upsertSnippet(file, 'oldPhrase');
  const pending = index.scan([a, b]);
  index.restrict([b], () => false);
  await pending;
  assert.equal(index.search('demo.txt').total, 0);
  assert.equal(createFileIndex(store).search('oldPhrase').total, 0);
});

test('索引:扫描、搜索、分类后增量更新', async () => {
  const root = temp('index');
  write(path.join(root, '客户A-报价.pdf'), 'pdf');
  write(path.join(root, '截图.png'), 'png');
  const indexFile = path.join(root, 'index.json');
  const index = createFileIndex(indexFile);
  const scanned = await index.scan([root], { maxFiles: 100 });
  assert.equal(scanned.entries, 2);
  assert.equal(index.search('报价').matches[0].name, '客户A-报价.pdf');
  assert.equal(index.search('客户').total, 1);
  assert.equal(index.search('png').total, 1);

  const moved = path.join(root, '资料', '文档', '客户A-报价.pdf');
  write(moved, 'pdf');
  fs.rmSync(path.join(root, '客户A-报价.pdf'));
  index.remove(path.join(root, '客户A-报价.pdf'));
  index.upsertPath(moved);
  assert.equal(index.search('报价').matches[0].path, moved);
  index.flush();
  assert.equal(fs.existsSync(indexFile), true);
});

test('索引搜索工具:走回调并补上展示字段', async () => {
  const { createToolbox } = await import('../src/ai/tools.js');
  const box = createToolbox({
    roots: [],
    callbacks: {
      searchIndex: async (query, options) => ({
        total: 1,
        updatedAt: Date.now(),
        matches: [{ name: `${query}.pdf`, path: `C:\\lib\\${query}.pdf`, size: 12, mtime: Date.now(), category: 'pdf' }],
      }),
    },
  });
  const result = await box.run('search_index', { query: '报价' });
  assert.equal(result.ok, true);
  assert.equal(result.source, 'index');
  assert.equal(result.matches[0].name, '报价.pdf');
  assert.equal(result.matches[0].sizeText, '12 B');
});

test('流式:content 与 tool_calls 增量都能拼接', async () => {  const sse = [
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"list_directory","arguments":"{\\"path\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"C:\\\\\\\\x\\"}"}}]}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const body = new ReadableStream({
    start(controller) {
      for (const part of sse) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
  const deltas = [];
  const result = await streamChatCompletion({
    config: { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' },
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: async () => ({ ok: true, body }),
    onDelta: (piece) => deltas.push(piece),
  });
  assert.equal(deltas.join(''), '你好');
  assert.equal(result.message.tool_calls.length, 1);
  assert.equal(result.message.tool_calls[0].function.name, 'list_directory');
  assert.equal(JSON.parse(result.message.tool_calls[0].function.arguments).path, 'C:\\x');
});

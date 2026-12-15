import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeAiConfig, publicAiConfig, clampBounds } from '../src/ai/config.js';
import { guardPath, normalizeRoots, isInside, categoryOf, humanSize, uniquePath } from '../src/ai/paths.js';
import { reviewPlan, validatePlan, applyPlan, undoBatch } from '../src/ai/plans.js';
import { createToolbox } from '../src/ai/tools.js';
import { localIntent, runLocal } from '../src/ai/local.js';
import { createAgent } from '../src/ai/agent.js';
import { parseResponsesError, chatCompletion } from '../src/ai/provider.js';

const temp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `mimicat-${label}-`));

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

test('预览绑定批次，确认时校验勾选、资料库目录、变化和回收授权', async () => {
  const root = temp('review');
  const roots = normalizeRoots([root]);
  const from = path.join(root, '原件.txt');
  const discard = path.join(root, '旧版.txt');
  const lib = path.join(roots[0], '资料库');
  fs.mkdirSync(lib);
  write(from, 'a');
  write(discard, 'b');
  const { plan } = validatePlan({ operations: [
    { op: 'move', from, toDir: path.join(lib, '默认') },
    { op: 'trash', path: discard, reason: '用户勾选的副本' },
  ] }, roots);
  plan.library = lib;
  const selection = { id: plan.id, indices: [0] };
  assert.equal(reviewPlan(plan, { ...selection, id: 'old' }, roots).ok, false);
  assert.equal(reviewPlan(plan, { ...selection, targets: { 0: '../outside' } }, roots).ok, false);
  assert.equal(reviewPlan(plan, { ...selection, indices: [1] }, roots).ok, false);
  assert.equal(reviewPlan(plan, { ...selection, indices: [1], confirmTrash: true }, roots).ok, true);
  const checked = reviewPlan(plan, { ...selection, targets: { 0: '项目/用户' } }, roots);
  assert.ok(checked.ok, checked.error);
  assert.equal(checked.plan.operations.length, 1);
  const applied = await applyPlan(checked.plan, { roots });
  assert.ok(fs.existsSync(path.join(lib, '项目', '用户', '原件.txt')));
  assert.ok(fs.existsSync(discard));
  assert.equal((await undoBatch(applied.undo, { roots: [] })).restored.length, 0);
  await undoBatch(applied.undo, { roots });
  write(from, 'changed');
  assert.equal(reviewPlan(plan, selection, roots).ok, false);
});

test('离线找回、时间与类型过滤、正文多词匹配和取消', async () => {
  const dir = temp('local');
  write(path.join(dir, '附件.txt'), '华东展会 搭建费');
  write(path.join(dir, '其他.txt'), '华东展会');
  write(path.join(dir, '附件.md'), '华东展会 搭建费');
  const task = localIntent('近7天 华东 搭建费 txt', true);
  assert.equal(task.sinceDays, 7);
  assert.equal(localIntent('帮我写日程'), null);
  assert.equal(localIntent('整理记录：附件').type, 'history');
  assert.equal(localIntent('本地查重').type, 'duplicates');
  const tools = createToolbox({ roots: [dir], callbacks: { searchIndex: () => ({ matches: [], total: 0 }) } });
  const control = new AbortController();
  const result = await runLocal(task, tools, control.signal, true);
  assert.deepEqual(result.files.map(f => f.name), ['附件.txt']);
  assert.equal((await runLocal(task, tools, control.signal, false)).files.length, 0);
  control.abort();
  await assert.rejects(runLocal(task, tools, control.signal, true), /abort/i);
});

test('清空受管目录与初始默认目录区分，默认不向模型发送正文', () => {
  assert.equal(normalizeAiConfig({}).rootsConfigured, false);
  assert.equal(normalizeAiConfig({ roots: [], rootsConfigured: true }).rootsConfigured, true);
  assert.equal(normalizeAiConfig({}).shareContent, false);
});

test('guardPath 只放行根目录内、拒绝相对路径和外部路径', () => {
  const root = temp('guard');
  const roots = normalizeRoots([root]);
  assert.equal(roots.length, 1);
  const inside = path.join(root, 'a.txt');
  write(inside, 'hi');

  assert.equal(guardPath(roots, inside).ok, true);
  assert.equal(guardPath(roots, root).ok, true);
  assert.equal(guardPath(roots, root, { allowRoot: false }).ok, false);
  assert.equal(guardPath(roots, 'a.txt').ok, false);
  assert.equal(guardPath(roots, path.join(root, '..', 'outside.txt')).ok, false);
  assert.equal(guardPath(roots, path.join(root, 'missing.txt')).ok, false);
  assert.equal(guardPath(roots, path.join(root, 'missing.txt'), { mustExist: false }).ok, true);
  assert.equal(isInside(root, path.join(root, 'x', 'y')), true);
});

test('路径工具:分类、大小、重名', () => {
  assert.equal(categoryOf('a.PNG'), 'image');
  assert.equal(categoryOf('r.pdf'), 'pdf');
  assert.equal(categoryOf('x.unknown'), 'other');
  assert.equal(humanSize(1536), '1.5 KB');
  const root = temp('unique');
  write(path.join(root, '报告.pdf'), '1');
  assert.equal(path.basename(uniquePath(root, '报告.pdf')), '报告 (2).pdf');
});

test('validatePlan 拦截越界、隐藏文件、重复操作和非法文件名', () => {
  const root = temp('validate');
  const roots = normalizeRoots([root]);
  write(path.join(root, '桌面截图.png'), 'x');
  write(path.join(root, '.hidden'), 'x');
  write(path.join(root, '报价.pdf'), 'x');

  const ok = validatePlan({
    title: '测试',
    summary: '分组',
    operations: [
      { op: 'mkdir', path: path.join(root, '图片') },
      { op: 'move', from: path.join(root, '桌面截图.png'), toDir: path.join(root, '图片') },
    ],
  }, roots);
  assert.equal(ok.ok, true);
  assert.equal(ok.plan.stats.byOp.move, 1);
  assert.equal(ok.plan.operations[1].name, '桌面截图.png');

  const outside = validatePlan({ operations: [{ op: 'move', from: path.join(os.tmpdir(), 'x.txt'), toDir: root }] }, roots);
  assert.equal(outside.ok, false);

  const hidden = validatePlan({ operations: [{ op: 'move', from: path.join(root, '.hidden'), toDir: root }] }, roots);
  assert.equal(hidden.ok, false);

  const duplicate = validatePlan({
    operations: [
      { op: 'move', from: path.join(root, '报价.pdf'), toDir: root },
      { op: 'move', from: path.join(root, '报价.pdf'), toDir: path.join(root, '图片') },
    ],
  }, roots);
  assert.equal(duplicate.ok, false);

  const badName = validatePlan({ operations: [{ op: 'rename', path: path.join(root, '报价.pdf'), name: '../evil.pdf' }] }, roots);
  assert.equal(badName.ok, false);

  const rootMove = validatePlan({ operations: [{ op: 'move', from: root, toDir: path.join(root, 'x') }] }, roots);
  assert.equal(rootMove.ok, false);

  write(path.join(root, '微信.lnk'), 'x');
  const shortcutOnly = validatePlan({ operations: [{ op: 'move', from: path.join(root, '微信.lnk'), toDir: path.join(root, '图片') }] }, roots);
  assert.equal(shortcutOnly.ok, false);
  const mixedShortcut = validatePlan({
    operations: [
      { op: 'move', from: path.join(root, '微信.lnk'), toDir: path.join(root, '图片') },
      { op: 'move', from: path.join(root, '桌面截图.png'), toDir: path.join(root, '图片') },
    ],
  }, roots);
  assert.equal(mixedShortcut.ok, true);
  assert.equal(mixedShortcut.plan.stats.byOp.move, 1);
  assert.ok(mixedShortcut.plan.warnings.some((warning) => warning.includes('快捷方式')));

  const trash = validatePlan({ operations: [{ op: 'trash', path: path.join(root, '报价.pdf'), reason: '垃圾' }] }, roots);
  assert.equal(trash.ok, true);
  assert.equal(trash.plan.warnings.length, 1);

  const trashNoReason = validatePlan({ operations: [{ op: 'trash', path: path.join(root, '报价.pdf') }] }, roots);
  assert.equal(trashNoReason.ok, false);
});

test('applyPlan 真正移动/改名,mkdir 后 undoBatch 完整还原', async () => {
  const root = temp('apply');
  const roots = normalizeRoots([root]);
  const a = path.join(root, 'a.png');
  const b = path.join(root, 'b.png');
  const doc = path.join(root, '旧名字.pdf');
  write(a, 'aaa');
  write(b, 'bbb');
  write(doc, 'doc');

  const result = validatePlan({
    title: '整理',
    summary: '测试',
    operations: [
      { op: 'mkdir', path: path.join(root, '图片') },
      { op: 'move', from: a, toDir: path.join(root, '图片') },
      { op: 'move', from: b, toDir: path.join(root, '图片') },
      { op: 'rename', path: doc, name: '新名字.pdf' },
    ],
  }, roots);
  assert.equal(result.ok, true);

  const applied = await applyPlan(result.plan, { roots });
  assert.equal(applied.ok, true);
  assert.equal(applied.summary.moved, 2);
  assert.equal(applied.summary.renamed, 1);
  assert.equal(fs.existsSync(a), false);
  assert.equal(fs.existsSync(path.join(root, '图片', 'a.png')), true);
  assert.equal(fs.existsSync(path.join(root, '新名字.pdf')), true);

  const undone = await undoBatch(applied.undo);
  assert.equal(undone.failures.length, 0);
  assert.equal(fs.existsSync(a), true);
  assert.equal(fs.existsSync(b), true);
  assert.equal(fs.existsSync(path.join(root, '旧名字.pdf')), true);
  assert.equal(fs.existsSync(path.join(root, '图片')), false);
});

test('applyPlan 遇到中途失败时继续执行其余项并报告', async () => {
  const root = temp('partial');
  const roots = normalizeRoots([root]);
  const a = path.join(root, 'a.txt');
  const b = path.join(root, 'b.txt');
  write(a, 'a');
  write(b, 'b');
  const result = validatePlan({
    operations: [
      { op: 'move', from: a, toDir: path.join(root, 'docs') },
      { op: 'move', from: b, toDir: path.join(root, 'docs') },
    ],
  }, roots);
  assert.equal(result.ok, true);
  fs.rmSync(a);
  const applied = await applyPlan(result.plan, { roots });
  assert.equal(applied.ok, false);
  assert.equal(applied.summary.failed, 1);
  assert.equal(fs.existsSync(path.join(root, 'docs', 'b.txt')), true);
});

test('工具:overview / list / search 文件名与正文 / duplicates', async () => {
  const root = temp('tools');
  const roots = normalizeRoots([root]);
  write(path.join(root, '项目报价单-2026.pdf'), 'pdf');
  write(path.join(root, '会议纪要.md'), '今天的会议决定:下周一提交报价。');
  write(path.join(root, '截图 2026-12-01.png'), 'png');
  write(path.join(root, '下载', '重复.zip'), 'same-content');
  write(path.join(root, '下载', '重复副本.zip'), 'same-content');

  const toolbox = createToolbox({ roots });
  const overview = await toolbox.run('folder_overview', {});
  assert.equal(overview.ok, true);
  assert.ok(overview.scannedFiles >= 4);
  assert.ok(overview.categories['文档'] >= 1);
  assert.ok(overview.newest.some((file) => file.path.endsWith('会议纪要.md')));
  assert.ok(overview.roots[0].entries.some((file) => file.name === '项目报价单-2026.pdf'));

  const list = await toolbox.run('list_directory', { path: root });
  assert.equal(list.ok, true);
  assert.ok(list.entries.some((entry) => entry.name === '下载' && entry.dir));

  const byName = await toolbox.run('search_files', { query: '报价' });
  assert.equal(byName.ok, true);
  assert.ok(byName.matches.some((file) => file.name === '项目报价单-2026.pdf'));

  const byContent = await toolbox.run('search_files', { query: '下周一', content: true });
  assert.equal(byContent.ok, true);
  assert.ok(byContent.matches.some((file) => file.name === '会议纪要.md' && file.why === '内容'));

  const dup = await toolbox.run('find_duplicates', { path: root, minSizeMb: 0 });
  assert.equal(dup.ok, true);
  assert.ok(dup.groups.length >= 1);

  const read = await toolbox.run('read_text_file', { path: path.join(root, '会议纪要.md') });
  assert.equal(read.ok, true);
  assert.match(read.content, /报价/);

  const info = await toolbox.run('file_info', { paths: [path.join(root, '项目报价单-2026.pdf'), path.join(root, '会议纪要.md')] });
  assert.equal(info.ok, true);
  assert.equal(info.entries.length, 2);
  assert.match(info.entries[1].preview, /下周一/);

  const clipboardBox = createToolbox({
    roots,
    callbacks: { readClipboard: (max) => ({ ok: true, chars: 5, text: 'hello', max }) },
  });
  const clip = await clipboardBox.run('read_clipboard', { maxChars: 100 });
  assert.equal(clip.ok, true);
  assert.equal(clip.text, 'hello');

  const outside = await toolbox.run('list_directory', { path: os.tmpdir() });
  assert.equal(outside.ok, false);
});

test('Agent:工具调用 → 方案暂停,不移动文件;resolvePlan 后历史合法', async () => {
  const root = temp('agent');
  const roots = normalizeRoots([root]);
  const a = path.join(root, 'a.png');
  const b = path.join(root, 'b.pdf');
  write(a, 'a');
  write(b, 'b');
  const toolbox = createToolbox({ roots });

  const planArgs = {
    title: '分组',
    summary: '图片和文档分开',
    operations: [
      { op: 'mkdir', path: path.join(root, '图片') },
      { op: 'move', from: a, toDir: path.join(root, '图片') },
      { op: 'move', from: b, toDir: path.join(root, '文档') },
    ],
  };
  const responses = [
    { message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'folder_overview', arguments: '{}' } }] } },
    { message: { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'propose_plan', arguments: JSON.stringify(planArgs) } }] } },
  ];
  let index = 0;
  const provider = { chat: async () => responses[Math.min(index++, responses.length - 1)] };
  const events = [];
  const agent = createAgent({
    provider, toolbox, getRoots: () => roots, config: { maxSteps: 5 }, onEvent: (event) => events.push(event),
  });

  const result = await agent.run('帮我整理桌面');
  assert.equal(result.status, 'plan');
  assert.equal(fs.existsSync(a), true, '方案确认前不能动文件');
  assert.ok(events.some((event) => event.type === 'plan'));
  assert.ok(agent.transcript.some((item) => item.role === 'user'));

  assert.equal(agent.pending.plan.operations.length, 3);
  agent.resolvePlan({ status: 'applied', ok: true, summary: { moved: 2, failed: 0 }, undo: [{}] });
  assert.equal(agent.pending, null);
  const history = agent.history;
  const lastAssistant = history.filter((message) => message.role === 'assistant').at(-1);
  assert.ok(lastAssistant.tool_calls.length);
  const toolIds = history.filter((message) => message.role === 'tool').map((message) => message.tool_call_id);
  assert.ok(toolIds.includes('c2'));
});

test('Agent:同一轮里方案之后的调用被跳过,并补上 tool 结果', async () => {
  const root = temp('planmulti');
  const roots = normalizeRoots([root]);
  const file = path.join(root, 'a.png');
  write(file, 'a');
  const toolbox = createToolbox({ roots });
  const planArgs = {
    title: '分组',
    summary: '图片分开',
    operations: [
      { op: 'mkdir', path: path.join(root, '图片') },
      { op: 'move', from: file, toDir: path.join(root, '图片') },
    ],
  };
  const provider = {
    chat: async () => ({
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'propose_plan', arguments: JSON.stringify(planArgs) } },
          { id: 'c2', type: 'function', function: { name: 'list_directory', arguments: JSON.stringify({ path: root }) } },
        ],
      },
    }),
  };
  const agent = createAgent({ provider, toolbox, getRoots: () => roots, config: { maxSteps: 3 } });
  const result = await agent.run('整理');
  assert.equal(result.status, 'plan');
  const tools = agent.history.filter((message) => message.role === 'tool');
  assert.deepEqual(tools.map((message) => message.tool_call_id), ['c1', 'c2']);
  assert.match(tools[1].content, /没有执行/);
});

test('Agent:流式片段只生成一条助手消息', async () => {
  const toolbox = createToolbox({ roots: [] });
  const events = [];
  const provider = {
    stream: async ({ onDelta }) => {
      onDelta('你');
      onDelta('好');
      return { message: { role: 'assistant', content: '你好', tool_calls: [] } };
    },
  };
  const agent = createAgent({ provider, toolbox, getRoots: () => [], config: { maxSteps: 3, stream: true }, onEvent: (event) => events.push(event) });
  const result = await agent.run('打个招呼');
  assert.equal(result.status, 'done');
  const assistants = agent.transcript.filter((item) => item.role === 'assistant');
  assert.equal(assistants.length, 1);
  assert.equal(assistants[0].text, '你好');
  assert.equal(assistants[0].streaming, false);
  assert.equal(events.filter((event) => event.type === 'assistant-delta').length, 2);
});

test('Agent:模型报错时进入错误状态,不会卡在 running', async () => {
  const toolbox = createToolbox({ roots: [] });
  const provider = { chat: async () => { throw new Error('API Key 无效'); } };
  const events = [];
  const agent = createAgent({ provider, toolbox, getRoots: () => [], config: { maxSteps: 3 }, onEvent: (event) => events.push(event) });
  const result = await agent.run('找文件');
  assert.equal(result.status, 'error');
  assert.equal(agent.running, false);
  assert.ok(events.some((event) => event.type === 'error'));
});

test('配置归一化与脱敏', () => {
  const fixture = 'fixture-1234';
  const config = normalizeAiConfig({
    baseUrl: 'https://api.deepseek.com/v1/',
    apiKey: fixture,
    model: 'deepseek-flash',
    roots: ['C:\\Users\\me\\Desktop', 'relative', 'C:\\Users\\me\\Desktop'],
    maxSteps: 99,
  });
  assert.equal(config.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(config.maxSteps, 12);
  assert.equal(config.roots.length, 1);
  const publicConfig = publicAiConfig(config);
  assert.equal(publicConfig.hasKey, true);
  assert.equal(publicConfig.keyHint, '••••1234');
  assert.equal(JSON.stringify(publicConfig).includes(fixture.slice(0, -4)), false);
  assert.equal(clampBounds({ x: -9999, y: 0, width: 2000, height: 100 }, { x: 0, y: 0, width: 1920, height: 1080 }).x, 0);
});

test('HTTP 错误映射成能看懂的中文', () => {
  assert.match(parseResponsesError(401, '{}').message, /API Key/);
  assert.match(parseResponsesError(429, '{}').message, /额度|限流/);
  assert.equal(parseResponsesError(500, '{}').retryable, true);
});

test('chatCompletion 发送工具调用并解析返回', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return {
      ok: true,
      json: async () => ({
        model: 'demo',
        choices: [{ message: { role: 'assistant', content: null, tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'list_directory', arguments: '{"path":"C:\\\\x"}' } },
        ] } }],
      }),
    };
  };
  const result = await chatCompletion({
    config: { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'demo', temperature: 0.2 },
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ type: 'function', function: { name: 'list_directory', parameters: { type: 'object' } } }],
    fetchImpl,
  });
  assert.equal(seen.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(seen.body.tools.length, 1);
  assert.equal(result.message.tool_calls[0].function.name, 'list_directory');
  assert.equal(JSON.parse(result.message.tool_calls[0].function.arguments).path, 'C:\\x');
});

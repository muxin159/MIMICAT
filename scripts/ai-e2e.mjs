#!/usr/bin/env node
/**
 * AI 管家的端到端自检(离线假模型,不需要 API Key):
 * 开窗口 → 说一句话 → 生成方案 → 执行 → 撤销。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const candidateDir = process.argv.includes('--versioned') ? 'MIMICAT-' + JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version : 'public-candidate';
const candidate = process.argv.includes('--candidate');
const packaged = candidate || process.argv.includes('--preview');
const electron = packaged
  ? path.join(appRoot, 'release', candidate ? candidateDir : 'file-skills-preview', 'MIMICAT-win32-x64', 'MIMICAT.exe')
  : path.join(appRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const offline = process.argv.includes('--offline');
const welcome = process.argv.includes('--welcome');
const PORT = welcome ? 9336 : offline ? 9335 : 9334;
const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'mc-e2e-'));
const profile = path.join(tmp, 'cairn-test-profile');
const desktop = path.join(profile, 'desktop');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const env = { ...process.env, CAIRN_TEST: '1', CAIRN_AI_MOCK: offline ? '0' : '1', TEMP: tmp, TMP: tmp, TMPDIR: tmp, CAIRN_TEST_CLIPBOARD: 'MIMICAT-CLIP-TEST' };
delete env.ELECTRON_RUN_AS_NODE;
env.CAIRN_TEST_LIBRARY = welcome ? 'welcome' : '1';
const child = spawn(electron, [...(packaged ? [] : ['.']), `--remote-debugging-port=${PORT}`], { cwd: appRoot, env, stdio: 'inherit' });

async function connect(page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    const slot = pending.get(msg.id);
    if (!slot) return;
    pending.delete(msg.id);
    if (msg.error) slot.reject(new Error(msg.error.message));
    else slot.resolve(msg.result);
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    seq += 1;
    pending.set(seq, { resolve, reject });
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? '页面执行出错');
    return result.result?.value;
  };
  const waitFor = async (expression, label, timeout = 15000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evaluate(expression)) return true;
      await sleep(200);
    }
    console.log('面板状态', await evaluate('document.body.innerText.slice(-600)'));
    throw new Error(`等待超时:${label}`);
  };
  return { ws, send, evaluate, waitFor };
}

async function pagesNow() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    return list.filter((target) => target.type === 'page' && /index\.html/.test(target.url));
  } catch { return []; }
}

async function main() {
  let pages = [];
  for (let i = 0; i < 90; i += 1) {
    await sleep(400);
    pages = await pagesNow();
    if (pages.some((page) => page.url.includes('surface=cat'))) break;
  }
  if (!pages.some((page) => page.url.includes('surface=cat'))) throw new Error('应用没起来');

  // 往一次性桌面上放三份文件,让 mock 模型能生成真实方案。
  fs.mkdirSync(desktop, { recursive: true });
  const seeded = ['测试截图.png', '测试报价.pdf', '测试纪要.md'];
  for (const name of seeded) fs.writeFileSync(path.join(desktop, name), `demo ${name}`, 'utf8');

  let cat;
  for (const page of pages.filter(page => page.url.includes('surface=cat'))) {
    cat = await connect(page);
    await cat.waitFor("!!document.querySelector('.crn-cap')", '猫猫出现');
    if (await cat.evaluate(`(() => {
      const r = document.querySelector('.crn-cap').getBoundingClientRect();
      return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
    })()`)) break;
    cat.ws.close();
    cat = null;
  }
  if (!cat) throw new Error('未找到可见的悬浮猫');
  if (welcome) {
    const { default: assert } = await import('node:assert/strict');
    async function settingsPage() {
      for (let attempt = 0; attempt < 40; attempt++) {
        const page = (await pagesNow()).find(page => page.url.includes('surface=settings'));
        if (page) return connect(page);
        await sleep(150);
      }
      throw new Error('未找到引导窗口');
    }
    const first = await settingsPage();
    const ready = "document.querySelectorAll('.common-options input').length === 3";
    await first.waitFor(ready, '首次启动引导');
    assert.equal(await first.evaluate("document.querySelectorAll('.common-options input:checked').length"),0);
    assert.equal(await first.evaluate("document.querySelector('.common-primary button').textContent"),'选择主库');
    assert.equal(await first.evaluate("document.querySelector('.common-folders footer .primary').disabled"),true);
    assert.equal(await first.evaluate("window.cairn.aiIndex().then(index => index.size)"),0);
    await first.waitFor("window.cairn.load().then(s => s.settings.commonFoldersShown === true)",'记录已提示');
    await sleep(350);
    const capture = async (page, name) => {
      const png = await page.send('Page.captureScreenshot', { format:'png' });
      fs.writeFileSync(path.join(profile,name),Buffer.from(png.data,'base64'));
    };
    await capture(first,'welcome.png');
    await first.evaluate("document.querySelector('.common-skip').click(); true");
    first.ws.close();
    await sleep(400);
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'mimicat.json'))).settings.commonFoldersShown,true);
    assert.equal(fs.existsSync(path.join(profile,'ai-config.json')),false);
    console.log('PASS  首次引导默认不选中，跳过后只记录提示状态');
    await cat.evaluate("window.cairn.openSettings()");
    const settings = await settingsPage();
    await settings.waitFor("!!document.querySelector('.ai-set-actions')", '设置页');
    await settings.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === '扫描常用文件夹').click()");
    await settings.waitFor(ready,'重新进入常用文件夹');
    assert.equal(await settings.evaluate("window.cairn.commonFolders('preview', ['unexpected']).then(r => r.ok)"),false);
    assert.equal(await cat.evaluate("window.cairn.commonFolders('preview', ['desktop']).then(r => r.ok)"),false);
    await settings.evaluate("document.querySelector('.common-options input').click()");
    await settings.evaluate("document.querySelector('.common-folders footer .primary').click()");
    await settings.waitFor("!!document.querySelector('.common-options strong')",'单次扫描');
    assert.equal(await settings.evaluate("document.querySelectorAll('.common-options strong').length"),1);
    assert.match(await settings.evaluate("document.querySelector('.common-options strong').textContent"),/3 个文件/);
    await sleep(350);
    await capture(settings,'preview-once.png');
    console.log('Preview', profile);
    assert.equal(await settings.evaluate("window.cairn.aiConfig().then(s => s.roots.length + s.index.size + s.config.managedCount)"),0);
    assert.equal(fs.existsSync(path.join(profile,'ai-content.json')),false);
    assert.equal(fs.existsSync(path.join(profile,'ai-config.json')),false);
    assert.ok(seeded.every(name=>fs.existsSync(path.join(desktop,name))));
    console.log('PASS  设置可重新进入，只统计勾选目录，未增加授权、索引或正文缓存');
    settings.ws.close();
    cat.ws.close();
    return 0;
  }
  if (offline) {
    await cat.evaluate('document.fonts.ready.then(() => true)');
    await sleep(300);
    const clip = await cat.evaluate(`(() => {
      const r = document.querySelector('.crn-cap').getBoundingClientRect();
      return {x:Math.max(0, Math.floor(r.x-12)), y:Math.max(0, Math.floor(r.y-18)),
        width:Math.ceil(r.width+24), height:Math.ceil(r.height+32), scale:1};
    })()`);
    const cap = await cat.send('Page.captureScreenshot', {format:'png', clip, captureBeyondViewport:true});
    fs.writeFileSync(path.join(profile,'cat.png'),Buffer.from(cap.data,'base64'));
    console.log('Preview',path.join(profile,'cat.png'));
  }
  await cat.evaluate(offline
    ? 'window.cairn.openAi([' + JSON.stringify(path.join(desktop, seeded[0])) + '])'
    : 'window.cairn.openAi()');

  let aiPage = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep(250);
    aiPage = (await pagesNow()).find((page) => page.url.includes('surface=ai'));
    if (aiPage) break;
  }
  if (!aiPage) throw new Error('AI 窗口没打开');

  const ai = await connect(aiPage);
  await ai.waitFor("!!document.querySelector('.ai-float')", 'AI 面板出现');
  const state = await ai.evaluate('window.cairn.aiState()');
  const steps = [];
  const check = (name, ok, detail = '') => {
    steps.push({ name, ok });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
  };
  const mouse = (type, point, clickCount = 1) => ai.send('Input.dispatchMouseEvent',
    {type, ...point, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount});
  const handleCenter = selector => ai.evaluate(`(() => {
    const r = document.querySelector('${selector}').getBoundingClientRect();
    return {x:r.x+r.width/2, y:r.y+r.height/2};
  })()`);
  const dragHandle = async (selector, dx, dy) => {
    const point = await handleCenter(selector);
    const target = {x:point.x+dx, y:point.y+dy};
    await mouse('mousePressed', point);
    await mouse('mouseMoved', target);
    await mouse('mouseReleased', target);
    await sleep(300);
  };
  const resetHeight = async (selector) => {
    const point = await handleCenter(selector);
    for (const count of [1,2]) {
      await mouse('mousePressed', point, count);
      await mouse('mouseReleased', point, count);
    }
    await sleep(300);
  };
  if (offline) {
    await ai.waitFor("document.querySelector('.ai-input')?.disabled === false", '无 Key 可搜索');
    const checkPlacement = async name => {
      const cap = await cat.evaluate(`(() => {
        const r = document.querySelector('.crn-cap').getBoundingClientRect();
        return {x:screenX+r.x, y:screenY+r.y, w:r.width, h:r.height};
      })()`);
      const panel = await ai.evaluate('({x:screenX, y:screenY, w:innerWidth, h:innerHeight})');
      const gapX = Math.max(0, cap.x - panel.x - panel.w, panel.x - cap.x - cap.w);
      const gapY = Math.max(0, cap.y - panel.y - panel.h, panel.y - cap.y - cap.h);
      const gap = Math.hypot(gapX, gapY);
      check(name, gap >= 15 && gap <= 32, JSON.stringify({cap, panel, gap}));
    };
    check('无模型和 Key 直接可用', !state.config.hasKey && !state.mock);
    await ai.waitFor("!!document.querySelector('.ai-drop-chip')", '猫猫接收文件');
    check('首次从猫猫带入选择且不触发整理', !state.plan && !state.classifying && fs.existsSync(path.join(desktop, seeded[0])) &&
      await ai.evaluate("document.querySelector('.ai-drop-chip').textContent.includes('测试截图')"));
    await ai.evaluate("document.querySelector('button[aria-label=移除]').click()");
    const fits = "Math.abs(document.querySelector('.ai-float').getBoundingClientRect().height - innerHeight) <= 1.5";
    await ai.waitFor("!document.querySelector('.ai-drop-chip') && " + fits, '面板贴合内容');
    await sleep(300);
    const compact = await ai.evaluate('innerHeight');
    check('未设主库时给出对话建库提示和选择入口', await ai.evaluate(
      "document.querySelector('.ai-library-guide')?.innerText.includes('还没有设置主库') && !!document.querySelector('.ai-library-pick')"));
    await checkPlacement('首次显示与内容收缩后工作台紧邻悬浮猫');
    check('面板四边无外部黑色阴影', await ai.evaluate(`(() => {
      const el = document.querySelector('.ai-float');
      const r = el.getBoundingClientRect();
      const shadow = getComputedStyle(el).boxShadow;
      return r.x === 0 && r.y === 0 && r.width === innerWidth && ${fits}
        && (shadow === 'none' || shadow.split(/,(?![^()]*\\))/).every(s => s.includes('inset')));
    })()`));
    const empty = await ai.send('Page.captureScreenshot', {format:'png'});
    fs.writeFileSync(path.join(profile,'ask.png'), Buffer.from(empty.data,'base64'));
    console.log('Preview',path.join(profile,'ask.png'));
    const initialWidth = await ai.evaluate('innerWidth');
    const tall = Math.min(740, await ai.evaluate('screen.availHeight - 40'));
    await dragHandle('.ai-resize-bottom', 0, tall - compact);
    const actual = await ai.evaluate('innerHeight');
    check('空面板可从底边拉高，宽度保持不变', Math.abs(actual - tall) <= 1 &&
      await ai.evaluate(`innerWidth === ${initialWidth} && ${fits} &&
        document.querySelector('.ai-bar').getBoundingClientRect().bottom > innerHeight - 20`), `${compact} → ${actual} / ${tall}`);
    await ai.evaluate("document.querySelector('.ai-input').focus()");
    await ai.send('Input.insertText', { text: '保持手动高度\n'.repeat(5) });
    await sleep(250);
    check('输入多行时保留手动高度',await ai.evaluate(`Math.abs(innerHeight - ${actual}) <= 1 && ${fits}`));
    await ai.evaluate("document.querySelector('.ai-input').select(); document.execCommand('delete')");
    await ai.evaluate("window.cairn.aiClose()");
    await sleep(200);
    await cat.evaluate("window.cairn.openAi()");
    await sleep(300);
    check('清空并重新打开工作台仍保留用户高度',await ai.evaluate(`Math.abs(innerHeight - ${actual}) <= 1 && ${fits}`));
    await checkPlacement('重新打开时按手动高度贴近悬浮猫');
    await dragHandle('.ai-resize-bottom', 0, -100);
    check('底边可向上缩短面板',await ai.evaluate(`Math.abs(innerHeight - ${actual-100}) <= 1 && ${fits}`));
    await resetHeight('.ai-resize-bottom');
    await ai.waitFor(`Math.abs(innerHeight - ${compact}) <= 1 && ${fits}`, '双击底边恢复自动高度');
    await ai.evaluate("document.querySelector('.ai-input').focus()");
    await ai.send('Input.insertText', { text: '多行查询\n'.repeat(6) });
    await ai.waitFor(`innerHeight > ${compact + 30} && ${fits}`, '多行输入自动增高');
    const expanded = await ai.evaluate('innerHeight');
    await ai.evaluate("document.querySelector('.ai-input').select(); document.execCommand('delete')");
    await ai.waitFor(`innerHeight <= ${compact + 1} && ${fits}`, '清空后恢复高度');
    check('多行输入自动增高，清空自动收起',true,`${compact} → ${expanded} → ${await ai.evaluate('innerHeight')}`);
    await ai.send('Input.insertText', { text: '近7天 测试 PDF' });
    await ai.waitFor("!document.querySelector('.ai-send').disabled", '查询已输入');
    await ai.evaluate("document.querySelector('.ai-send').click()");
    await ai.waitFor("document.querySelector('.ai-file-name')?.textContent.includes('测试报价.pdf')", '本地找回');
    check('免 Key 搜索文件名、类型和时间', true);
    check('工具结果文字至少 14px', await ai.evaluate("parseFloat(getComputedStyle(document.querySelector('.ai-tool')).fontSize)>=14"));
    await ai.waitFor("document.querySelector('.ai-file input')?.disabled===false",'搜索结束后允许勾选');
    await ai.waitFor(`innerHeight > ${compact + 30} && ${fits}`, '显示搜索结果自动增高');
    const withResult = await ai.evaluate('innerHeight');
    const taller = Math.min(tall, withResult + 140);
    const before = await ai.evaluate("document.querySelector('.ai-conversation-scroll').clientHeight");
    await dragHandle('.ai-conversation-grip', 0, taller - withResult);
    check('短对话也能拉高，新增空间留给对话区', await ai.evaluate(`Math.abs(innerHeight - ${taller}) <= 1 && ${fits} &&
      document.querySelector('.ai-conversation-scroll').clientHeight >= ${before + taller - withResult - 2}`));
    await resetHeight('.ai-conversation-grip');
    await ai.waitFor(`Math.abs(innerHeight - ${withResult}) <= 1 && ${fits}`, '双击对话下方恢复高度');
    await ai.evaluate("document.querySelector('button[title=隐藏对话]').click()");
    await ai.waitFor(`innerHeight < ${withResult - 20} && ${fits}`, '隐藏对话自动缩短');
    const hidden = await ai.evaluate('innerHeight');
    await ai.evaluate("document.querySelector('button[title=展开对话]').click()");
    await ai.waitFor(`Math.abs(innerHeight - ${withResult}) <= 1 && ${fits}`, '展开对话自动恢复');
    check('隐藏与展开搜索结果时窗口跟随内容',true,`${withResult} → ${hidden} → ${await ai.evaluate('innerHeight')}`);
    await ai.evaluate("document.querySelector('.ai-file input').click()");
    await ai.waitFor("!!document.querySelector('.ai-drop-chip')", '选中搜索结果');
    check('本地找回的结果可选中继续归档', true);
    const source = path.join(desktop, '测试报价.pdf');
    await ai.evaluate('window.cairn.aiApproveLibrary()');
    const staged = await ai.evaluate(`window.cairn.aiClassify([${JSON.stringify(source)}])`);
    check('免 Key 归档预览显式提示格式兜底', staged.ok && staged.plan.warnings.some(w => w.includes('格式')) && fs.existsSync(source));
    await ai.evaluate('window.cairn.aiCancelPlan()');
    const duplicate = await ai.evaluate("window.cairn.aiSend('本地查重')");
    check('免 Key 本地查重', duplicate.local === true);
    await ai.waitFor('window.cairn.aiState().then(s => !s.running)', '查重结束');
    await ai.evaluate("document.querySelector('.ai-drop-chip button')?.click()");
    const demoPaths = ['初稿', '讨论'].map((dir, i) => {
      const folder = path.join(desktop, dir);
      fs.mkdirSync(folder);
      const target = path.join(folder, '春日展会-报价-v' + (i+1) + '.txt');
      fs.writeFileSync(target, '春日展会\n场地费用：' + (i ? '8500' : '6500') + ' 元\n请于 2099年4月5日 下午3点 提交展会方案。');
      return target;
    });
    const subdir = path.dirname(demoPaths[0]);
    await ai.evaluate('window.cairn.aiIndexScan()');
    await ai.evaluate("window.cairn.aiSend('本地搜索：春日展会', [], " + JSON.stringify(subdir) + ")");
    await ai.waitFor('window.cairn.aiState().then(s => !s.running)', '按子目录查找');
    const scoped = await ai.evaluate('window.cairn.aiState().then(s => s.messages.at(-1).files)');
    check('子目录检索限制索引和补充扫描',scoped?.length === 1 && scoped[0].path === demoPaths[0]);
    await ai.evaluate("window.cairn.openSettings()");
    let settingsPage;
    for (let n = 0; n < 30 && !settingsPage; n++) {
      await sleep(150);
      settingsPage = (await pagesNow()).find(page => page.url.includes('surface=settings'));
    }
    const settings = await connect(settingsPage);
    await settings.waitFor("!!document.querySelector('.ai-set-roots li')", '文件库设置');
    check('设置默认显示主库、补充库与单文件授权',await settings.evaluate(
      "['主库','补充库','单独拖入的文件'].every(t => document.body.innerText.includes(t))"));
    await sleep(350);
    const capture = await settings.send('Page.captureScreenshot', {format:'png'});
    fs.writeFileSync(path.join(profile,'libraries.png'),Buffer.from(capture.data,'base64'));
    await settings.evaluate("document.querySelector('[aria-label=关闭设置]').click(); true");
    settings.ws.close();
    const shot = async (name) => {
      await sleep(420);
      const capture = await ai.send('Page.captureScreenshot', {format:'png'});
      fs.writeFileSync(path.join(profile, name + '.png'), Buffer.from(capture.data, 'base64'));
      console.log('Preview', path.join(profile, name + '.png'));
    };
    const click = (selector) => ai.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
    const wait = (selector) => ai.waitFor('!!document.querySelector(' + JSON.stringify(selector) + ')', selector, 30000);
    const ask = async text => {
      await ai.evaluate("document.querySelector('.ai-input').focus()");
      await ai.send('Input.insertText', {text});
      await click('.ai-send');
    };
    await ask('影视取材示例');
    await wait('.fd-shots .fd-diff');
    check('离线取材示例反查两个时间点', await ai.evaluate("document.querySelector('.fd-shots').innerText.includes('10:02:14:00') && document.querySelector('.fd-shots').innerText.includes('09:11:30:10')"));
    await shot('film');
    await click('.fd-close');
    const edl=path.join(desktop,'harbor.edl');
    fs.copyFileSync(path.join(appRoot,'examples','film','harbor.edl'),edl);
    const video=path.join(desktop,'Harbor Aerial.mov');
    fs.writeFileSync(video,'fixture');
    await cat.evaluate('window.cairn.openAi('+JSON.stringify([edl,video])+')');
    await ai.waitFor("document.querySelectorAll('.ai-drop-chip').length===2",'选择剪辑表与候选');
    await ask('帮我找第42秒的原片');
    await wait('.fd-shots .fd-diff');
    check('取材单定位候选且未将同名认定为原片',await ai.evaluate("document.querySelector('.fd-shots').innerText.includes('仅名称相符') && document.querySelector('.fd-shots textarea').value.includes('10:02:14:00')"));
    await click('.fd-close');
    // 创建资料库可能改变授权目录并清空先前会话，在新权限下重新搜索。
    await ask('本地搜索：测试报价 PDF');
    await wait('.ai-file-name');
    await ai.waitFor("!document.querySelector('.ai-input').disabled",'查找完成');
    await click('.fd-launch');
    check('快捷操作保留输入框和搜索结果', await ai.evaluate("!!document.querySelector('.ai-file-name') && document.querySelector('.ai-input').offsetWidth>0"));
    await ask('春日展会');
    await wait('.fd-file');
    await shot('project');
    check('跨目录找回两份项目文件', await ai.evaluate("document.querySelectorAll('.fd-file').length === 2"));
    await click('.fd-save');
    await ai.waitFor("document.querySelector('.fd-hint')?.textContent.includes('已保存')", '保存项目');
    const projects = await ai.evaluate("window.cairn.aiWorkspace('list')");
    check('保存项目时原件保持原位', projects.value[0].count === 2 && demoPaths.every(p => fs.existsSync(p)));
    await click('.fd details > summary');
    await ai.evaluate("document.querySelector('.fd-transfer [aria-label=资料角色]').focus()");
    await ai.send('Input.insertText',{text:'报价原件'});
    await ai.evaluate("[...document.querySelectorAll('.fd-transfer button')].find(b=>b.textContent.includes('保存到集合')).click()");
    await ai.waitFor("window.cairn.aiWorkspace('open',{id:"+JSON.stringify(projects.value[0].id)+"}).then(s=>s.value?.files[0].metadata?.role==='报价原件')",'保存角色');
    check('项目角色标签已持久化',true);
    await click('.fd-edit');
    await click('.fd-file input');
    check('只选部分项目文件不影响关联数量', await ai.evaluate("document.querySelector('.fd-label').innerText.includes('选用 1 份') && document.querySelectorAll('.fd-file').length === 2"));
    await click('.fd-file input');
    await ai.evaluate("[...document.querySelectorAll('.fd-foot button')].find(b=>b.textContent.includes('对比版本')).click()");
    await wait('.fd-diff');
    const diff = await ai.evaluate("document.querySelector('.fd-comparison').innerText");
    check('两版金额变化有原文对照', diff.includes('8500') && diff.includes('6500'), diff.slice(0,85));
    await shot('compare');
    check('差异优先，上一张集合卡保留，无需选左右版本',await ai.evaluate("document.querySelectorAll('.ai-thread .fd').length===2 && !document.querySelector('.fd-comparison select') && !!document.querySelector('.ai-input').offsetWidth"));
    await click('.fd-next');
    await wait('.fd-task');
    check('先显示待办再按需编辑',await ai.evaluate("!!document.querySelector('.fd-task-view') && !document.querySelector('.fd-task input[type=time]')"));
    await click('.fd-task-view');
    const time = await ai.evaluate("document.querySelector('.fd-task input[type=time]').value");
    check('中文通知识别下午三点', time === '15:00', time);
    await click('.ai-conversation-head > button');
    await click('.ai-conversation-head > button');
    await click('.fd-expand');
    await click('.fd:last-child .fd-expand');
    check('折叠和查看早先结果后草稿仍可编辑',await ai.evaluate("document.querySelector('.fd-task input[type=time]').value==='15:00'"));
    await shot('actions');
    await click('.fd-commit');
    await wait('.fd-done');
    const linked = await ai.evaluate("window.cairn.load().then(s=>[s.widgets.find(w=>w.type==='note').data.fileTasks?.[0],s.widgets.find(w=>w.type==='calendar').data.events?.['2099-04-05']?.[0]])");
    check('便签与日程关联同一份原件', linked[0]?.sourceId && linked[0].sourceId === linked[1]?.sourceId);
    const noteId = await ai.evaluate("window.cairn.load().then(s=>s.widgets.find(w=>w.type==='note').id)");
    let notePage;
    for (let i=0;i<15 && !notePage;i++) {
      await sleep(200);
      notePage=(await pagesNow()).find((page)=>new URL(page.url).searchParams.get('id')===noteId || page.url.includes('surface=overlay'));
    }
    if (!notePage) throw new Error('未找到便签窗口');
    const note=await connect(notePage);
    await note.waitFor("!!document.querySelector('.wg-file-tasks .wg-task-source')",'原件入口');
    check('便签里显示原文件入口',await note.evaluate("document.querySelector('.wg-file-tasks .wg-task-source').title.includes('.txt')"));
    await note.evaluate("document.querySelector('.wg-file-tasks .wg-note-rem-check').click()");
    await ai.waitFor("window.cairn.load().then(s=>s.widgets.find(w=>w.type==='note').data.fileTasks[0].done)",'便签标记完成');
    check('勾选便签后日程保留',await ai.evaluate("window.cairn.load().then(s=>!!s.widgets.find(w=>w.type==='calendar').data.events['2099-04-05'][0].sourceId)"));
    note.ws.close();
    await ask('提取待办：请于2099年4月6日16:00提交报价');
    await wait('.fd:last-child .fd-task-view');
    check('在对话中继续处理新通知，旧卡仍保留',await ai.evaluate("document.querySelectorAll('.fd').length===4 && !!document.querySelector('.fd-done')"));
    await click('.fd:last-child .fd-close');
    await click('.fd-expand');
    await ask('帮我对比一下这两个版本');
    await wait('.fd:last-child .fd-diff');
    await ask('从对照版提取待办');
    await wait('.fd:last-child .fd-task-view');
    check('追问自动沿用当前结果，不重复选文件',await ai.evaluate("document.querySelector('.fd:last-child .fd-task-view').innerText.includes('v2.txt')"));
    await click('.fd-launch');
    await wait('.fd-saved button');
    await click('.fd-saved button');
    await wait('.fd:last-child .fd-file');
    check('重新打开集合仍在原对话且输入框可见', await ai.evaluate("document.querySelectorAll('.fd:last-child .fd-file').length===2 && document.querySelector('.ai-input').getBoundingClientRect().bottom<=innerHeight"));
    await click('.ai-sidebar-toggle');
    await click('.ai-sidebar-actions button');
    await ai.waitFor("!document.querySelector('.fd')",'切换新会话后清空临时卡片');
    check('新会话不携带文件卡片',true);
    await sleep(200);
    await cat.evaluate('window.cairn.openAi('+JSON.stringify(demoPaths)+')');
    await ai.waitFor("document.querySelectorAll('.ai-drop-chip').length===2",'离线交接选择');
    await ai.evaluate("[...document.querySelectorAll('.fd-launch')].find(b=>b.textContent.includes('交接核对')).click()");
    await ai.waitFor("document.querySelector('.fd-review')?.innerText.includes('1 处文字变化')",'离线交接对比');
    check('交接核对可以免 Key 手动运行', true);
    const png = await ai.evaluate(`(() => {
      const canvas = document.createElement('canvas'); canvas.width=1050; canvas.height=160;
      const c=canvas.getContext('2d'); c.fillStyle='white'; c.fillRect(0,0,1050,160);
      c.fillStyle='black'; c.font='40px Arial'; c.fillText('Please submit report 2099-04-05 15:00',40,95);
      return canvas.toDataURL().split(',')[1];
    })()`);
    const screenFile = path.join(desktop, '通知.png');
    fs.writeFileSync(screenFile, Buffer.from(png, 'base64'));
    const ocr = await ai.evaluate(`window.cairn.aiWorkspace('actions',{paths:[${JSON.stringify(screenFile)}]})`);
    console.log('OCR', JSON.stringify(ocr.value || ocr.error).slice(0,500));
    if (ocr.value?.rows.length) check('截图 OCR 生成可核对任务及日期', /submit/i.test(ocr.value.rows[0].evidence) && ocr.value.rows[0].date === '2099-04-05' && ocr.value.rows[0].time === '15:00');
    else check('没有 OCR 引擎时给出明确提示', Boolean(ocr.value?.notices.length));
    ai.ws.close();
    cat.ws.close();
    return steps.every(step => step.ok) ? 0 : 1;
  }
  check('面板拿到配置且处于演示模式', Boolean(state?.config && state.mock), `model=${state?.config?.model}`);

  const metrics = await ai.evaluate('({ w: innerWidth, h: innerHeight })');
  check('打开的是紧凑悬浮框', metrics.w <= 700 && metrics.h <= 620, `${metrics.w}x${metrics.h}`);

  const pulse = await ai.evaluate('window.cairn.aiPulse()');
  check('已授权库概览可用(不调用模型)', Boolean(pulse && pulse.files >= 3), pulse?.text);
  const blockedEDL=await ai.evaluate("window.cairn.aiSend('查 00:42 的原片',['private.edl'])");
  check('EDL 路径不会经附件问答进入模型', !blockedEDL.ok && blockedEDL.error.includes('影视取材'));

  const demo = path.join(appRoot,'examples','research-handover');
  const batch=path.join(desktop,'交接样本');
  fs.mkdirSync(batch);
  const reviewPaths = fs.readdirSync(demo,{recursive:true}).filter(x=>/\.(txt|csv)$/.test(x)).map(x=>{
    const target = path.join(batch,path.basename(x));
    fs.copyFileSync(path.join(demo,x),target);
    return target;
  });
  await cat.evaluate('window.cairn.openAi('+JSON.stringify(reviewPaths)+')');
  await ai.waitFor("document.querySelectorAll('.ai-drop-chip').length===5",'交接材料已选');
  await ai.evaluate("document.querySelector('.ai-input').focus()");
  await ai.send('Input.insertText',{text:'帮我检查交接资料，看看缺件和版本变化'});
  await ai.evaluate("document.querySelector('.ai-send').click()");
  await ai.waitFor("document.querySelector('.fd-review')?.innerText.includes('curve-3b.svg')",'交接核对报告');
  const review = await ai.evaluate("document.querySelector('.fd-review').innerText");
  check('一次指令核对引用和两处版本差异',review.includes('1 项待核实') && review.includes('2 处文字变化'),review.slice(0,120));
  const reviewHistory = await ai.evaluate('window.cairn.aiState().then(s=>JSON.stringify(s.messages))');
  check('Agent 执行核对，会话不留本次附件路径和正文',reviewHistory.includes('review_handoff') && !reviewHistory.includes('图表出处') && !reviewHistory.includes('curve-3b.svg'));
  await ai.waitFor("!document.querySelector('.ai-send-bubble')?.innerText.includes('咻')", '发送动画结束');
  await sleep(350);
  const reviewShot = await ai.send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(path.join(profile,'handoff.png'),Buffer.from(reviewShot.data,'base64'));
  console.log('Preview',path.join(profile,'handoff.png'));
  const reportHeight = await ai.evaluate('innerHeight');
  const conversationSize = () => ai.evaluate("document.querySelector('.ai-conversation-scroll').clientHeight");
  const original = await conversationSize();
  await dragHandle('.ai-conversation-grip', 0, -80);
  const reduced = await conversationSize();
  await dragHandle('.ai-conversation-grip', 0, 100);
  const restoredHeight = await conversationSize();
  check('对话区可以拖拽缩短再调高', reduced < original && restoredHeight > reduced, `${original} → ${reduced} → ${restoredHeight}`);
  await resetHeight('.ai-conversation-grip');
  const reportWidth = await ai.evaluate('innerWidth');
  await dragHandle('.ai-resize-handle', -60, -1);
  check('仅调整宽度不会限制自动高度', await ai.evaluate(`innerWidth < ${reportWidth} &&
    !document.querySelector('.ai-float').style.height`));
  await dragHandle('.ai-resize-handle', 60, 0);
  await dragHandle('.ai-resize-handle', -60, -70);
  await ai.waitFor(`innerHeight < ${reportHeight-40}`, '拖动右下角缩短面板');
  const resized = await ai.evaluate('innerHeight');
  const narrowed = await ai.evaluate('innerWidth');
  await dragHandle('.ai-resize-handle', 60, 70);
  check('面板可以拖拽宽高', narrowed < reportWidth && await ai.evaluate(`innerWidth > ${narrowed} && innerHeight > ${resized}`));
  await dragHandle('.ai-resize-handle', 0, -70);
  check('长报告在对话区滚动，输入框保持可见', await ai.evaluate(`(() => {
    const scroll = document.querySelector('.ai-conversation-scroll');
    return scroll.scrollHeight > scroll.clientHeight && scroll.clientHeight > 0 &&
      document.querySelector('.ai-input').getBoundingClientRect().bottom <= innerHeight;
  })()`));
  await ai.evaluate("document.querySelector('button[title=隐藏对话]').click()");
  await ai.waitFor(`innerHeight < ${resized-20}`, '拖动后仍能自动收起');
  await ai.evaluate("document.querySelector('button[title=展开对话]').click()");
  await ai.waitFor(`Math.abs(innerHeight - ${resized}) <= 1`, '展开时保留手动高度');
  await resetHeight('.ai-resize-handle');
  await ai.waitFor(`Math.abs(innerHeight - ${reportHeight}) <= 1`, '双击恢复自动高度');
  check('手动缩放后仍能自动收起，双击恢复默认高度',true,`${reportHeight} → ${resized} → ${await ai.evaluate('innerHeight')}`);
  const extra = path.join(batch,'curve-3b.svg');
  fs.writeFileSync(extra,'<svg xmlns="http://www.w3.org/2000/svg"/>');
  await cat.evaluate('window.cairn.openAi(['+JSON.stringify(extra)+'])');
  await ai.waitFor("document.querySelector('.fd-review .primary')?.innerText.includes('加入所选 1 份')",'补充附件入口');
  await ai.evaluate("document.querySelector('.fd-review .primary').click()");
  await ai.waitFor("document.querySelector('.fd-review')?.innerText.includes('0 项待核实')",'补充核对完成');
  check('补交无需重选原来的五份文件',reviewPaths.every(f=>fs.existsSync(f)));
  await ai.evaluate("document.querySelector('.fd-review .fd-foot button').click()");
  await ai.waitFor("!!document.querySelector('.fd-transfer .primary')",'清单入口');
  await ai.evaluate("document.querySelector('.fd-transfer .primary').click()");
  await ai.waitFor("document.querySelector('.fd-preview')?.innerText.includes('curve-3b.svg')",'指纹预览');
  check('预览仅包含快照和相对文件名',await ai.evaluate("!document.querySelector('.fd-preview').innerText.includes('mc-e2e-')"));
  const manifestFile=path.join(profile,'receipt.json');
  const snapshot=await ai.evaluate("window.cairn.aiWorkspace('manifest',{paths:"+JSON.stringify(reviewPaths)+"})");
  fs.writeFileSync(manifestFile,JSON.stringify(snapshot.value));
  const doc=await ai.send('DOM.getDocument',{});
  const field=await ai.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'.fd-transfer input[type=file]'});
  await ai.send('DOM.setFileInputFiles',{nodeId:field.nodeId,files:[manifestFile]});
  await ai.waitFor("document.querySelector('.fd-verification')?.innerText.includes('5/5')",'接收复核');
  check('接收端辨别额外附件',await ai.evaluate("document.querySelector('.fd-verification').innerText.includes('清单外')"));
  await ai.evaluate('window.cairn.aiClear()');
  const contracts=['v1','v2'].map(tag=>{
    const f=path.join(batch,'待办-'+tag+'.txt');
    fs.writeFileSync(f,'请提交'+tag+'版本资料');
    return f;
  });
  await cat.evaluate('window.cairn.openAi('+JSON.stringify(contracts)+')');
  await ai.waitFor("document.querySelectorAll('.ai-drop-chip').length===2",'两份待办材料');
  await ai.evaluate("document.querySelector('.ai-input').focus()");
  await ai.send('Input.insertText',{text:'对比两个版本，再提取待办'});
  await ai.evaluate("document.querySelector('.ai-send').click()");
  await ai.waitFor("document.querySelector('.fd-review .fd-task-view')?.innerText.includes('v2')",'连续任务');
  check('一次指令完成对比和待办草稿',await ai.evaluate("!!document.querySelector('.fd-review .fd-columns') && !!document.querySelector('.fd-commit')"));
  await ai.evaluate('window.cairn.aiClear()');
  await ai.evaluate("window.cairn.aiSend('读一下剪贴板')");
  try {
    await ai.waitFor("window.cairn.aiState().then(s => s.messages.some(m => m.role === 'tool' && m.name === 'add_note' && m.ok !== false))", '剪贴板写便签');
  } catch (error) {
    const snapshot = await ai.evaluate('window.cairn.aiState()');
    console.log('DEBUG_STATE', JSON.stringify(snapshot?.messages || []).slice(0, 2500));
    throw error;
  }
  const noteText = await ai.evaluate("window.cairn.load().then(s => s.widgets.filter(w => w.type === 'note').map(w => w.data?.text || '').join('\\n'))");
  check('剪贴板工具能读到内容并写进便签', String(noteText).includes('MIMICAT-CLIP-TEST'), String(noteText).slice(0, 40));
  await ai.evaluate('window.cairn.aiClear()');

  await ai.evaluate("window.cairn.aiSend('把下面这段文字整理进桌面便签,按待办、提醒、其他分区:\\n明天给客户A回电话，周五前把合同发出去，报价单在桌面。')");
  await ai.waitFor("window.cairn.aiState().then(s => s.messages.some(m => m.role === 'tool' && m.name === 'add_structured_note' && m.ok !== false))", '文字上传至便签');
  const structuredNote = await ai.evaluate("window.cairn.load().then(s => s.widgets.filter(w => w.type === 'note').map(w => w.data?.text || '').join('\\n'))");
  check('便签按待办/提醒/其他分区', ['待办', '提醒', '其他'].every((part) => String(structuredNote).includes(part)), String(structuredNote).slice(0, 120));
  await ai.evaluate('window.cairn.aiClear()');

  await ai.evaluate("window.cairn.aiSend('帮我找找下载里的重复文件,先告诉我能省多少空间。')");
  await ai.waitFor("window.cairn.aiState().then(s => s.messages.some(m => m.role === 'tool' && m.name === 'find_duplicates' && m.ok !== false))", '查重工具');
  check('查重快捷功能真的调用 find_duplicates', true);
  await ai.evaluate('window.cairn.aiClear()');

  await ai.evaluate("window.cairn.aiSend('看看下载文件夹里都是什么,哪些能清。')");
  await ai.waitFor("window.cairn.aiState().then(s => s.messages.some(m => m.role === 'tool' && m.name === 'folder_overview' && m.ok !== false))", '下载盘点');
  check('下载清理快捷功能真的扫描目录', true);
  await ai.waitFor('window.cairn.aiState().then(s => !s.running)', '下载盘点结束');
  const priorPlan = await ai.evaluate('window.cairn.aiState().then(s => s.plan?.id)');
  await ai.evaluate('window.cairn.aiCancelPlan()');
  await ai.evaluate('window.cairn.aiClear()');
  await ai.waitFor("!document.querySelector('.ai-plan') && !document.querySelector('.ai-q')", '上次盘点卡片已退出');

  await ai.evaluate("window.cairn.aiSend('帮我找报价')");
  await ai.waitFor("window.cairn.aiState().then(s => s.messages.some(m => m.role === 'tool' && m.name === 'search_files' && m.ok !== false))", '找文件工具');
  check('找文件快捷功能真的调用 search_files', true);
  await ai.evaluate('window.cairn.aiClear()');

  const beforeLayout = await ai.evaluate("window.cairn.load().then(s => s.widgets.map(w => ({ id: w.id, type: w.type, x: w.x, y: w.y })))");
  await ai.evaluate("window.cairn.aiSend('把便签和日历摆到屏幕右边')");
  await ai.waitFor("window.cairn.aiState().then(s => s.messages.some(m => m.role === 'tool' && m.name === 'arrange_widgets' && m.ok !== false))", '组件排列');
  const afterLayout = await ai.evaluate("window.cairn.load().then(s => s.widgets.map(w => ({ id: w.id, type: w.type, x: w.x, y: w.y })))");
  const movedWidgets = afterLayout.filter((widget) => ['note', 'calendar'].includes(widget.type))
    .filter((widget) => {
      const before = beforeLayout.find((entry) => entry.id === widget.id);
      return before && (before.x !== widget.x || before.y !== widget.y);
    });
  check('AI 能移动桌面组件(屏幕管理)', movedWidgets.length >= 2, movedWidgets.map((widget) => `${widget.type}@${widget.x}`).join(' '));
  await ai.evaluate('window.cairn.aiClear()');

  const cfg = await ai.evaluate("window.cairn.aiSetConfig({ model: 'mimicat-test' })");
  check('设置写入生效,且配置里没有 API Key 明文',
    Boolean(cfg?.ok && cfg.config?.model === 'mimicat-test' && !JSON.stringify(cfg.config).includes('apiKey')));
  await ai.evaluate("window.cairn.aiSetConfig({ model: 'deepseek-flash' })");

  const testResult = await ai.evaluate('window.cairn.aiTest()');
  check('测试连接在演示模式下可用', Boolean(testResult?.ok), testResult?.message);

  await ai.evaluate(`window.cairn.aiSend('帮我整理一下桌面,先给我方案')`);
  await ai.waitFor("window.cairn.aiState().then(s => !!s.plan && !s.running && !!document.querySelector('.ai-plan'))", '桌面整理方案已就绪');
  const oldSelection = JSON.stringify({ id: priorPlan || 'expired', indices: [0] });
  const stalePlan = await ai.evaluate('window.cairn.aiApplyPlan(' + oldSelection + ')');
  check('过期方案不能代替当前方案执行', !stalePlan.ok && stalePlan.error.includes('重新确认'));
  const planText = await ai.evaluate("document.querySelector('.ai-plan')?.innerText || ''");
  check('生成了带分组的方案', /图片|文档/.test(planText) && /确认执行/.test(planText), planText.split('\n')[0]);

  const before = seeded.map((name) => fs.existsSync(path.join(desktop, name)));
  check('方案确认前文件没动', before.every(Boolean));

  await ai.evaluate("document.querySelector('.ai-plan .ai-btn.primary')?.click()");
  await ai.waitFor("!!document.querySelector('.ai-result')", '执行结果');
  const moved = fs.existsSync(path.join(desktop, '图片', '测试截图.png'));
  const docMoved = fs.existsSync(path.join(desktop, '文档', '测试报价.pdf'));
  check('确认后文件被真实移动', moved && docMoved);

  const previousId = await ai.evaluate('window.cairn.aiState().then(s => s.undo.id)');
  const undoResult = await ai.evaluate(`window.cairn.aiUndo(${JSON.stringify(previousId)})`);
  check('撤销接口返回成功', Boolean(undoResult?.ok), JSON.stringify(undoResult?.result?.failures || []));
  const restored = seeded.every((name) => fs.existsSync(path.join(desktop, name)));
  check('撤销后文件回到原位', restored);

  const library = path.join(profile, 'documents', 'MIMICAT 资料库');
  const classifyNames = ['客户Z-合同.docx', '客户Z-报价.docx', '客户Z-报价2.docx', '微信截图-归档.png', 'Setup-Test.exe', '产品说明.md'];
  for (const name of classifyNames) fs.writeFileSync(path.join(desktop, name), `demo ${name}`, 'utf8');
  fs.writeFileSync(path.join(desktop, '产品说明.md'), '# 客户A\n\n2026 年报价 128000 元\n', 'utf8');
  const classifyPaths = classifyNames.map((name) => path.join(desktop, name));
  const needPermission = await ai.evaluate(`window.cairn.aiClassify(${JSON.stringify(classifyPaths)})`);
  check('首次归档会申请创建资料库', needPermission?.needsPermission === true, needPermission?.library);

  await ai.evaluate('window.cairn.aiApproveLibrary()');
  await ai.evaluate('window.cairn.aiSetConfig({shareContent:true})');
  const classified = await ai.evaluate(`window.cairn.aiClassify(${JSON.stringify(classifyPaths)})`);
  check('预览归档未移动文件', classified.ok && classified.count === 6 && classifyPaths.every((file) => fs.existsSync(file)));
  await ai.waitFor("document.querySelectorAll('.ai-target').length > 0", '归档目录可编辑');
  await sleep(350);
  const preview = await ai.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(profile, 'preview.png'), Buffer.from(preview.data, 'base64'));
  console.log('Preview', path.join(profile, 'preview.png'));
  await ai.evaluate("document.querySelector('.ai-plan .ai-btn.primary').click()");
  await ai.waitFor('window.cairn.aiState().then(s => !!s.undo && !s.plan)', '归档确认');
  const stale = await ai.evaluate(`window.cairn.aiUndo(${JSON.stringify(previousId)})`);
  check('旧批次不能撤销当前批次', !stale.ok);

  const placed = [
    path.join(library, '资料', '图片', '截图', '微信截图-归档.png'),
    path.join(library, '软件', '安装包', 'Setup-Test.exe'),
    path.join(library, '合同', '客户Z-合同.docx'),
    path.join(library, '项目', '客户Z', '客户Z-报价.docx'),
    path.join(library, '项目', '客户Z', '客户Z-报价2.docx'),
    path.join(library, '项目', '客户A', '产品说明.md'),
  ];
  check('规则/格式目标都落对', placed.every((target) => fs.existsSync(target)));

  const rules = await ai.evaluate('window.cairn.aiRules()');
  check('不再自动学习规则', Boolean(rules?.count === 0), `${rules?.count} 条`);
  const indexInfo = await ai.evaluate('window.cairn.aiIndex()');
  check('归档后索引包含新文件', Boolean(indexInfo?.size >= 5), `${indexInfo?.size} 个`);
  check('归档后索引带正文片段', Boolean(indexInfo?.contentCount >= 1), `${indexInfo?.contentCount} 条`);
  const tree = await ai.evaluate('window.cairn.aiLibraryTree()');
  check('设置里能读到资料库结构', Boolean(tree?.exists && tree.folders.some((folder) => folder.name === '项目')), JSON.stringify(tree?.folders?.map((folder) => folder.name)));

  await ai.evaluate("window.cairn.aiSend('整理记录：产品说明')");
  await ai.waitFor('window.cairn.aiState().then(s => !s.running)', '查询归档记录');
  const located = await ai.evaluate("window.cairn.aiState().then(s => s.messages.at(-1).files)");
  check('整理记录可按原名找回实际去向', located?.length === 1 && located[0].path.endsWith(path.join('项目', '客户A', '产品说明.md')));
  const undoClassify = await ai.evaluate('window.cairn.aiState().then(s => window.cairn.aiUndo(s.undo.id))');
  check('归档可以整批撤销', Boolean(undoClassify?.ok), JSON.stringify(undoClassify?.result?.failures || []));
  check('撤销后分类文件回到桌面', classifyNames.every((name) => fs.existsSync(path.join(desktop, name))));
  await ai.evaluate("window.cairn.aiSetConfig({ classifyMode: 'hybrid' })");

  const local = await ai.evaluate("window.cairn.aiSend('本地搜索：128000')");
  await ai.waitFor('window.cairn.aiState().then(s => !s.running)', '本地搜索');
  const hits = await ai.evaluate("window.cairn.aiState().then(s => s.messages.at(-1).files)");
  check('本地搜索命中原文件和正文', local.local && hits?.some(f => f.name === '产品说明.md' && f.snippet?.includes('128000')));
  const newChat = await ai.evaluate('window.cairn.aiClear()');
  const sessions = await ai.evaluate('window.cairn.aiSessions()');
  check('新建对话会归档上一段', Boolean(newChat?.ok) && Array.isArray(sessions) && sessions.length >= 1, `${sessions?.length || 0} 段`);
  if (sessions?.length) {
    const loaded = await ai.evaluate(`window.cairn.aiSessionLoad(${JSON.stringify(sessions[0].id)})`);
    check('历史对话能重新打开', Boolean(loaded?.ok && loaded.snapshot?.messages?.length), loaded?.error || '');
  }

  const toolsText = await ai.evaluate("document.querySelector('.ai-compose-tools')?.innerText || ''");
  check('输入框内不再放会话和新对话按钮', !toolsText.includes('会话') && !toolsText.includes('新对话'), toolsText);
  const composerModel = await ai.evaluate("document.querySelector('.ai-model-btn')?.innerText || ''");
  check('模型信息在输入框内', composerModel.includes('deepseek-flash'), composerModel);
  const sendInfo = await ai.evaluate("({ cat: !!document.querySelector('.ai-send-cat'), bubble: document.querySelector('.ai-send-bubble')?.innerText || '' })");
  check('发送按钮是猫猫并有气泡提示', sendInfo.cat && Boolean(sendInfo.bubble), JSON.stringify(sendInfo));
  check('猫猫气泡包含发送和收起提示', sendInfo.bubble.includes('点我发送信息') && sendInfo.bubble.includes('Enter 发送') && sendInfo.bubble.includes('Esc 收起'), sendInfo.bubble);
  const closeBox = await ai.evaluate(`(() => {
    const el = document.querySelector('.ai-window-close');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { top: rect.top, right: innerWidth - rect.right };
  })()`);
  check('关闭按钮在右上角', Boolean(closeBox && closeBox.top < 40 && closeBox.right < 40), JSON.stringify(closeBox));
  const titleToggle = await ai.evaluate("!!document.querySelector('.ai-conversation-head .ai-sidebar-toggle')");
  check('会话开关在对话标题左侧', titleToggle);
  await ai.evaluate("document.querySelector('.ai-sidebar-toggle')?.click()");
  await sleep(300);
  const sidebarVisible = await ai.evaluate("!!document.querySelector('.ai-layout.sidebar-open .ai-sidebar')");
  check('左侧会话边栏展示会话历史', sidebarVisible);
  await ai.evaluate("[...document.querySelectorAll('.ai-chip')].find((chip) => chip.textContent.includes('整理主库'))?.click()");
  const prefilled = await ai.evaluate("document.querySelector('.ai-input')?.value || ''");
  check('快捷功能只填指令不直接发送', prefilled.includes('整理主库'), prefilled);
  await sleep(120);
  await ai.evaluate("document.querySelector('.ai-send')?.click()");
  await sleep(160);
  const burstText = await ai.evaluate("document.querySelector('.ai-send-bubble')?.innerText || ''");
  check('点击猫猫发送显示咻~', burstText.includes('咻~'), burstText);

  if (await ai.evaluate("!!document.querySelector('.ai-conversation')")) {
    const beforeHide = await ai.evaluate('innerHeight');
    await ai.evaluate("document.querySelector('.ai-conversation-head > button')?.click()");
    await sleep(350);
    const hidden = await ai.evaluate("document.querySelector('.ai-conversation')?.classList.contains('hidden')");
    const afterHide = await ai.evaluate('innerHeight');
    check('对话区可以折叠节省空间', hidden && afterHide < beforeHide, `${beforeHide}→${afterHide}`);
    await ai.evaluate("document.querySelector('.ai-conversation-head > button')?.click()");
    await sleep(250);
  }

  await ai.evaluate('window.cairn.aiCancelPlan()');
  await ai.evaluate('window.cairn.aiClear()');
  const denied = await ai.evaluate(`window.cairn.aiSend('请查看', [${JSON.stringify(path.join(profile, 'preview.png'))}])`);
  check('未授权的拖入附件不会进入模型会话', !denied.ok);
  const dragFile = classifyPaths[0];
  const data = { items: [], files: [dragFile], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await ai.send('Input.dispatchDragEvent', { type, data, x: 180, y: 86 });
  }
  await ai.waitFor("!!document.querySelector('.ai-drop-chip')", '拖入后保留附件');
  const dropped = await ai.evaluate('window.cairn.aiState()');
  check('普通拖放只选中，无归档、无方案', !dropped.plan && !dropped.classifying && fs.existsSync(dragFile));
  await ai.evaluate("document.querySelector('.ai-drop-actions button').click()");
  await ai.waitFor("!!document.querySelector('.ai-target')", '显式预览');
  await ai.evaluate(`(() => {
    const target = document.querySelector('.ai-target');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(target, '手动改目录');
    target.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await sleep(180);
  await ai.evaluate("document.querySelector('.ai-plan .ai-btn.primary').click()");
  await ai.waitFor('window.cairn.aiState().then(s => !!s.undo && !s.plan)', '修改后执行');
  check('用户修改后的归档目录生效', fs.existsSync(path.join(library, '手动改目录', path.basename(dragFile))));
  await ai.evaluate('window.cairn.aiState().then(s => window.cairn.aiUndo(s.undo.id))');
  await ai.evaluate('window.cairn.aiSetConfig({shareContent:false, readContent:false})');
  await ai.evaluate("window.cairn.aiSend('本地搜索：128000')");
  await ai.waitFor('window.cairn.aiState().then(s => !s.running)', '关闭正文后查找');
  const storedSessions = JSON.parse(fs.readFileSync(path.join(profile, 'ai-sessions.json'), 'utf8'));
  check('旧权限下模型上下文不再复用', storedSessions.every(session => session.messages.length === 0));
  const disabled = await ai.evaluate('window.cairn.aiState()');
  check('关闭正文后旧片段不可检索', !disabled.messages.at(-1)?.files?.length && disabled.index.contentCount === 0);
  await ai.evaluate('window.cairn.aiSetConfig({roots:[]})');
  const revoked = await ai.evaluate('window.cairn.aiState()');
  check('移除最后的目录不会恢复默认授权', !revoked.roots.length && !revoked.index.size && !(await ai.evaluate('window.cairn.aiPulse()')));
  const legacy = await ai.evaluate("window.cairn.boxFiles('demo-box')");
  check('工作台不能调用旧收纳格文件接口',legacy?.ok === false);
  const external = path.join(profile, '独立授权-报价.txt');
  const sibling = path.join(profile, '独立授权-隐私.txt');
  fs.writeFileSync(external, '文档');
  fs.writeFileSync(sibling, '未授权');
  await ai.evaluate('window.cairn.aiSetConfig(' + JSON.stringify({roots:[profile],libraryRoot:profile}) + ')');
  check('设置接口不能增加授权', await ai.evaluate('window.cairn.aiState().then(s => !s.roots.length && !s.libraryReady)'));
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await ai.send('Input.dispatchDragEvent', { type, data:{items:[], files:[external], dragOperationsMask:1}, x:160, y:80 });
  }
  await ai.waitFor("window.cairn.aiState().then(s => s.config.managedCount === 1 && !!document.querySelector('.ai-drop-chip'))", '拖入库外文件');
  await ai.evaluate("document.querySelector('.ai-drop-actions button:last-child').click()");
  await ai.evaluate("window.cairn.aiIndexScan()");
  await ai.evaluate("window.cairn.aiSend('本地搜索：独立授权')");
  await ai.waitFor('window.cairn.aiState().then(s => !s.running)', '单文件查询');
  const single = await ai.evaluate('window.cairn.aiState()');
  check('库外文件可独立搜索，同级文件未收录', !single.roots.length && single.index.size === 1 &&
    single.messages.at(-1)?.files?.[0]?.path === external && fs.existsSync(sibling));
  await ai.evaluate("window.cairn.aiSetConfig({clearFiles:true})");
  check('清除单文件授权后清空索引且保留原件', await ai.evaluate('window.cairn.aiState().then(s=>!s.index.size)') && fs.existsSync(external));
  const blank = await ai.evaluate("window.cairn.aiDeleteSessions()");
  check('清空记录后磁盘和侧栏均无历史',blank.ok && JSON.parse(fs.readFileSync(path.join(profile,'ai-sessions.json'),'utf8')).length===0 &&
    (await ai.evaluate('window.cairn.aiSessions()')).length===0);
  const fake = 'fixture-' + Date.now();
  const protectedConfig = await ai.evaluate("window.cairn.aiSetConfig(" + JSON.stringify({apiKey:fake}) + ")");
  const disk = fs.readFileSync(path.join(profile,'ai-config.json'),'utf8');
  check('测试密钥不会明文写入配置', protectedConfig.ok && protectedConfig.config.hasKey && !disk.includes(fake) &&
    !JSON.stringify(protectedConfig).includes(fake) && (process.platform!=='win32' || !!JSON.parse(disk).encryptedKey),protectedConfig.config?.keyStatus);
  const switched = await ai.evaluate("window.cairn.aiSetConfig({provider:'custom',baseUrl:'https://example.org/v1'})");
  check('换接口清除旧密钥及正文分享',switched.ok && !switched.config.hasKey && !switched.config.shareContent &&
    !JSON.parse(fs.readFileSync(path.join(profile,'ai-config.json'),'utf8')).encryptedKey);
  const failed = steps.filter((step) => !step.ok);
  console.log(`\n${steps.length - failed.length}/${steps.length} passed`);
  ai.ws.close();
  cat.ws.close();
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    try { child.kill(); } catch { /* 忽略 */ }
    process.exit(code);
  })
  .catch(async (error) => {
    console.error(error);
    try { child.kill(); } catch { /* 忽略 */ }
    process.exit(1);
  });

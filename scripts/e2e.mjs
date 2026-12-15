#!/usr/bin/env node
/**
 * 端到端自检(独立窗口架构):猫、格子、小组件、设置各自是原生窗口。
 * 每个 surface 一个 CDP 目标,分别验证。
 */
import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const electron = path.join(appRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9333;
const THIS_PC = '{20D04FE0-3AEA-1069-A2D8-08002B30309D}';
const HIDE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel';

function thisPcHidden() {
  try {
    const out = execSync(`reg query "${HIDE_KEY}" /v ${THIS_PC}`, { encoding: 'utf8', windowsHide: true });
    return /REG_DWORD\s+0x1/i.test(out);
  } catch { return false; }
}
const storePath = path.join(os.tmpdir(), 'cairn-test-profile', 'mimicat.json');

const env = { ...process.env, CAIRN_TEST: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: appRoot, env, stdio: 'inherit' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  const waitFor = async (expression, label, timeout = 10000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evaluate(expression)) return true;
      await sleep(200);
    }
    throw new Error(`等待超时:${label}`);
  };
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(80);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  return { ws, send, evaluate, waitFor, click };
}

async function readStore() {
  try { return JSON.parse(fs.readFileSync(storePath, 'utf8')); } catch { return null; }
}

async function main() {
  let pages = [];
  for (let i = 0; i < 90; i += 1) {
    await sleep(400);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      pages = list.filter((t) => t.type === 'page' && /index\.html/.test(t.url));
      if (pages.some((p) => p.url.includes('surface=box'))
        && pages.some((p) => p.url.includes('surface=cat'))
        && pages.some((p) => p.url.includes('surface=widget'))) break;
    } catch { /* 还没起来 */ }
  }
  const catPages = pages.filter((p) => p.url.includes('surface=cat'));
  const boxPage = pages.find((p) => p.url.includes('surface=box'));
  if (!catPages.length || !boxPage) throw new Error('拿不到猫/格子窗口');
  const cats = await Promise.all(catPages.map(connect));
  await Promise.all(cats.map((c) => c.waitFor("!!document.querySelector('.crn-cap')", '猫猫出现')));
  const visible = await Promise.all(cats.map((c) => c.evaluate(`(() => {
    const r = document.querySelector('.crn-cap .pet').getBoundingClientRect();
    return r.x + r.width / 2 >= 0 && r.x + r.width / 2 < innerWidth &&
      r.y + r.height / 2 >= 0 && r.y + r.height / 2 < innerHeight;
  })()`)));
  const cat = cats[visible.indexOf(true)];
  if (!cat) throw new Error('小猫按钮没有在任何一块屏幕显示');
  for (const c of cats) {
    if (c !== cat) c.ws.close();
  }
  const box = await connect(boxPage);

  const steps = [];
  const check = (name, ok, detail = '') => {
    steps.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
  };
  const pageFor = (key) => pages.find((p) => p.url.includes(key));
  const openPopup = async (surface, selector, x, y) => {
    await surface.evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y} }))`);
    for (let i = 0; i < 50; i += 1) {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((target) => target.url.includes('surface=popup-menu'));
      if (page) return connect(page);
      await sleep(100);
    }
    throw new Error('找不到独立菜单窗口');
  };
  const openBranch = async (popup, label) => {
    const row = await popup.evaluate(`(() => {
      const button = [...document.querySelectorAll('.popup-panel button')].find((el) => el.textContent.includes(${JSON.stringify(label)}));
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await popup.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...row });
    await popup.waitFor("document.querySelectorAll('.popup-panel').length === 2", '二级菜单');
  };

  // ---------------- 猫 ----------------
  await cat.waitFor("!!document.querySelector('.crn-cap')", '猫猫出现');
  check('猫猫独立窗口渲染', true);
  try {
    const tray = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), 'cairn-tray.json'), 'utf8'));
    check('托盘菜单模板可构建', tray?.menu === true, typeof tray?.menu === 'string' ? tray.menu : '');
  } catch (error) {
    check('托盘菜单模板可构建', false, String(error?.message ?? error));
  }
  const heartColor = await cat.evaluate("getComputedStyle(document.querySelector('.crn-cap .pet')).color");
  check('猫猫爱心是红色', heartColor === 'rgb(255, 95, 109)', heartColor);
  const before = await cat.evaluate("parseInt(document.querySelector('.crn-cap .pet').textContent.replace(/\\D/g, ''), 10)");
  const petRect = JSON.parse(await cat.evaluate("(() => { const r = document.querySelector('.crn-cap .pet').getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }); })()"));
  await cat.click(petRect.x, petRect.y);
  await sleep(900);
  const after = await cat.evaluate("parseInt(document.querySelector('.crn-cap .pet').textContent.replace(/\\D/g, ''), 10)");
  check('单击撸猫计数 +1', after === before + 1, `${before} → ${after}`);
  check('出现呼噜气泡', await cat.evaluate("!!document.querySelector('.crn-bubble')"));
  await sleep(700);
  const savedPets = await readStore();
  check('计数落盘', savedPets?.pets?.today === after, `store=${savedPets?.pets?.today}`);

  if (process.platform === 'win32') {
    const popup = await openPopup(cat, '.crn-cap', petRect.x, petRect.y);
    await popup.waitFor("document.querySelector('.popup-panel')?.textContent.includes('摸摸小猫')", '小猫右键菜单');
    check('小猫右键不再有桌面布局', await popup.evaluate("!document.querySelector('.popup-panel')?.textContent.includes('桌面布局')"));
    await openBranch(popup, '新建');
    check('小猫右键的“新建”使用独立二级菜单', await popup.evaluate("document.querySelectorAll('.popup-panel')[1].textContent.includes('新建便签')"));
    await popup.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    popup.ws.close();
  }

  // ---------------- 收纳格 ----------------
  await box.waitFor("!!document.querySelector('.box')", '收纳格出现');
  await box.waitFor("document.querySelectorAll('.box [data-desktop-item]').length >= 4", '格子文件');
  check('收纳格独立窗口渲染', true);
  check('收纳格渲染出文件', true);
  check('格子名字左对齐', await box.evaluate("getComputedStyle(document.querySelector('.box-name')).textAlign === 'left'"));
  check('格子名字不是文本指针', await box.evaluate("getComputedStyle(document.querySelector('.box-name')).cursor !== 'text'"));
  await box.evaluate("document.querySelector('[title=\"切换到列表视图\"]')?.click(); true");
  await sleep(300);
  check('列表只显示文件名', await box.evaluate("document.querySelectorAll('.field-value').length === 0 && !/[0-9]{4}\\/[0-9]{2}\\/[0-9]{2}/.test(document.querySelector('.box-body')?.textContent || '')"));
  const listInfo = await box.evaluate(`(() => {
    const boxEl = document.querySelector('.box');
    const item = document.querySelector('.box.list-mode [data-desktop-item]');
    const body = document.querySelector('.box-body');
    const s = item ? getComputedStyle(item) : null;
    return { cls: boxEl?.className, items: document.querySelectorAll('[data-desktop-item]').length, flex: s?.flexDirection, width: item?.getBoundingClientRect().width, body: body?.getBoundingClientRect().width, text: body?.textContent?.slice(0, 60) };
  })()`);
  check('列表是横向行', listInfo?.flex === 'row' && Number(listInfo.items) > 0 && Number(listInfo.width) > 300, JSON.stringify(listInfo));
  await box.evaluate("document.querySelector('[title=\"切换到图标视图\"]')?.click(); true");
  await sleep(300);
  const dropStatus = await cat.evaluate("window.cairn.nativeDropStatus()");
  check('原生 shell 拖拽接收器已挂上', Boolean(dropStatus?.loaded) && Number(dropStatus?.targets) >= 1, JSON.stringify(dropStatus));

  if (process.platform === 'win32') {
    const popup = await openPopup(box, '.box-desktop > *', 25, 75);
    await popup.waitFor("document.querySelector('.popup-panel')?.textContent.includes('刷新')", '格子内容区菜单');
    await openBranch(popup, '排序方式');
    check('屏幕左侧的二级菜单向右展开', await popup.evaluate(`(() => {
      const [main, child] = [...document.querySelectorAll('.popup-panel')].map((panel) => panel.getBoundingClientRect());
      return main.right === child.left;
    })()`));
    await popup.evaluate("[...document.querySelectorAll('.popup-panel button')].find((row) => row.textContent.includes('按类型')).click()");
    await sleep(300);
    check('格子内容区的二级菜单动作生效', (await readStore())?.boxes[0]?.sortKey === 'kind');
    popup.ws.close();

    const title = await openPopup(box, '.box-head', 285, 20);
    await title.waitFor("document.querySelector('.popup-panel')?.textContent.includes('查看')", '格子标题栏菜单');
    await openBranch(title, '查看');
    check('右侧空间足够时，二级菜单优先向右展开', await title.evaluate(`(() => {
      const [main, child] = [...document.querySelectorAll('.popup-panel')].map((panel) => panel.getBoundingClientRect());
      return child.left === main.right;
    })()`));
    await title.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    title.ws.close();

    const layoutMenu = await openPopup(box, '.box-head', 285, 20);
    await layoutMenu.waitFor("!!document.querySelector('.popup-panel')", '格子菜单');
    check('格子菜单不再有桌面布局', await layoutMenu.evaluate("!document.querySelector('.popup-panel')?.textContent.includes('桌面布局')"));
    layoutMenu.ws.close();

    const systemMenu = await openPopup(box, '.box-head', 285, 20);
    await systemMenu.waitFor("document.querySelector('.popup-panel')?.textContent.includes('系统图标')", '系统图标菜单');
    await openBranch(systemMenu, '系统图标');
    const thisPcWasHidden = thisPcHidden();
    await systemMenu.evaluate("[...document.querySelectorAll('.popup-panel button')].find((row) => row.textContent.includes('此电脑')).click()");
    await sleep(700);
    check('格子可以添加系统图标', Boolean((await readStore())?.boxes[0]?.virtuals?.some((item) => item.kind === 'thispc')));
    check('系统图标进格后桌面原图标隐藏', thisPcHidden());
    check('系统图标渲染成格子条目', await box.evaluate("!!document.querySelector('[data-desktop-item=\"virtual:thispc\"]')"));
    systemMenu.ws.close();

    const virtualMenu = await openPopup(box, '[data-desktop-item="virtual:thispc"]', 40, 40);
    await virtualMenu.waitFor("document.querySelector('.popup-panel')?.textContent.includes('从格子移除')", '系统图标右键菜单');
    await virtualMenu.evaluate("[...document.querySelectorAll('.popup-panel button')].find((row) => row.textContent.includes('从格子移除')).click()");
    await sleep(600);
    check('系统图标可以从格子移除', !(await readStore())?.boxes[0]?.virtuals?.length);
    check('系统图标移除后恢复桌面原状态', thisPcHidden() === thisPcWasHidden);
    virtualMenu.ws.close();
  }

  await box.evaluate("[...document.querySelectorAll('.box-head .box-btn')].find((b) => b.title === '收起')?.click(); true");
  await sleep(400);
  check('收纳格收起', await box.evaluate("!!document.querySelector('.box.collapsed')"));
  await box.evaluate("[...document.querySelectorAll('.box-head .box-btn')].find((b) => b.title === '展开')?.click(); true");
  await sleep(400);
  check('收纳格展开', await box.evaluate("!!document.querySelector('.box:not(.collapsed)')"));

  await box.evaluate("[...document.querySelectorAll('.box-head .box-btn')].find((b) => b.title === '锁定')?.click(); true");
  await sleep(400);
  check('收纳格锁定', await box.evaluate("!!document.querySelector('.box.locked')"));
  await box.evaluate("[...document.querySelectorAll('.box-head .box-btn')].find((b) => b.title === '解锁')?.click(); true");
  await sleep(300);

  await box.evaluate("document.querySelector('.box-name')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true");
  await sleep(250);
  const renaming = await box.evaluate(`(() => {
    const inp = document.querySelector('.box-name-edit');
    if (!inp) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inp, 'E2E 收纳');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);
  await box.evaluate("document.querySelector('.box-name-edit')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); true");
  await sleep(600);
  check('收纳格改名', renaming === true && await box.evaluate("document.querySelector('.box-name')?.textContent === 'E2E 收纳'"));

  const dropSrc = path.join(os.tmpdir(), 'mimicat-e2e-drop.txt');
  fs.writeFileSync(dropSrc, 'drop test', 'utf8');
  await box.evaluate(`window.cairn.boxAdd('demo-box', [${JSON.stringify(dropSrc)}])`);
  await sleep(900);
  const dropDst = path.join(os.tmpdir(), 'cairn-test-profile', 'boxes', 'demo-box', 'mimicat-e2e-drop.txt');
  check('收纳格真的移动了文件', fs.existsSync(dropDst) && !fs.existsSync(dropSrc));

  // ---------------- 小组件 ----------------
  const calPage = pageFor('surface=widget&id=demo-cal');
  const notePage = pageFor('surface=widget&id=demo-note');
  const musicPage = pageFor('surface=widget&id=demo-music');
  if (calPage) {
    const cal = await connect(calPage);
    await cal.waitFor("!!document.querySelector('.wg-cal')", '日历组件');
    check('日历小组件', true);
    check('日历今天高亮更醒目', await cal.evaluate("Number(getComputedStyle(document.querySelector('.wg-cal-day.today')).fontWeight) >= 600 && getComputedStyle(document.querySelector('.wg-cal-day.today')).backgroundColor !== 'rgba(0, 0, 0, 0)'"));
    await cal.evaluate("document.querySelector('[title=添加日程]').click(); true");
    await cal.waitFor("!!document.querySelector('.wg-cal-add')", '日程输入');
    await cal.evaluate("document.querySelector('.wg-cal-add-cancel').click(); true");
    check('日历添加日程可以取消', await cal.evaluate("!document.querySelector('.wg-cal-add')"));
    await cal.evaluate("document.querySelector('[title=添加日程]').click(); true");
    await cal.waitFor("!!document.querySelector('.wg-cal-add')", '日程输入');
    await cal.evaluate(`(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const time = document.querySelector('.wg-cal-add input[type=time]');
      setter.call(time, '09:30');
      time.dispatchEvent(new Event('input', { bubbles: true }));
      const text = document.querySelector('.wg-cal-add input[type=text]');
      setter.call(text, '开会');
      text.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(200);
    await cal.evaluate("document.querySelector('.wg-cal-add-ok').click(); true");
    await sleep(500);
    const todayKey = await cal.evaluate("(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; })()");
    check('日历能加当天日程', (await readStore())?.widgets.find((w) => w.id === 'demo-cal')?.data.events?.[todayKey]?.some((e) => e.text === '开会'));
    await cal.evaluate("document.querySelector('[title=标记这一天]').click(); true");
    await sleep(300);
    check('日历能标记日期', Boolean((await readStore())?.widgets.find((w) => w.id === 'demo-cal')?.data.marks?.[todayKey]));
    await cal.evaluate("document.querySelector('.wg-cal-event .wg-cal-check')?.click(); true");
    await sleep(250);
    check('日历日程可勾选完成', Boolean((await readStore())?.widgets.find((w) => w.id === 'demo-cal')?.data.events?.[todayKey]?.[0]?.done));
    await cal.evaluate("document.querySelector('.wg-cal-del')?.click(); true");
    await sleep(300);
    check('日历日程可以删除', (await readStore())?.widgets.find((w) => w.id === 'demo-cal')?.data.events?.[todayKey]?.length === 0);
    cal.ws.close();
  } else check('日历小组件', false, 'no page');
  if (notePage) {
    const note = await connect(notePage);
    await note.waitFor("!!document.querySelector('.wg-note')", '便签组件');
    check('便签小组件', await note.evaluate("(document.querySelector('.wg-note')?.textContent || '').includes('收一下桌面')"));
    await note.evaluate("(() => { const el = document.querySelector('.wg-note'); el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()");
    await note.send('Input.insertText', { text: 'E2E' });
    check('便签可直接输入', await note.evaluate("(document.querySelector('.wg-note')?.textContent || '').includes('E2E')"));
    await note.evaluate("(() => { const el = document.querySelector('.wg-note'); el.focus(); const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()");
    await note.send('Input.insertText', { text: 'E2E便签可编辑' });
    await sleep(500);
    check('便签失焦后仍可编辑', await note.evaluate("document.querySelector('.wg-note')?.textContent === 'E2E便签可编辑'"));
    check('便签文字落盘', (await readStore())?.widgets.find((w) => w.id === 'demo-note')?.data.text === 'E2E便签可编辑');
    await note.evaluate("document.querySelector('[aria-label=插入待办]').click(); true");
    await sleep(300);
    check('便签能插入可勾选待办', await note.evaluate("!!document.querySelector('.wg-note .nt-chk')"));
    await note.evaluate("document.querySelector('.wg-note .nt-chk').click(); true");
    await sleep(200);
    check('便签待办可勾选', await note.evaluate("document.querySelector('.wg-note .nt-chk')?.textContent === '☑'"));
    await note.evaluate("document.querySelector('[aria-label=提醒]').click(); true");
    await note.waitFor("!!document.querySelector('.wg-note-rem')", '便签提醒面板');
    await note.evaluate("document.querySelector('.wg-note-rem-addbtn').click(); true");
    await note.waitFor("!!document.querySelector('.wg-note-rem-add')", '便签提醒表单');
    await note.evaluate(`(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const at = document.querySelector('.wg-note-rem-add input[type=datetime-local]');
      setter.call(at, '2026-12-10T23:30');
      at.dispatchEvent(new Event('input', { bubbles: true }));
      const text = document.querySelector('.wg-note-rem-add input[type=text]');
      setter.call(text, '喝水');
      text.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(250);
    await note.evaluate("document.querySelector('.wg-note-rem-add button[type=submit]').click(); true");
    await sleep(500);
    check('便签能加定时提醒', (await readStore())?.widgets.find((w) => w.id === 'demo-note')?.data.reminders?.length === 1);
    await note.send('Page.reload');
    await note.waitFor("(document.querySelector('.wg-note')?.textContent || '').includes('E2E便签可编辑')", '便签内容重新加载');
    check('便签文字和富内容保存并重新加载', await note.evaluate("!!document.querySelector('.wg-note .nt-chk')"));
    await note.evaluate("document.querySelector('[aria-label=提醒]').click(); true");
    await note.waitFor("!!document.querySelector('.wg-note-rem')", '便签提醒面板重新打开');
    await note.evaluate("document.querySelector('.wg-note-rem-addbtn').click(); true");
    await note.waitFor("!!document.querySelector('.wg-note-rem-add')", '便签提醒添加表单');
    await note.evaluate("document.querySelector('.wg-note-rem-cancel').click(); true");
    check('便签提醒可以取消添加', await note.evaluate("!document.querySelector('.wg-note-rem-add') && !!document.querySelector('.wg-note-rem')"));
    await note.evaluate("document.querySelector('.wg-note-rem-del')?.click(); true");
    await sleep(300);
    check('便签提醒可以删除', (await readStore())?.widgets.find((w) => w.id === 'demo-note')?.data.reminders?.length === 0);
    if (process.platform === 'win32') {
      const popup = await openPopup(note, '.wg-head', 125, 20);
      await popup.waitFor("document.querySelectorAll('.popup-panel').length === 1 && document.querySelector('.popup-panel')?.textContent.includes('重命名')", '便签右键菜单');
      await openBranch(popup, '新建');
      check('便签的二级菜单可在卡片边界外显示', await popup.evaluate(`(() => {
        const panel = document.querySelectorAll('.popup-panel')[1].getBoundingClientRect();
        return screenX + panel.right > ${await note.evaluate('screenX + innerWidth')};
      })()`));
      await popup.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      popup.ws.close();
    }
    note.ws.close();
  } else check('便签小组件', false, 'no page');
  if (musicPage) {
    const music = await connect(musicPage);
    await music.waitFor("!!document.querySelector('.wg-music-idle')", '无内置音频时显示选曲入口');
    check('音乐组件初始不携带音频', await music.evaluate("!!document.querySelector('.wg-music-idle .wg-music-link')"));
    // 只在隔离的测试目录生成临时静音数据，保留本地播放与暂停回归。
    const silent = Buffer.alloc(44 + 3 * 8000 * 2);
    silent.write('RIFF'); silent.writeUInt32LE(silent.length - 8, 4);
    silent.write('WAVEfmt ', 8); silent.writeUInt32LE(16, 16);
    silent.writeUInt16LE(1, 20); silent.writeUInt16LE(1, 22);
    silent.writeUInt32LE(8000, 24); silent.writeUInt32LE(16000, 28);
    silent.writeUInt16LE(2, 32); silent.writeUInt16LE(16, 34);
    silent.write('data', 36); silent.writeUInt32LE(silent.length - 44, 40);
    const audioFile = path.join(path.dirname(storePath), 'test-silence.wav');
    fs.writeFileSync(audioFile, silent);
    const data = { path: audioFile, name: 'test-silence.wav', volume: 0 };
    await music.evaluate("window.cairn.patchWidget('demo-music'," + JSON.stringify({ data }) + ")");
    await music.waitFor("!!document.querySelector('.wg-music-play')", '临时静音测试数据已载入');
    const r = JSON.parse(await music.evaluate("(() => { const b = document.querySelector('.wg-music-play'); const x = b.getBoundingClientRect(); return JSON.stringify({ x: Math.round(x.x + x.width / 2), y: Math.round(x.y + x.height / 2) }); })()"));
    await music.click(r.x, r.y);
    await music.waitFor("(() => { const a = document.querySelector('.wg-music audio'); return Boolean(a) && a.currentTime > 0.2; })()", '音乐播放', 8000);
    check('音乐小组件能播放', await music.evaluate("(() => { const a = document.querySelector('.wg-music audio'); return Boolean(a) && a.currentTime > 0.2; })()"));
    await music.click(r.x, r.y);
    await music.waitFor("getComputedStyle(document.querySelector('.wg-music-name .wg-marquee-track')).animationPlayState === 'paused'", '暂停时歌名停止滚动');
    check('暂停时歌名停止滚动', true);
    await music.evaluate("document.querySelector('.wg-music-utility[title*=\"连接\"]')?.click(); true");
    await music.waitFor("!!document.querySelector('.wg-guide-tabs')", '音乐连接指南');
    check('连接指南覆盖 QQ 音乐 / 酷狗', await music.evaluate("[...document.querySelectorAll('.wg-guide-tabs button')].map((b) => b.textContent).join(',').includes('QQ 音乐') && [...document.querySelectorAll('.wg-guide-tabs button')].map((b) => b.textContent).join(',').includes('酷狗')"));
    check('连接指南有打开播放器按钮', await music.evaluate("document.querySelector('.wg-guide-open')?.textContent.includes('打开')"));
    music.ws.close();
  } else check('音乐小组件', false, 'no page');

  // ---------------- 设置窗口 ----------------
  await cat.evaluate("window.cairn.openSettings(); true");
  let settingsPage = null;
  for (let i = 0; i < 40 && !settingsPage; i += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      settingsPage = list.find((t) => t.type === 'page' && t.url.includes('surface=settings'));
    } catch { /* 忽略 */ }
  }
  if (settingsPage) {
    const settings = await connect(settingsPage);
    await settings.waitFor("!!document.querySelector('.settings-center')", '设置窗口');
    check('设置独立窗口', true);
    check('设置分页', await settings.evaluate("document.querySelectorAll('.settings-tab').length === 3"));
    await settings.evaluate("Array.from(document.querySelectorAll('.settings-tab')).find(b=>b.textContent==='桌宠')?.click(); true");
    await sleep(350);
    await settings.evaluate("Array.from(document.querySelectorAll('.settings-center .crn-seg')).find(b=>b.textContent==='三花')?.click(); true");
    await sleep(700);
    const saved2 = await readStore();
    check('设置换三花落盘', saved2?.settings?.catTheme === 'calico');
    check('设置只保留猫和组件选项', await settings.evaluate("!document.querySelector('[aria-labelledby=return-files-label], [aria-labelledby=box-blur-label], [aria-labelledby=hide-shell-label], .settings-range input')"));
    await settings.evaluate("document.querySelector('[aria-label=关闭设置]')?.click(); true");
    await sleep(400);
  } else check('设置独立窗口', false, 'no page');

  // ---------------- 新建收纳格(主进程直接开窗口) ----------------
  await cat.evaluate("window.cairn.addBox({ x: 700, y: 500 }); true");
  await sleep(900);
  const saved3 = await readStore();
  check('新建收纳格落盘', Array.isArray(saved3?.boxes) && saved3.boxes.length >= 2, `boxes=${saved3?.boxes?.length}`);
  let newBoxPage = null;
  for (let i = 0; i < 30 && !newBoxPage; i += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const boxes = list.filter((t) => t.url.includes('surface=box') && !t.url.includes('demo-box'));
      newBoxPage = boxes[0] || null;
    } catch { /* 忽略 */ }
  }
  if (newBoxPage) {
    const nb = await connect(newBoxPage);
    await nb.waitFor("!!document.querySelector('.box')", '新格子窗口');
    check('新收纳格自动开窗口', true);
    nb.ws.close();
  } else check('新收纳格自动开窗口', false, 'no page');

  // ---------------- 持久化 ----------------
  await sleep(800);
  const saved4 = await readStore();
  check('收纳格落盘', Array.isArray(saved4?.boxes) && saved4.boxes.length >= 2);
  check('小组件落盘', Array.isArray(saved4?.widgets)
    && saved4.widgets.some((w) => w.type === 'note' && String(w.data?.text || '').includes('E2E便签')));

  await cat.evaluate("window.cairn.quit(); true");
  cat.ws.close();
  box.ws.close();
  child.kill();

  const failed = steps.filter((s) => !s.ok);
  console.log(`\n${steps.length - failed.length}/${steps.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error('E2E FAILED:', error.message);
  try { child.kill(); } catch { /* 忽略 */ }
  process.exit(1);
});

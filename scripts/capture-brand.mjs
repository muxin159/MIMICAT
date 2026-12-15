#!/usr/bin/env node
/**
 * 从真实猫猫 UI 截取品牌长条猫(去掉文字/心形计数),不另画。
 * 运行:node scripts/capture-brand.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const port = 9350;
const env = { ...process.env, CAIRN_TEST: '1' };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, ['.', `--remote-debugging-port=${port}`], { cwd: root, env, stdio: 'ignore' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pages() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.filter((page) => page.type === 'page' && /surface=cat/.test(page.url));
  } catch { return []; }
}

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
    msg.error ? slot.reject(new Error(msg.error.message)) : slot.resolve(msg.result);
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    seq += 1;
    pending.set(seq, { resolve, reject });
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
  return {
    ws,
    send,
    async eval(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
      return result.result?.value;
    },
  };
}

let catPage = null;
for (let i = 0; i < 80 && !catPage; i += 1) {
  catPage = (await pages())[0] || null;
  if (!catPage) await sleep(250);
}
if (!catPage) {
  console.error('[brand] cat page not found');
  child.kill();
  process.exit(1);
}

const page = await connect(catPage);
for (let i = 0; i < 40; i += 1) {
  if (await page.eval("!!document.querySelector('.crn-cap')")) break;
  await sleep(200);
}

await page.eval("window.__cairnShot?.theme('calico')");
await sleep(500);
const rect = await page.eval(`(() => {
  const layer = document.querySelector('.crn-layer');
  const cap = document.querySelector('.crn-cap');
  if (!cap) return null;
  layer.style.overflow = 'visible';
  cap.style.left = '50px';
  cap.style.top = '70px';
  cap.style.scale = '1';
  cap.style.transform = 'none';
  cap.style.minWidth = '0';
  cap.style.width = '68px';
  for (const node of cap.querySelectorAll('b, .pet, .crn-mood, .crn-bubbles')) node.style.display = 'none';
  const box = cap.getBoundingClientRect();
  const ears = [...cap.querySelectorAll('.ear')].map((ear) => ear.getBoundingClientRect());
  const top = Math.min(box.top, ...ears.map((ear) => ear.top));
  const left = Math.min(box.left, ...ears.map((ear) => ear.left));
  const right = Math.max(box.right, ...ears.map((ear) => ear.right));
  const bottom = Math.max(box.bottom, ...ears.map((ear) => ear.bottom));
  return { x: left - 4, y: top - 4, width: right - left + 8, height: bottom - top + 8 };
})()`);
if (!rect) {
  console.error('[brand] cat cap not found');
  child.kill();
  process.exit(1);
}

await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
const shot = await page.send('Page.captureScreenshot', {
  format: 'png',
  fromSurface: true,
  clip: { ...rect, scale: 6 },
});
const target = path.join(root, 'assets', 'brand-cat-raw.png');
fs.writeFileSync(target, Buffer.from(shot.data, 'base64'));
console.log(`[brand] wrote assets/brand-cat-raw.png (${rect.width.toFixed(1)}x${rect.height.toFixed(1)} CSS px)`);
page.ws.close();
child.kill();

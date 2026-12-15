#!/usr/bin/env node
/**
 * 离线可用的打包入口:
 *   node scripts/package.mjs win32 x64
 *   node scripts/package.mjs linux x64
 *
 * 会优先使用本机 %LOCALAPPDATA%/electron/Cache 里的官方 Electron zip,
 * 避免打包时再从 GitHub 下载;找不到才回退到 packager 的默认下载。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const platform = process.argv[2] || 'win32';
const arch = process.argv[3] || 'x64';
const electronVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const zipName = `electron-v${electronVersion}-${platform}-${arch}.zip`;

function findCachedZip() {
  if (process.platform !== 'win32') return '';
  const cache = path.join(process.env.LOCALAPPDATA || '', 'electron', 'Cache');
  if (!fs.existsSync(cache)) return '';
  try {
    for (const entry of fs.readdirSync(cache, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(cache, entry.name, zipName);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch { /* 忽略 */ }
  return '';
}

function stageZip(zip) {
  const stage = path.join(os.tmpdir(), `mimicat-electron-${platform}-${arch}`);
  fs.mkdirSync(stage, { recursive: true });
  const target = path.join(stage, zipName);
  try {
    const current = fs.statSync(target);
    if (current.size === fs.statSync(zip).size) return stage;
  } catch { /* 不存在 */ }
  try { fs.rmSync(target, { force: true }); } catch { /* 忽略 */ }
  try {
    fs.linkSync(zip, target);
  } catch {
    fs.copyFileSync(zip, target);
  }
  return stage;
}

const cached = findCachedZip();
const electronZipDir = cached ? stageZip(cached) : '';
if (cached) console.log(`[package] using cached Electron zip: ${cached}`);
else console.log('[package] no cached Electron zip, packager may download it');

// 试用包单独输出，保留 release 下已有的正式构建。
const candidateDir = process.argv.includes('--versioned') ? 'MIMICAT-' + JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version : 'public-candidate';
const preview = process.argv.includes('--preview');
const candidate = process.argv.includes('--candidate');
const { runtime } = JSON.parse(fs.readFileSync(path.join(here, 'public-files.json'), 'utf8'));
function ignore(file) {
  const rel = file.replaceAll('\\','/').replace(/^\/+|\/+$/g,'');
  if (!rel || rel === 'app' || rel === 'app/fonts') return false;
  if (/^app\/(?:app\.(?:css|js)|brand-mark\.png|index\.html|fonts\/NotoSansSC-(?:OFL\.txt|[A-Z0-9]+\.ttf))$/.test(rel)) return false;
  return !runtime.some((name) => name === rel || name.startsWith(rel + '/'));
}
const outputs = await packager({
  dir: root,
  name: 'MIMICAT',
  platform,
  arch,
  out: candidate ? path.join(root, 'release', candidateDir) : preview ? path.join(root, 'release', 'file-skills-preview') : path.join(root, 'release'),
  overwrite: !preview && !candidate,
  icon: platform === 'win32' ? path.join(root, 'assets', 'icon.ico') : path.join(root, 'assets', 'icon.png'),
  executableName: 'MIMICAT',
  prune: true,
  asar: true,
  electronVersion,
  ...(electronZipDir ? { electronZipDir } : {}),
  ignore,
});

for (const output of outputs) {
  // Electron 自带的 LICENSE 与 Chromium 声明原样保留。
  for (const [source, target] of [
    ['LICENSE', 'LICENSE-MIMICAT.txt'],
    ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
    ['src/renderer/fonts/NotoSansSC-OFL.txt', 'NotoSansSC-OFL.txt'],
  ]) fs.copyFileSync(path.join(root, source), path.join(output, target));
  console.log(`[package] wrote ${output}`);
}

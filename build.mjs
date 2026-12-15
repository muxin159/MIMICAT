#!/usr/bin/env node
/**
 * 把渲染层打成一个自包含的 bundle:app/app.js + app/app.css。
 * 运行时不需要 node_modules。
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'app');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.join(here, 'src', 'renderer', 'app2.jsx')],
  bundle: true,
  outfile: path.join(outDir, 'app.js'),
  jsx: 'automatic',
  format: 'iife',
  target: 'chrome130',
  loader: { '.ttf': 'file' },
  assetNames: 'fonts/[name]-[hash]',
  minify: true,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});

fs.copyFileSync(path.join(here, 'src', 'renderer', 'index.html'), path.join(outDir, 'index.html'));
fs.copyFileSync(
  path.join(here, 'src', 'renderer', 'fonts', 'NotoSansSC-OFL.txt'),
  path.join(outDir, 'fonts', 'NotoSansSC-OFL.txt'),
);
fs.copyFileSync(path.join(here, 'assets', 'brand-mark.png'), path.join(outDir, 'brand-mark.png'));
console.log('[cairn] built app/');

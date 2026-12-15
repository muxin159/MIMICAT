#!/usr/bin/env node
/**
 * 开发启动器:先构建,再用 Electron 打开。
 *
 * 有些终端环境(比如 DSH 自带的 shell)会带 ELECTRON_RUN_AS_NODE=1,
 * 那会让 electron.exe 退化成 Node 进程;这里显式去掉。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const electron = path.join(appRoot, 'node_modules', 'electron', 'dist', 'electron.exe');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, ['.'], { cwd: appRoot, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));

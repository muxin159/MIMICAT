#!/usr/bin/env node
/**
 * 截图模式:用一次性 profile 起应用,主进程会自己截三张图再退出。
 * 产物在 desktop/artifacts/。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const electron = path.join(appRoot, 'node_modules', 'electron', 'dist', 'electron.exe');

const env = { ...process.env, CAIRN_SHOT_DIR: path.join(appRoot, 'artifacts'), CAIRN_AI_MOCK: '1' };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, ['.'], { cwd: appRoot, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));

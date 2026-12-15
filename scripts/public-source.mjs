#!/usr/bin/env node
// 按审核过的清单导出工作区文件，不调用 git archive，也不遍历用户目录。
import fs from 'node:fs';
import { readZip } from '../src/ai/zip.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const candidateDir = process.argv.includes('--versioned') ? 'MIMICAT-' + JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version : 'public-candidate';
const manifest = JSON.parse(fs.readFileSync(new URL('public-files.json',import.meta.url),'utf8'));
const files = [...manifest.runtime,...manifest.source].sort();
execFileSync(process.execPath, ['scripts/film-demo.mjs','--check'], {cwd:root});
if (files.length !== new Set(files).size || !files.length) throw new Error('文件清单重复或为空');

const checks = [
  ['令牌', /\b(?:sk-[\w-]{16,}|gh[pousr]_[\w-]{20,}|github_pat_\w{32,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|xox[bp]-[\w-]{16,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{12,})/],
  ['私钥', /-----BEGIN (?:RSA |OPENSSH |EC |ENCRYPTED )?PRIVATE KEY-----/],
  ['明文密钥', /(?:api[_-]?key|passwd|password|access_token|client_secret|authToken|cookie)["']?\s*[:=]\s*['"][^'"$\r\n]{8,}['"]/i],
  ['认证令牌', /\bBearer\s+[a-z0-9_.~+/-]{12,}/i],
  ['URL 中的凭据', /https?:\/\/[^/\s]{2,}:[^/\s]+@/i],
  ['邮箱', /\b[\w.+-]+@(?!\d+\.\d+\.\d+\.patch\b)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/i],
  ['个人目录', /(?:[A-Z]:[\\/]+Users[\\/]+|\/(?:home|Users)\/)(?!(?:me|ExampleUser|SomeoneElse)(?:[\\/'"]|$))[\w.-]+/i],
  ['可能的个人号码', /(?<![\w.])1[3-9]\d{9}\b|\b\d{6}(?:19|20)\d{9}[\dX]\b/],
];

let issues = 0;
for (const file of files) {
  const parts = file.split('/');
  const allowedHidden = ['.gitignore','.github/ISSUE_TEMPLATE/scenario.md','.github/ISSUE_TEMPLATE/film.md'];
  if (/[:\\\r\n]/.test(file) || file.startsWith('-') ||
      parts.some(part => !part || (part.startsWith('.') && !allowedHidden.includes(file)) ||
        /^(?:app|node_modules|artifacts|release|(?:ai-(?:config|index|content|undo|sessions|rules|workspace)|mimicat|credentials|secrets)\.json)$/i.test(part)) ||
      /\.(?:log|pem|key|p12|pfx|jks|dmp|zip|tmp|bak)$/i.test(file)) throw new Error('包含非公开路径，请复查清单');
  let target = root;
  for (const part of parts) {
    target = path.join(target, part);
    if (fs.lstatSync(target).isSymbolicLink()) throw new Error('清单中不允许符号链接');
  }
  if (!fs.statSync(target).isFile()) throw new Error('清单只能逐个列出文件');
  const body = fs.readFileSync(target);
  const binary = body.includes(0);
  const value = binary ? body.toString('latin1') + '\n' + body.toString('utf16le') : body.toString();
  for (const [label, re] of checks) {
    const match = re.exec(value);
    if (!match) continue;
    const position = binary ? '' : ' 第 ' + value.slice(0,match.index).split('\n').length + ' 行';
    console.error(file + position + ' · ' + label);
    issues++;
  }
}
if (issues) throw new Error('发现待复核项，未导出。');
console.log('公开清单检查通过，共 ' + files.length + ' 份文件。请另行审阅图片、授权及提交身份。');
if (process.argv.includes('--archive')) {
  const dir = path.join(root,'release',candidateDir);
  fs.mkdirSync(dir,{ recursive:true });
  const windows = process.platform === 'win32';
  const output = path.join(dir,windows ? 'MIMICAT-source.zip' : 'MIMICAT-source.tar.gz');
  const tar = windows ? 'tar.exe' : 'tar';
  const options = windows ? ['-a','--options','zip:hdrcharset=UTF-8','-cf'] : ['--owner=0','--group=0','--numeric-owner','-czf'];
  execFileSync(tar,[...options, output, ...files],{ cwd:root });
  const entries = windows ? readZip(fs.readFileSync(output)) : null;
  if (entries) for (const name of files) {
    if (!entries.get(name)?.equals(fs.readFileSync(path.join(root,name)))) throw new Error('归档内容不匹配 · ' + name);
  }
  const actual = entries ? [...entries.keys()].sort() : execFileSync(tar,['-tf',output],{encoding:'utf8'}).trim().split(/\r?\n/).sort();
  if (JSON.stringify(actual) !== JSON.stringify(files)) throw new Error('归档文件列表与清单不一致，请勿发布');
  console.log('源码包已核对 · ' + path.basename(output));
}

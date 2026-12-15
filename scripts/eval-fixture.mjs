#!/usr/bin/env node
/**
 * 固定分类评测集:
 *   生成一组可重复的合成文件,再用真实 ai-eval 跑 hybrid 分类。
 *
 * 用法:
 *   node scripts/eval-fixture.mjs
 *   node scripts/eval-fixture.mjs --online --share-content
 *
 * 不传 Key 时只跑规则/格式兜底,不会联网;这种结果只用于验证离线链路。
 * 文件只写到系统临时目录,不碰桌面。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mimicat-eval-fixture-'));
const truthFile = path.join(appRoot, 'docs', 'eval', 'fixture-ground-truth.json');
const mark = path.join(appRoot, 'assets', 'brand-mark.png');

const files = {
  '客户A-报价单-2026Q1.md': [
    '# 客户 A 2026 Q1 报价单',
    '',
    '客户:客户A',
    '项目:MIMICAT 桌面管家采购',
    '总价:128000 元',
    '有效期:2026-03-31',
    '',
    '这是给客户A的正式报价,不是通用价目表。',
  ].join('\n'),
  '客户A-会议纪要-1203.txt': [
    '客户A 项目启动会',
    '时间:2026-12-03',
    '参会:客户A、项目经理、设计',
    '结论:先交付桌面整理和文件搜索两个模块。',
  ].join('\n'),
  '客户B-合同终稿.txt': [
    '客户B 年度服务合同',
    '甲方:客户B',
    '乙方:MIMICAT',
    '服务内容:文件归档与桌面组件。',
    '本合同为终稿,签署后执行。',
  ].join('\n'),
  '客户B-需求说明.md': [
    '# 客户B 需求说明',
    '',
    '客户B希望把现有合同、报价和交付物统一归档,按客户项目维度管理。',
    '这不是合同正文,是需求沟通记录。',
  ].join('\n'),
  '2026-11-发票-打印.txt': [
    '电子发票',
    '发票号码:202611001',
    '开票日期:2026-11-28',
    '购买方:客户A',
    '金额:12800.00 元',
    '用途:报销',
  ].join('\n'),
  '随手记.md': [
    '# 随手记',
    '',
    '- 想一下首页文案',
    '- 找一个参考的空气感',
    '- 周末把猫的动画调慢一点',
  ].join('\n'),
};

for (const [name, content] of Object.entries(files)) {
  fs.writeFileSync(path.join(fixtureDir, name), content, 'utf8');
}
for (const name of ['微信截图-需求确认.png', '海报草稿-final.png']) {
  fs.copyFileSync(mark, path.join(fixtureDir, name));
}
fs.writeFileSync(path.join(fixtureDir, 'Setup-Test-1.0.exe'), 'MIMICAT fixture installer placeholder\n', 'utf8');
fs.writeFileSync(path.join(fixtureDir, '旧版驱动备份.zip'), 'MIMICAT fixture archive placeholder\n', 'utf8');

const args = [
  path.join(here, 'ai-eval.mjs'),
  '--dir', fixtureDir,
  '--ground-truth', truthFile,
  '--mode', 'hybrid',
  '--limit', '20',
  '--min-prefix-accuracy', '90',
  ...process.argv.slice(2),
];

console.log(`[fixture] ${fixtureDir}`);
console.log(`[fixture] ground truth: ${truthFile}`);
const result = spawnSync(process.execPath, args, { cwd: appRoot, stdio: 'inherit', env: process.env });
process.exit(result.status ?? 1);

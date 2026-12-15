// Local, read-only walkthrough of the same handoff checks as the desktop app.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createFileWorkspace} from '../src/ai/workspace.js';
import {extractText} from '../src/ai/extract.js';
import {reviewIntent} from '../src/ai/handoff-intent.js';

const root = fileURLToPath(new URL('../examples/book-fair/',import.meta.url));
const workspace = createFileWorkspace({
  file: path.join(root,'demo-workspace.json'),
  roots: () => [root],
  config: () => ({enabled:true,readContent:true,shareContent:false}),
  read: extractText,
});
const instruction = '查漏、对比版本并提取待办';
const {focus,tasks} = reviewIntent(instruction);
const run = paths => workspace.run('handoff',{paths,focus,tasks},new AbortController().signal);
const pair = ['书展方案-v1.txt','书展方案-v2.txt'].map(name=>path.join(root,name));
const before = await run(pair);
const after = await run([...pair,path.join(root,'补交','展位表.csv')]);
assert.equal(before.references.length,1);
assert.equal(before.references[0].status,'absent');
assert.equal(before.changes[0].count,2);
assert.equal(before.draft.rows[0].name,'书展方案-v2.txt');
assert.match(before.draft.rows[0].text,/确认印刷数量/);
assert.equal(after.references[0].status,'matched');

console.log('MIMICAT · 本机演示 · 海风书店');
console.log(instruction);
for (const row of before.changes[0].examples) console.log('  '+row.before+' → '+row.after);
console.log('本批未见',before.references[0].name);
console.log('待办草稿',before.draft.rows[0].text);
console.log('补交后名称匹配',after.references[0].name);

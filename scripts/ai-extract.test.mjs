import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { readZip } from '../src/ai/zip.js';
import { extractPdfText } from '../src/ai/pdf.js';
import { extractText, isExtractable } from '../src/ai/extract.js';
import { createContentCache } from '../src/ai/content.js';
import { createFileIndex } from '../src/ai/index.js';
import { describeFiles } from '../src/ai/classify.js';
import { createToolbox } from '../src/ai/tools.js';
import { normalizeRoots } from '../src/ai/paths.js';

const temp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `mimicat-${label}-`));

function makeZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    local.push(header, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += header.length + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cdBuf, eocd]);
}

function pdfWith(content, { flate = false } = {}) {
  const body = Buffer.from(content, 'utf8');
  const data = flate ? zlib.deflateSync(body) : body;
  const dict = flate ? '<< /Length ' + data.length + ' /Filter /FlateDecode >>' : '<< /Length ' + data.length + ' >>';
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n', 'latin1'),
    Buffer.from(`4 0 obj\n${dict}\nstream\n`, 'latin1'),
    data,
    Buffer.from('\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1'),
  ]);
}

function pdfUcs2(text) {
  const utf16 = Buffer.from(text, 'utf16le');
  utf16.swap16();
  const content = Buffer.concat([
    Buffer.from('BT /F1 12 Tf 72 720 Td (', 'latin1'),
    utf16,
    Buffer.from(') Tj ET', 'latin1'),
  ]);
  const head = Buffer.from(
    '1 0 obj\n<< /F1 2 0 R >>\nendobj\n'
    + '2 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H >>\nendobj\n'
    + `3 0 obj\n<< /Length ${content.length} >>\nstream\n`, 'latin1');
  return Buffer.concat([head, content, Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')]);
}

test('ZIP / docx / pptx / xlsx 本地解析', async () => {
  const dir = temp('office');
  const docx = path.join(dir, 'doc.docx');
  fs.writeFileSync(docx, makeZip({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>客户A 报价单</w:t></w:r></w:p><w:p><w:r><w:t>金额 128000 元</w:t></w:r></w:p></w:body></w:document>',
  }));
  const doc = await extractText(docx);
  assert.equal(doc.ok, true);
  assert.match(doc.text, /客户A 报价单/);
  assert.match(doc.text, /128000/);

  const pptx = path.join(dir, 'deck.pptx');
  fs.writeFileSync(pptx, makeZip({
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>项目汇报</a:t></a:r></a:p></p:sld>',
  }));
  const deck = await extractText(pptx);
  assert.equal(deck.ok, true);
  assert.match(deck.text, /项目汇报/);

  const xlsx = path.join(dir, 'sheet.xlsx');
  fs.writeFileSync(xlsx, makeZip({
    'xl/sharedStrings.xml': '<sst><si><t>客户名称</t></si><si><t>合同金额</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row></sheetData></worksheet>',
  }));
  const sheet = await extractText(xlsx);
  assert.equal(sheet.ok, true);
  assert.match(sheet.text, /客户名称/);
  assert.match(sheet.text, /合同金额/);
});

test('PDF:普通文本、Flate、ToUnicode 中文', () => {
  const simple = extractPdfText(pdfWith('BT /F1 12 Tf 72 720 Td (Hello 客户) Tj ET'));
  assert.match(simple, /Hello 客户/);

  const flate = extractPdfText(pdfWith('BT /F1 12 Tf 72 720 Td (报价单 2026) Tj ET', { flate: true }));
  assert.match(flate, /报价单 2026/);

  const cmap = [
    'BT /F1 12 Tf 72 720 Td <00010002> Tj ET',
    '/CIDInit /ProcSet findresource begin',
    'begincmap',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    '2 beginbfchar',
    '<0001> <5BA2>',
    '<0002> <6237>',
    'endbfchar',
    'endcmap',
  ].join('\n');
  const chinese = extractPdfText(pdfWith(cmap));
  assert.match(chinese, /客户/);

  const ucs2 = extractPdfText(pdfUcs2('个人 IP 战略文件'));
  assert.match(ucs2, /个人 IP 战略文件/);
});

test('正文提取分发:txt、不支持类型、可提取判断', async () => {
  const dir = temp('text');
  const file = path.join(dir, 'note.md');
  fs.writeFileSync(file, '# 会议纪要\n下周一提交报价', 'utf8');
  const result = await extractText(file);
  assert.equal(result.ok, true);
  assert.match(result.text, /下周一提交报价/);
  assert.equal(isExtractable('a.pdf'), true);
  assert.equal(isExtractable('a.docx'), true);
  assert.equal(isExtractable('a.exe'), false);
  const missing = await extractText(path.join(dir, 'none.txt'));
  assert.equal(missing.ok, false);
});

test('正文缓存:按 mtime/size 失效', () => {
  const dir = temp('cache');
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'hello', 'utf8');
  const cache = createContentCache(path.join(dir, 'cache.json'));
  const stat = fs.statSync(file);
  cache.set(file, stat, { ok: true, text: 'hello', method: 'text' });
  assert.equal(cache.get(file, stat).text, 'hello');
  assert.equal(cache.get(file, { mtimeMs: stat.mtimeMs + 1, size: stat.size }), null);
  cache.flush();
  assert.equal(fs.existsSync(path.join(dir, 'cache.json')), true);
});

test('describeFiles 会把已提取正文带给模型', () => {
  const described = describeFiles([
    { path: 'C:\\a\\报价.pdf', name: '报价.pdf', size: 100, mtime: Date.now(), contentText: '客户A 2026 年报价,金额 128000 元' },
  ]);
  assert.match(described[0].content, /128000/);
});

test('索引 snippet:正文里的词也能搜到', async () => {
  const dir = temp('snippet');
  const file = path.join(dir, '普通文件名.pdf');
  fs.writeFileSync(file, 'x');
  const index = createFileIndex(path.join(dir, 'index.json'));
  await index.scan([dir], { maxFiles: 20 });
  index.upsertSnippet(file, '客户A 报价单 金额 128000 元');
  const result = index.search('128000');
  assert.equal(result.total, 1);
  assert.equal(result.matches[0].why, '内容');
  assert.match(result.matches[0].snippet, /128000/);
});

test('内容搜索:工具会解析 docx 正文而不是只看扩展名', async () => {
  const dir = temp('content-search');
  const file = path.join(dir, '普通文件.docx');
  fs.writeFileSync(file, makeZip({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>客户A 的报价金额是 128000 元</w:t></w:r></w:p></w:body></w:document>',
  }));
  const roots = normalizeRoots([dir]);
  const toolbox = createToolbox({
    roots,
    callbacks: { extractContent: (target, options) => extractText(target, options) },
  });
  const result = await toolbox.run('search_files', { query: '128000', content: true });
  assert.equal(result.ok, true);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].name, '普通文件.docx');
  assert.equal(result.matches[0].why, '内容');
});

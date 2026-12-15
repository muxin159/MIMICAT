/**
 * 轻量 PDF 文本提取(不依赖第三方库)。
 *
 * 支持:
 *   - 未压缩 / FlateDecode 内容流;
 *   - PDF 字符串 () 与十六进制 <...>;
 *   - ToUnicode CMap(bfchar / bfrange),覆盖大量 Word/WPS 导出的中文 PDF;
 *   - 扫描件 / 图片型 PDF 不在这里 OCR(交给图片 OCR 或后续渲染方案)。
 *
 * 目标不是完美还原版式,而是给分类和搜索提供可用的正文。
 */
import zlib from 'node:zlib';

function normalize(text) {
  return String(text || '')
    .replace(/\u0000/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function hexToBytes(hex) {
  const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  const out = Buffer.alloc(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function ascii85Decode(input) {
  const text = input.toString('latin1').replace(/\s+/g, '').replace(/^<~/, '').replace(/~>$/, '');
  const out = [];
  let group = [];
  for (const char of text) {
    if (char === 'z' && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    const code = char.charCodeAt(0);
    if (code < 33 || code > 117) continue;
    group.push(code - 33);
    if (group.length === 5) {
      let value = 0;
      for (const digit of group) value = value * 85 + digit;
      out.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
      group = [];
    }
  }
  if (group.length) {
    const count = group.length;
    while (group.length < 5) group.push(84);
    let value = 0;
    for (const digit of group) value = value * 85 + digit;
    const bytes = [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
    out.push(...bytes.slice(0, count - 1));
  }
  return Buffer.from(out);
}

function decodeStream(raw, dict) {
  let data = raw;
  if (/ASCII85Decode/.test(dict)) {
    try { data = ascii85Decode(data); } catch { return null; }
  }
  if (/FlateDecode/.test(dict)) {
    try { data = zlib.inflateSync(data); } catch { return null; }
  }
  if (/ASCIIHexDecode/.test(dict)) {
    const text = data.toString('latin1').replace(/>.*$/s, '').replace(/\s+/g, '');
    data = hexToBytes(text);
  }
  return data;
}

function bytesToUnicode(bytes, bigEndian = true) {
  const out = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out.push(bigEndian ? (bytes[i] << 8) | bytes[i + 1] : (bytes[i + 1] << 8) | bytes[i]);
  }
  return String.fromCharCode(...out);
}

function parseToUnicode(text) {
  const map = new Map();
  let codeBytes = 1;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      const code = parseInt(pair[1], 16);
      if (Number.isFinite(code)) map.set(code, bytesToUnicode(hexToBytes(pair[2])));
      codeBytes = Math.max(codeBytes, Math.ceil(pair[1].length / 2));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1];
    const arrayRanges = body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]*?)\]/g);
    for (const range of arrayRanges) {
      const start = parseInt(range[1], 16);
      const end = parseInt(range[2], 16);
      codeBytes = Math.max(codeBytes, Math.ceil(range[1].length / 2));
      const list = [...range[3].matchAll(/<([0-9a-fA-F]+)>/g)].map((match) => bytesToUnicode(hexToBytes(match[1])));
      for (let code = start, i = 0; code <= end && i < list.length; code += 1, i += 1) map.set(code, list[i]);
    }
    const simpleRanges = body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const range of simpleRanges) {
      const start = parseInt(range[1], 16);
      const end = parseInt(range[2], 16);
      codeBytes = Math.max(codeBytes, Math.ceil(range[1].length / 2));
      const dst = hexToBytes(range[3]);
      if (!dst.length) continue;
      const base = bytesToUnicode(dst);
      for (let code = start; code <= end; code += 1) {
        const chars = [...base];
        const last = chars.pop();
        chars.push(String.fromCharCode(last.charCodeAt(0) + (code - start)));
        map.set(code, chars.join(''));
      }
    }
  }
  map.codeBytes = codeBytes;
  return map;
}

function readStreams(buffer) {
  const latin = buffer.toString('latin1');
  const streams = [];
  let cursor = 0;
  while (cursor < latin.length) {
    const at = latin.indexOf('stream', cursor);
    if (at < 0) break;
    if (latin.slice(Math.max(0, at - 3), at) === 'end') { cursor = at + 6; continue; }
    const dict = latin.slice(Math.max(0, at - 600), at);
    let start = at + 6;
    if (latin[start] === '\r') start += 1;
    if (latin[start] === '\n') start += 1;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    let raw = buffer.subarray(start, end);
    while (raw.length && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) raw = raw.subarray(0, raw.length - 1);
    if (!/\/Subtype\s*\/Image/.test(dict)) {
      const data = decodeStream(raw, dict);
      if (data && data.length) streams.push({ data, dict });
    }
    cursor = end + 9;
  }
  return streams;
}

function readObjects(latin) {
  const objects = new Map();
  for (const match of latin.matchAll(/(\d+)\s+0\s+obj\b([\s\S]*?)\bendobj/g)) {
    objects.set(Number(match[1]), match[2]);
  }
  return objects;
}

function streamText(body) {
  const at = body.indexOf('stream');
  if (at < 0) return '';
  const dict = body.slice(0, at);
  let start = at + 6;
  if (body[start] === '\r') start += 1;
  if (body[start] === '\n') start += 1;
  const end = body.indexOf('endstream', start);
  if (end < 0) return '';
  let raw = Buffer.from(body.slice(start, end), 'latin1');
  while (raw.length && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) raw = raw.subarray(0, raw.length - 1);
  const decoded = decodeStream(raw, dict);
  return decoded ? decoded.toString('latin1') : '';
}

/**
 * 从对象里读字体资源:资源名(F1) → ToUnicode 映射。
 * 这是中文 PDF 不乱码的关键:不同子集字体有各自的 code → Unicode 表。
 */
function mergeObjectStreams(objects, streams) {
  for (const stream of streams) {
    if (!/\/Type\s*\/ObjStm/.test(stream.dict)) continue;
    const text = stream.data.toString('latin1');
    const count = Number(/\/N\s+(\d+)/.exec(stream.dict)?.[1] || 0);
    const first = Number(/\/First\s+(\d+)/.exec(stream.dict)?.[1] || 0);
    if (!count || first <= 0) continue;
    const header = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < count; i += 1) {
      const num = header[i * 2];
      const offset = header[i * 2 + 1];
      const end = i + 1 < count ? header[(i + 1) * 2 + 1] : text.length - first;
      if (!Number.isFinite(num) || !Number.isFinite(offset)) continue;
      if (!objects.has(num)) objects.set(num, text.slice(first + offset, first + end));
    }
  }
}

function readFonts(buffer, streams = null) {
  const latin = buffer.toString('latin1');
  const objects = readObjects(latin);
  try { mergeObjectStreams(objects, streams || readStreams(buffer)); } catch { /* 忽略 */ }
  const fontInfo = new Map();
  for (const [num, body] of objects) {
    if (!/\/Type\s*\/Font/.test(body)) continue;
    let map = null;
    const toUnicode = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(body);
    if (toUnicode) {
      const target = objects.get(Number(toUnicode[1]));
      if (target) {
        const cmapText = streamText(target);
        if (cmapText.includes('begincmap')) map = parseToUnicode(cmapText);
      }
    }
    const encodingName = /\/Encoding\s*\/([A-Za-z0-9_.+-]+)/.exec(body)?.[1] || '';
    let encoding = '';
    if (/UCS2/i.test(encodingName)) encoding = 'ucs2';
    else if (/GBK|GB-EUC|GBpc-EUC|GBT-EUC/i.test(encodingName)) encoding = 'gbk';
    else if (/ETen|B5/i.test(encodingName)) encoding = 'big5';
    else if (/RKSJ/i.test(encodingName)) encoding = 'shift_jis';
    else if (/WinAnsi/i.test(encodingName)) encoding = 'latin1';
    if (!map?.size && !encoding) continue;
    fontInfo.set(num, { map, encoding, codeBytes: map?.codeBytes || 1 });
  }

  const aliases = new Map();
  // 资源字典不一定是 /Font <<...>>,ReportLab 等会写成 「/F1 2 0 R /F2 3 0 R」;
  // 所以扫描所有对象里指向字体对象的引用。
  for (const [, body] of objects) {
    for (const entry of body.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+0\s+R/g)) {
      const name = entry[1];
      const fontNum = Number(entry[2]);
      if (!fontInfo.has(fontNum)) continue;
      if (!aliases.has(name)) aliases.set(name, fontNum);
    }
  }

  const fonts = new Map();
  for (const [name, fontNum] of aliases) fonts.set(name, fontInfo.get(fontNum));

  // 字体资源没解析出来时,退回到所有 ToUnicode 的并集(可能串码,但比空好)。
  let fallback = null;
  for (const info of fontInfo.values()) {
    if (!info.map?.size) continue;
    if (!fallback) fallback = new Map();
    fallback.codeBytes = Math.max(fallback.codeBytes || 1, info.map.codeBytes || 1);
    for (const [key, value] of info.map) if (!fallback.has(key)) fallback.set(key, value);
  }
  return { fonts, fallback, fontCount: fontInfo.size };
}

function decodeBytes(bytes, font) {
  if (!bytes.length) return '';
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return bytesToUnicode(bytes.subarray(2));
  if (font?.map?.size) {
    const step = font.codeBytes >= 2 ? 2 : 1;
    const out = [];
    for (let i = 0; i + step <= bytes.length; i += step) {
      const code = step === 1 ? bytes[i] : (bytes[i] << 8) | bytes[i + 1];
      if (font.map.has(code)) out.push(font.map.get(code));
      else if (step === 1 && code >= 0x20) out.push(String.fromCharCode(code));
    }
    return out.join('');
  }
  if (font?.encoding === 'ucs2') return bytesToUnicode(bytes).replace(/^\uFEFF/, '');
  if (font?.encoding === 'latin1') return bytes.toString('latin1');
  if (font?.encoding) {
    const label = { gbk: 'gbk', big5: 'big5', shift_jis: 'shift_jis' }[font.encoding];
    if (label) {
      try { return new TextDecoder(label).decode(bytes); } catch { /* 回退 */ }
    }
  }
  const utf8 = bytes.toString('utf8');
  return utf8.includes('\uFFFD') ? bytes.toString('latin1') : utf8;
}

function extractFromContent(content, fonts, fallback) {
  let out = '';
  let operands = [];
  let array = null;
  let currentFont = null;
  let index = 0;
  let textX = 0;
  let textY = 0;
  const pushText = (value) => { if (value) out += value; };
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const fontFor = (name) => fonts.get(name)
    || (fallback ? { map: fallback, codeBytes: fallback.codeBytes || 1 } : null);
  const decodeToken = (token) => decodeBytes(token.bytes, fontFor(currentFont));
  const numbers = () => operands.filter((operand) => operand.type === 'number').map((operand) => operand.value);

  while (index < content.length) {
    const char = content[index];
    if (char === '%') {
      const end = content.indexOf('\n', index);
      index = end < 0 ? content.length : end + 1;
      continue;
    }
    if (char === '(') {
      let depth = 1;
      let i = index + 1;
      const bytes = [];
      while (i < content.length && depth > 0) {
        const current = content[i];
        if (current === '\\') {
          const next = content[i + 1];
          const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
          if (next in map) { bytes.push(map[next].charCodeAt(0)); i += 2; continue; }
          if (/[0-7]/.test(next)) {
            const octal = content.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] || '0';
            bytes.push(parseInt(octal, 8) & 0xff); i += 1 + octal.length; continue;
          }
          i += 1; continue;
        }
        if (current === '(') depth += 1;
        if (current === ')') { depth -= 1; if (!depth) break; }
        bytes.push(current.charCodeAt(0) & 0xff);
        i += 1;
      }
      const string = { type: 'string', bytes: Buffer.from(bytes) };
      if (array) array.push(string); else operands.push(string);
      index = i + 1;
      continue;
    }
    if (char === '<' && content[index + 1] === '<') {
      const end = content.indexOf('>>', index + 2);
      index = end < 0 ? content.length : end + 2;
      continue;
    }
    if (char === '<') {
      const end = content.indexOf('>', index + 1);
      if (end < 0) break;
      const string = { type: 'string', bytes: hexToBytes(content.slice(index + 1, end)) };
      if (array) array.push(string); else operands.push(string);
      index = end + 1;
      continue;
    }
    if (char === '[') { array = []; index += 1; continue; }
    if (char === ']') {
      if (array) { operands.push({ type: 'array', value: array }); array = null; }
      index += 1;
      continue;
    }
    if (char === '/') {
      let end = index + 1;
      while (end < content.length && !/[\s()<>\[\]{}\/%]/.test(content[end])) end += 1;
      operands.push({ type: 'name', value: content.slice(index + 1, end) });
      index = end;
      continue;
    }
    if (/\s/.test(char)) { index += 1; continue; }
    let end = index;
    while (end < content.length && !/[\s()<>\[\]{}\/%]/.test(content[end])) end += 1;
    if (end === index) { index += 1; continue; }
    const token = content.slice(index, end);
    index = end;
    if (/^-?\d+(\.\d+)?$/.test(token)) {
      operands.push({ type: 'number', value: Number(token) });
      continue;
    }
    if (token === 'Tf') {
      const name = operands.find((operand) => operand.type === 'name');
      if (name) currentFont = name.value;
    } else if (token === 'Tj') {
      for (const operand of operands) if (operand.type === 'string') pushText(decodeToken(operand));
    } else if (token === "'" || token === '"') {
      newline();
      for (const operand of operands) if (operand.type === 'string') pushText(decodeToken(operand));
    } else if (token === 'TJ') {
      for (const operand of operands) {
        if (operand.type === 'array') for (const item of operand.value) if (item.type === 'string') pushText(decodeToken(item));
        else if (operand.type === 'string') pushText(decodeToken(operand));
      }
    } else if (token === 'Td' || token === 'TD') {
      const list = numbers();
      if (list.length >= 2) {
        textX += list[list.length - 2];
        const deltaY = list[list.length - 1];
        textY += deltaY;
        if (Math.abs(deltaY) > 0.8) newline();
      }
    } else if (token === 'Tm') {
      const list = numbers();
      if (list.length >= 6) {
        textX = list[4];
        const nextY = list[5];
        if (out && Math.abs(nextY - textY) > 0.8) newline();
        textY = nextY;
      }
    } else if (token === 'T*') {
      newline();
    } else if (token === 'ET') {
      newline();
    }
    operands = [];
  }
  return out;
}

export function extractPdfText(buffer, options = {}) {
  const maxChars = Math.max(400, Math.min(Number(options.maxChars) || 4000, 20000));
  let streams;
  try { streams = readStreams(buffer); } catch { return ''; }
  let { fonts, fallback } = readFonts(buffer, streams);

  // 没有解析到字体资源时,从 CMap 流里兜底。
  if (!fallback) {
    const union = new Map();
    for (const stream of streams) {
      const text = stream.data.toString('latin1');
      if (!text.includes('begincmap')) continue;
      const map = parseToUnicode(text);
      union.codeBytes = Math.max(union.codeBytes || 1, map.codeBytes || 1);
      for (const [key, value] of map) if (!union.has(key)) union.set(key, value);
    }
    if (union.size) fallback = union;
  }

  let out = '';
  for (const stream of streams) {
    const text = stream.data.toString('latin1');
    const contentText = text.replace(/begincmap[\s\S]*?endcmap/g, ' ');
    if (!/(BT|Tj|TJ)\b/.test(contentText)) continue;
    try { out += `\n${extractFromContent(contentText, fonts, fallback)}`; } catch { /* 单个流失败跳过 */ }
    if (out.length > maxChars * 3) break;
  }
  return normalize(out).slice(0, maxChars);
}

export { readFonts, extractFromContent, readStreams };
export { normalize as normalizePdfText };

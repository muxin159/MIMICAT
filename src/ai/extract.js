/**
 * 本地正文提取:文本 / PDF / docx / pptx / xlsx / epub / html / rtf / 图片 OCR。
 * 全部在本机完成,不把文件内容上传;提取结果由 content cache 缓存。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readZip, zipText } from './zip.js';
import { extractPdfText } from './pdf.js';

const execFileAsync = promisify(execFile);

export const CONTENT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.csv', '.tsv', '.log', '.xml', '.yml', '.yaml',
  '.toml', '.ini', '.cfg', '.conf', '.srt', '.lrc', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.css', '.scss', '.html', '.htm', '.py', '.java', '.c', '.cpp', '.h', '.hpp', '.cs', '.go', '.rs',
  '.sh', '.ps1', '.bat', '.sql', '.rtf', '.pdf', '.docx', '.pptx', '.xlsx', '.epub',
  '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff',
]);

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);
const MAX_BYTES = 30 * 1024 * 1024;

export function isExtractable(name) {
  return CONTENT_EXTS.has(path.extname(String(name || '')).toLowerCase());
}

export function normalizeExtracted(text) {
  return String(text || '')
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/([\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function stripXml(xml) {
  return normalizeExtracted(decodeEntities(String(xml || '')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/a:p>/g, '\n')
    .replace(/<\/text:p>/g, '\n')
    .replace(/<[^>]+>/g, ' ')));
}

function readTextFile(target, maxBytes) {
  const buffer = fs.readFileSync(target);
  if (buffer.length > maxBytes) return buffer.subarray(0, maxBytes).toString('utf8');
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buffer.toString('utf8');
}

function extractDocx(entries) {
  const parts = ['word/document.xml', 'word/header1.xml', 'word/header2.xml', 'word/header3.xml', 'word/footer1.xml', 'word/footnotes.xml', 'word/endnotes.xml'];
  return normalizeExtracted(parts.map((name) => stripXml(zipText(entries, name))).filter(Boolean).join('\n'));
}

function extractPptx(entries) {
  const slides = [...entries.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  return normalizeExtracted(slides.map((name) => stripXml(zipText(entries, name))).join('\n'));
}

function extractXlsx(entries) {
  const sharedXml = zipText(entries, 'xl/sharedStrings.xml');
  const shared = [...sharedXml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)].map((match) => stripXml(match[1]));
  const lines = [];
  for (const name of [...entries.keys()].filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry))) {
    const xml = zipText(entries, name);
    for (const cell of xml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cell[1];
      const body = cell[2];
      const type = /t="([^"]+)"/.exec(attrs)?.[1] || '';
      if (type === 's') {
        const index = Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] || -1);
        if (shared[index]) lines.push(shared[index]);
      } else if (type === 'inlineStr') {
        const value = stripXml(body);
        if (value) lines.push(value);
      } else {
        const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (value) lines.push(decodeEntities(value));
      }
    }
  }
  return normalizeExtracted(lines.join(' '));
}

function extractEpub(entries) {
  const parts = [...entries.keys()]
    .filter((name) => /\.(xhtml|html|htm)$/i.test(name))
    .sort()
    .slice(0, 40)
    .map((name) => stripXml(zipText(entries, name)));
  return normalizeExtracted(parts.join('\n'));
}

function extractRtf(text) {
  const decoded = text
    .replace(/\\'([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, code) => String.fromCharCode((Number(code) + 65536) % 65536))
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\tab/g, '\t')
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}]/g, '');
  return normalizeExtracted(decoded);
}

function extractHtml(text) {
  return normalizeExtracted(decodeEntities(String(text || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')));
}

export async function ocrImage(target, options = {}) {
  if (process.platform !== 'win32') return { ok: false, error: 'OCR 仅支持 Windows' };
  const script = options.scriptPath;
  if (!script || !fs.existsSync(script)) return { ok: false, error: 'OCR 脚本不可用' };
  try {
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', target,
    ], { timeout: Number(options.timeout) || 25000, windowsHide: true, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' });
    const text = normalizeExtracted(stdout);
    if (/^NO_ENGINE$/m.test(text)) return { ok: false, error: '系统没有可用的 OCR 语言包' };
    return { ok: true, text, method: 'ocr' };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

/**
 * @returns {Promise<{ok:boolean, text:string, method:string, error?:string}>}
 */
export async function extractText(target, options = {}) {
  const maxChars = Math.max(400, Math.min(Number(options.maxChars) || 4000, 20000));
  const maxBytes = Number(options.maxBytes) || MAX_BYTES;
  let stat;
  try { stat = fs.statSync(target); } catch (error) { return { ok: false, text: '', method: 'none', error: String(error?.message || error) }; }
  if (!stat.isFile()) return { ok: false, text: '', method: 'none', error: '不是文件' };
  if (stat.size > maxBytes) return { ok: false, text: '', method: 'none', error: '文件太大' };

  const ext = path.extname(target).toLowerCase();
  try {
    if (IMAGE_EXTS.has(ext)) {
      if (options.ocr === false) return { ok: false, text: '', method: 'ocr', error: 'OCR 已关闭' };
      const result = await ocrImage(target, options);
      return { ...result, text: String(result.text || '').slice(0, maxChars) };
    }
    if (ext === '.pdf') {
      const text = extractPdfText(fs.readFileSync(target), { maxChars });
      return { ok: Boolean(text), text, method: 'pdf', ...(text ? {} : { error: 'PDF 里没有可提取的文字(可能是扫描件)' }) };
    }
    if (['.docx', '.pptx', '.xlsx', '.epub'].includes(ext)) {
      const entries = readZip(fs.readFileSync(target));
      const text = ext === '.docx' ? extractDocx(entries)
        : ext === '.pptx' ? extractPptx(entries)
          : ext === '.xlsx' ? extractXlsx(entries)
            : extractEpub(entries);
      const sliced = text.slice(0, maxChars);
      return { ok: Boolean(sliced), text: sliced, method: ext.slice(1), ...(sliced ? {} : { error: '文档里没有文字' }) };
    }
    if (ext === '.rtf') {
      const text = extractRtf(readTextFile(target, maxBytes)).slice(0, maxChars);
      return { ok: Boolean(text), text, method: 'rtf' };
    }
    if (ext === '.html' || ext === '.htm') {
      const text = extractHtml(readTextFile(target, maxBytes)).slice(0, maxChars);
      return { ok: Boolean(text), text, method: 'html' };
    }
    if (CONTENT_EXTS.has(ext)) {
      const text = normalizeExtracted(readTextFile(target, maxBytes)).slice(0, maxChars);
      return { ok: Boolean(text), text, method: 'text' };
    }
    return { ok: false, text: '', method: 'none', error: '不支持的文件类型' };
  } catch (error) {
    return { ok: false, text: '', method: 'none', error: String(error?.message || error) };
  }
}

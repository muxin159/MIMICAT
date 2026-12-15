/**
 * 最小 ZIP 读取器:只用来看 docx / pptx / xlsx / epub 里的 XML。
 * 支持 store(0) 和 deflate(8),不支持 zip64 / 加密。
 */
import zlib from 'node:zlib';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRY_BYTES = 24 * 1024 * 1024;

export function readZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new Error('不是有效的 ZIP');
  let eocd = -1;
  const lower = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= lower; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 缺少目录');
  const total = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL) break;
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength)
      .toString(flags & 0x0800 ? 'utf8' : 'latin1');
    if (localOffset + 30 <= buffer.length && buffer.readUInt32LE(localOffset) === LOCAL) {
      const localName = buffer.readUInt16LE(localOffset + 26);
      const localExtra = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localName + localExtra;
      const raw = buffer.subarray(start, start + compressed);
      if (compressed <= MAX_ENTRY_BYTES && (method === 0 || method === 8)) {
        try {
          entries.set(name, method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw));
        } catch { /* 坏条目跳过 */ }
      }
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function zipText(entries, name) {
  const buffer = entries.get(name);
  return buffer ? buffer.toString('utf8') : '';
}

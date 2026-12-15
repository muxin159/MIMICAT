import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_LRC_BYTES = 256 * 1024;

function decodeLyrics(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

export function parseLyrics(text) {
  const offset = Number(text.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im)?.[1] || 0) / 1000;
  const timed = [];
  const timestamp = /\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const line of text.split(/\r?\n/)) {
    const prefix = line.trimStart().match(/^(?:\[\d+:\d{2}(?:[.:]\d{1,3})?\]\s*)+/)?.[0];
    if (!prefix) continue;
    const lyric = line.trimStart().slice(prefix.length).trim();
    for (const [, minutes, seconds, fraction] of prefix.matchAll(timestamp)) {
      if (Number(seconds) >= 60) continue;
      const time = Math.max(0, Number(minutes) * 60 + Number(seconds) + Number(`0.${fraction || '0'}`) + offset);
      timed.push({ time, text: lyric });
    }
  }
  timed.sort((a, b) => a.time - b.time);
  const lines = [];
  for (const line of timed) {
    const previous = lines.at(-1);
    if (previous && previous.time === line.time) {
      if (line.text && line.text !== previous.text) previous.text = [previous.text, line.text].filter(Boolean).join('\n');
    } else {
      lines.push(line);
    }
  }
  return lines;
}

export async function readLyrics(audioPath) {
  const { dir, name } = path.parse(audioPath);
  let file;
  try {
    file = await fs.open(path.join(dir, `${name}.lrc`), 'r');
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_LRC_BYTES) return [];
    const bytes = await file.readFile();
    return bytes.length <= MAX_LRC_BYTES ? parseLyrics(decodeLyrics(bytes)) : [];
  } catch {
    return [];
  } finally {
    await file?.close();
  }
}

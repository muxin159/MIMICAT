import fs from 'node:fs';
import path from 'node:path';
import { isIgnoredName, pathKey, validateFileName } from './paths.js';

export function validateLibraryTarget(target) {
  if (!/^[A-Z]:\\[^\\]/i.test(target) || target.length > 240) throw new Error('请指定盘符下的文件夹，不能授权整块磁盘');
  const parts = target.slice(3).split('\\');
  if (parts.some(part => !validateFileName(part).ok || isIgnoredName(part) || /[. ]$|^\s/.test(part))) {
    throw new Error('请使用普通文件夹，避开隐藏目录、保留名称和相对路径');
  }
  if (/^(windows|program files(?: \(x86\))?|programdata|system volume information|\$recycle\.bin)$/i.test(parts[0])) {
    throw new Error('请选择个人资料目录，避开系统和程序文件夹');
  }
  return parts;
}

// The only filesystem calls for a proposed path are made after native consent.
export async function authorizeLibrary(target, { confirm, current, save }) {
  const parts = validateLibraryTarget(target);
  if (!await confirm()) return { ok: false, canceled: true };
  if (!current()) throw new Error('设置或任务已变化，请重新确认');
  let cursor = path.parse(target).root;
  if (process.platform !== 'win32' || !cursor || !fs.existsSync(cursor)) throw new Error('找不到该磁盘，请检查盘符或连接状态');
  for (const part of parts) {
    const parent = cursor;
    cursor = path.join(parent, part);
    let stat;
    try {
      stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
      if (!stat) {
        if (pathKey(fs.realpathSync.native(parent)) !== pathKey(parent)) throw new Error();
        fs.mkdirSync(cursor);
        stat = fs.lstatSync(cursor);
      }
    } catch {
      throw new Error('无法使用该文件夹，请检查磁盘连接和读写权限，或改选其他位置');
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('路径包含文件或链接，请重新选择普通文件夹');
    }
  }
  if (pathKey(fs.realpathSync.native(cursor)) !== pathKey(target)) throw new Error('路径已改变，请重新选择');
  return save(cursor);
}
